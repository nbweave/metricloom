#!/usr/bin/env python3
"""Compare offline XLSX/DOCX exports with independent operator assertions."""
import argparse
import json
import posixpath
import re
import sys
import zipfile
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET

S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
P = '{http://schemas.openxmlformats.org/package/2006/relationships}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'
CHART_TITLES = ('Динамика кликов Google Search Console', 'Динамика показов Google Search Console', 'Динамика средней позиции Google Search Console', 'Динамика позиций Topvisor')


def xml(z, name):
    return ET.fromstring(z.read(name))


def relationships(z, path):
    return {x.get('Id'): x for x in xml(z, path).findall(P + 'Relationship')}


def target_path(base, target):
    return posixpath.normpath(posixpath.join(posixpath.dirname(base), target.lstrip('/'))) if not target.startswith('/') else target.lstrip('/')


def text(node):
    return ''.join(n.text or '' for n in node.iter(W + 't'))


def xlsx_cells(path, assertions, fail):
    with zipfile.ZipFile(path) as z:
        wb = xml(z, 'xl/workbook.xml')
        rels = relationships(z, 'xl/_rels/workbook.xml.rels')
        sheets = {s.get('name'): target_path('xl/workbook.xml', rels[s.get(R + 'id')].get('Target')) for s in wb.iter(S + 'sheet')}
        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            shared = [''.join(t.text or '' for t in si.iter(S + 't')) for si in xml(z, 'xl/sharedStrings.xml').findall(S + 'si')]
        cache = {}
        for assertion_index, item in enumerate(assertions, 1):
            sheet, address = item['sheet'], item['cell'].upper()
            if not re.fullmatch(r'[A-Z]+[1-9][0-9]*', address):
                raise ValueError('invalid cell reference')
            if sheet not in sheets:
                fail(f'XLSX assertion {assertion_index}: sheet missing')
                continue
            if sheet not in cache:
                cache[sheet] = {c.get('r'): c for c in xml(z, sheets[sheet]).iter(S + 'c')}
            c = cache[sheet].get(address)
            kind, value = 'blank', None
            if c is not None:
                f, v = c.find(S + 'f'), c.find(S + 'v')
                typ = c.get('t', 'n')
                if f is not None:
                    kind, value = 'formula', f.text or ''
                elif typ == 'inlineStr':
                    kind, value = 'string', ''.join(t.text or '' for t in c.iter(S + 't'))
                elif v is not None and v.text is not None:
                    if typ == 's':
                        kind, value = 'string', shared[int(v.text)]
                    elif typ in ('str', 'e', 'd'):
                        kind, value = typ, v.text
                        if typ == 'str': kind = 'string'
                    elif typ == 'b':
                        kind, value = 'boolean', v.text == '1'
                    else:
                        kind, value = 'number', Decimal(v.text)
            expected_kind = item['type']
            expected = item.get('value')
            if expected_kind == 'number': expected = Decimal(str(expected))
            if kind != expected_kind or value != expected:
                fail(f'XLSX assertion {assertion_index}: cell mismatch', item, {'type': kind, 'value': str(value) if kind == 'number' else value})


def docx_checks(path, spec, fail):
    with zipfile.ZipFile(path) as z:
        body = xml(z, 'word/document.xml').find(W + 'body')
        if body is None: raise ValueError('DOCX body missing')
        blocks = list(body)
        start = next((i for i, b in enumerate(blocks) if b.tag == W + 'p' and text(b).strip() == spec['heading']), None)
        if start is None:
            fail('DOCX KPI heading missing')
            return
        table_index = None
        for i in range(start + 1, len(blocks)):
            if blocks[i].tag == W + 'tbl':
                table_index = i
                break
            if blocks[i].tag == W + 'p' and text(blocks[i]).strip() in spec['stop_headings']:
                break
        if table_index is None:
            fail('DOCX KPI table missing before stop heading or end of document')
            return
        rows = [[text(cell) for cell in row.findall(W + 'tc')] for row in blocks[table_index].findall(W + 'tr')]
        for assertion_index, assertion in enumerate(spec['rows'], 1):
            index = assertion['index']
            if index < 1 or index > len(rows) or rows[index - 1] != assertion['cells']:
                fail(f'DOCX row assertion {assertion_index}: mismatch', assertion, rows[index - 1] if 1 <= index <= len(rows) else None)
        rels = relationships(z, 'word/_rels/document.xml.rels') if 'word/_rels/document.xml.rels' in z.namelist() else {}
        def valid_image(block):
            if block.tag != W + 'p' or text(block): return False
            images = list(block.iter(A + 'blip'))
            if len(images) != 1: return False
            for image in images:
                rel = rels.get(image.get(R + 'embed'))
                if rel is None or rel.get('Type') != IMAGE or rel.get('TargetMode') == 'External': continue
                target = target_path('word/document.xml', rel.get('Target', ''))
                if target.lower().endswith('.png') and target in z.namelist() and z.read(target).startswith(b'\x89PNG\r\n\x1a\n'):
                    return True
            return False
        pos = table_index + 1
        for assertion_index, title in enumerate(spec['chart_titles'], 1):
            if pos + 2 >= len(blocks) or blocks[pos].tag != W + 'p' or text(blocks[pos]) != title or not valid_image(blocks[pos + 1]) or blocks[pos + 2].tag != W + 'p' or text(blocks[pos + 2]) or list(blocks[pos + 2].iter(A + 'blip')):
                fail(f'DOCX chart assertion {assertion_index}: expected title, embedded PNG and blank paragraph', title, None)
                return
            pos += 3
        # A known chart title or an image immediately after the asserted groups indicates
        # an unasserted group (also catches a stray image in an expected no-chart case).
        if pos < len(blocks) and blocks[pos].tag == W + 'p' and (text(blocks[pos]) in CHART_TITLES or list(blocks[pos].iter(A + 'blip'))):
            fail(f'DOCX chart assertion {len(spec["chart_titles"]) + 1}: unexpected chart content')


