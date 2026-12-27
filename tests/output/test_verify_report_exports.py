import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / 'tools/offline/verify_report_exports.py'
S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
P = 'http://schemas.openxmlformats.org/package/2006/relationships'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'


def package(path, parts):
    with zipfile.ZipFile(path, 'w') as z:
        for name, data in parts.items(): z.writestr(name, data)


class ExportCheck(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.spec = {'xlsx_cells': [
            {'sheet': 'Positions', 'cell': 'A1', 'type': 'string', 'value': 'alpha'},
            {'sheet': 'Positions', 'cell': 'B1', 'type': 'number', 'value': 0},
            {'sheet': 'Positions', 'cell': 'C1', 'type': 'blank'},
            {'sheet': 'Positions', 'cell': 'D1', 'type': 'formula', 'value': '1+1'},
            {'sheet': 'Positions', 'cell': 'E1', 'type': 'string', 'value': '=1+1'}],
            'docx': {'heading': 'KPI', 'stop_headings': ['Stop'], 'chart_titles': ['Динамика кликов Google Search Console', 'Динамика позиций Topvisor'], 'rows': [{'index': 1, 'cells': ['Name', 'Value']}, {'index': 2, 'cells': ['Visits', '0']}]}}
        package(self.root / 'positions.xlsx', {
            'xl/workbook.xml': f'<workbook xmlns="{S}" xmlns:r="{R}"><sheets><sheet name="Positions" r:id="r1"/></sheets></workbook>',
            'xl/_rels/workbook.xml.rels': f'<Relationships xmlns="{P}"><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
            'xl/worksheets/sheet1.xml': f'<worksheet xmlns="{S}"><sheetData><row><c r="A1" t="inlineStr"><is><t>alpha</t></is></c><c r="B1"><v>0</v></c><c r="C1"/><c r="D1"><f>1+1</f><v>2</v></c><c r="E1" t="inlineStr"><is><t>=1+1</t></is></c></row></sheetData></worksheet>'})
        self.doc()

    def doc(self, wrong_anchor=False, no_charts=False, no_stop=False):
        chart = '<w:p><w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r></w:p>'
        table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Visits</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>0</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        para = lambda value: f'<w:p><w:r><w:t>{value}</w:t></w:r></w:p>'
        groups = ''.join(para(title) + chart + para('') for title in self.spec['docx']['chart_titles'])
        blocks = para(' KPI ') + (chart if wrong_anchor else '') + table + ('' if no_charts or wrong_anchor else groups) + ('' if no_stop else para('Stop'))
        package(self.root / 'composite.docx', {'word/document.xml': f'<w:document xmlns:w="{W}" xmlns:r="{R}" xmlns:a="{A}"><w:body>{blocks}</w:body></w:document>', 'word/_rels/document.xml.rels': f'<Relationships xmlns="{P}"><Relationship Id="img" Type="{R}/image" Target="media/image1.png"/></Relationships>', 'word/media/image1.png': b'\x89PNG\r\n\x1a\nsynthetic'})

    def run_check(self, *args):
        (self.root / 'expected.json').write_text(json.dumps(self.spec), encoding='utf8')
        return subprocess.run([sys.executable, str(SCRIPT), '--xlsx', str(self.root / 'positions.xlsx'), '--docx', str(self.root / 'composite.docx'), '--expect', str(self.root / 'expected.json'), *args], capture_output=True, text=True)

    def test_pass(self):
        self.assertEqual(self.run_check().returncode, 0)

    def test_swapped_rows_are_redacted(self):
        self.spec['docx']['rows'][1]['cells'] = ['0', 'Visits']
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertNotIn('Visits', result.stderr)
        self.assertIn('Visits', self.run_check('--show-values').stderr)

    def test_zero_is_not_blank(self):
        self.spec['xlsx_cells'][1] = {'sheet': 'Positions', 'cell': 'B1', 'type': 'blank'}
        self.assertEqual(self.run_check().returncode, 1)

    def test_formula_is_not_literal(self):
        self.spec['xlsx_cells'][3]['type'] = 'string'
        self.assertEqual(self.run_check().returncode, 1)

    def test_wrong_chart_anchor(self):
        self.doc(wrong_anchor=True)
        self.assertEqual(self.run_check().returncode, 1)

    def test_explicit_no_charts(self):
        self.spec['docx']['chart_titles'] = []
        self.doc(no_charts=True, no_stop=True)
        self.assertEqual(self.run_check().returncode, 0)

    def test_missing_chart_titles_rejected(self):
        del self.spec['docx']['chart_titles']
        self.assertEqual(self.run_check().returncode, 2)

    def test_chart_title_mismatch_redacted(self):
        self.spec['docx']['chart_titles'] = ['Динамика показов Google Search Console']
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertIn('chart assertion 1', result.stderr)
        self.assertNotIn('Google', result.stderr)

    def test_empty_assertions_rejected(self):
        self.spec['xlsx_cells'] = []
        self.assertEqual(self.run_check().returncode, 2)


if __name__ == '__main__': unittest.main()