def validate(spec):
    cells, doc = spec['xlsx_cells'], spec['docx']
    if not isinstance(cells, list) or not cells or not isinstance(doc['rows'], list) or not doc['rows']:
        raise ValueError('nonempty XLSX cells and DOCX rows are required')
    if not isinstance(doc['heading'], str) or not doc['heading'] or not isinstance(doc['stop_headings'], list) or not doc['stop_headings'] or not all(isinstance(x, str) and x for x in doc['stop_headings']):
        raise ValueError('heading and nonempty stop headings are required')
    for item in cells:
        typ = item['type']
        if not isinstance(item['sheet'], str) or not item['sheet'] or not isinstance(item['cell'], str): raise ValueError('invalid sheet or cell')
        if typ not in ('blank', 'string', 'number', 'formula', 'boolean'): raise ValueError('invalid cell type')
        v = item.get('value')
        if typ == 'blank' and v is not None: raise ValueError('blank must have no value')
        if typ in ('string', 'formula') and not isinstance(v, str): raise ValueError('string/formula value must be a string')
        if typ == 'number' and (isinstance(v, bool) or not isinstance(v, (int, float))): raise ValueError('number value must be numeric')
        if typ == 'boolean' and not isinstance(v, bool): raise ValueError('boolean value must be boolean')
    titles = doc['chart_titles']
    if not isinstance(titles, list) or any(not isinstance(t, str) or t not in CHART_TITLES for t in titles) or len(set(titles)) != len(titles) or [CHART_TITLES.index(t) for t in titles] != sorted(CHART_TITLES.index(t) for t in titles):
        raise ValueError('chart_titles must be an ordered list of distinct published titles')
    for row in doc['rows']:
        if type(row['index']) is not int or row['index'] < 1 or not isinstance(row['cells'], list) or not row['cells'] or not all(isinstance(x, str) for x in row['cells']): raise ValueError('invalid DOCX row assertion')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--xlsx', required=True)
    parser.add_argument('--docx', required=True)
    parser.add_argument('--expect', required=True, help='independently prepared JSON assertions')
    parser.add_argument('--show-values', action='store_true', help='include potentially sensitive expected/actual values in mismatches')
    args = parser.parse_args()
    errors = []
    def fail(message, expected=None, actual=None):
        errors.append(message)
        print('FAIL:', message, file=sys.stderr)
        if args.show_values and expected is not None:
            print('  expected:', expected, 'actual:', actual, file=sys.stderr)
    try:
        with open(args.expect, encoding='utf-8') as f: spec = json.load(f)
        validate(spec)
        xlsx_cells(args.xlsx, spec['xlsx_cells'], fail)
        docx_checks(args.docx, spec['docx'], fail)
    except (OSError, ValueError, KeyError, IndexError, TypeError, InvalidOperation, ET.ParseError, zipfile.BadZipFile) as exc:
        print('ERROR: invalid input or export:', type(exc).__name__, file=sys.stderr)
        return 2
    if errors: return 1
    print('PASS: XLSX cells, DOCX rows and embedded chart anchor match the supplied assertions')
    return 0


if __name__ == '__main__':
    sys.exit(main())
