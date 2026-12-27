import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import trackerDefault, {
  TRACKER_RECOGNITION_VERSION,
  OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE,
  validateExplicitCalendarDate,
  classifyTrackerSheetFormat,
  recognizeTrackerHeading,
  partitionTrackerSheet,
  inspectPeriodCandidates,
} from '../../src/tracker/tracker-recognition.js';

const require = createRequire(import.meta.url);
const cjsModule = require('../../src/tracker/tracker-recognition.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const CANDIDATE_MODULE_PATH = path.join(REPO_ROOT, 'src/tracker/tracker-recognition.js');
const RECOGNITION_FIXTURES_PATH = path.join(REPO_ROOT, 'fixtures/tracker-recognition/recognition-cases.json');
const STRUCTURAL_FIXTURES_PATH = path.join(REPO_ROOT, 'fixtures/tracker/plan-sheet-structural-cases.json');
const UNRESOLVED_FIXTURES_PATH = path.join(REPO_ROOT, 'fixtures/tracker/unresolved-business-cases.json');

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return { raw, data: JSON.parse(raw) };
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function collectAllStrings(node, currentPath = '$', out = []) {
  if (typeof node === 'string') {
    out.push({ path: currentPath, value: node });
  } else if (Array.isArray(node)) {
    node.forEach((item, idx) => collectAllStrings(item, `${currentPath}[${idx}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node)) {
      collectAllStrings(val, `${currentPath}.${key}`, out);
    }
  }
  return out;
}

function collectPRowObjects(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectPRowObjects(item, out);
  } else if (node && typeof node === 'object') {
    if (
      node.source_sheet === 'П' &&
      typeof node.row_number === 'number' &&
      node.cells &&
      typeof node.cells === 'object'
    ) {
      out.push(node);
    }
    for (const val of Object.values(node)) {
      collectPRowObjects(val, out);
    }
  }
  return out;
}

const { data: recognitionPack } = readJson(RECOGNITION_FIXTURES_PATH);
const { data: structuralPack } = readJson(STRUCTURAL_FIXTURES_PATH);
const { data: unresolvedPack } = readJson(UNRESOLVED_FIXTURES_PATH);

function getRecognitionCase(caseId) {
  const found = recognitionPack.cases.find((c) => c.case_id === caseId);
  assert.ok(found, `Missing recognition fixture case: ${caseId}`);
  return found;
}

describe('0. Runtime neutrality & ESM / CommonJS / bare-VM compatibility', () => {
  test('exports identical symbols across ESM named imports, ESM default import, and CommonJS require', () => {
    assert.equal(TRACKER_RECOGNITION_VERSION, '1.0.0');
    assert.equal(
      OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE,
      structuralPack.categories.a_regular_named_month_headings_and_banner_catalog
        .dated_2026_10_09_diagnostic_header_regex.pattern
    );

    const expectedFns = [
      ['validateExplicitCalendarDate', validateExplicitCalendarDate],
      ['classifyTrackerSheetFormat', classifyTrackerSheetFormat],
      ['recognizeTrackerHeading', recognizeTrackerHeading],
      ['partitionTrackerSheet', partitionTrackerSheet],
      ['inspectPeriodCandidates', inspectPeriodCandidates],
    ];

    for (const [name, fn] of expectedFns) {
      assert.equal(typeof fn, 'function', `Expected function export ${name}`);
      assert.equal(trackerDefault[name], fn, `ESM default.${name} must match named export`);
      assert.equal(cjsModule[name], fn, `CommonJS ${name} must match ESM named export`);
    }
    assert.equal(cjsModule.TRACKER_RECOGNITION_VERSION, TRACKER_RECOGNITION_VERSION);
    assert.equal(
      cjsModule.OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE,
      OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE
    );
  });

  test('contains zero mandatory host dependencies or dynamic code generation (only guarded CommonJS exports) and executes in a bare ECMAScript VM', () => {
    const rawSource = fs.readFileSync(CANDIDATE_MODULE_PATH, 'utf8');
    const codeOnly = stripJsComments(rawSource);

    assert.equal(/\bimport\s+/.test(codeOnly), false, 'Must not contain ESM import statements');
    assert.equal(/\brequire\s*\(/.test(codeOnly), false, 'Must not call require(...)');
    assert.equal(/\bprocess\b/.test(codeOnly), false, 'Must not reference Node process');
    assert.equal(/\bBuffer\b/.test(codeOnly), false, 'Must not reference Node Buffer');
    assert.equal(/\b(?:window|document|SpreadsheetApp|UrlFetchApp)\b/.test(codeOnly), false);
    assert.equal(/\beval\s*\(/.test(codeOnly), false, 'Must not call eval(...)');
    assert.equal(/\bnew\s+Function\s*\(/.test(codeOnly), false, 'Must not call new Function(...)');

    // Executes cleanly even when neither module nor exports exists in the global scope
    const trulyEmptyContext = vm.createContext({});
    vm.runInContext(rawSource, trulyEmptyContext, { filename: 'tracker-recognition.js' });
    assert.equal(trulyEmptyContext.TRACKER_RECOGNITION_VERSION, '1.0.0');

    const sandboxExports = {};
    const sandboxModule = { exports: sandboxExports };
    const bareContext = vm.createContext({
      exports: sandboxExports,
      module: sandboxModule,
    });
    vm.runInContext(rawSource, bareContext, { filename: 'tracker-recognition.js' });

    const vmApi = sandboxModule.exports;
    assert.equal(vmApi.TRACKER_RECOGNITION_VERSION, '1.0.0');
    assert.equal(vmApi.validateExplicitCalendarDate('29.02.2024').valid, true);
    assert.equal(vmApi.classifyTrackerSheetFormat(['П', 'план']).selected_sheet, 'П');
    assert.equal(
      vmApi.recognizeTrackerHeading('План работ на 8 месяц (сентябрь 2026)').heading_kind,
      'named_month_with_year'
    );
    const vmPart = vmApi.partitionTrackerSheet({
      source_sheet: 'П',
      rows: [['План работ на 8 месяц (сентябрь 2026)'], ['Task-SYN-001', '2026-09-01']],
    });
    assert.equal(vmPart.row_accounting.silent_row_loss_count, 0);
    const vmCand = vmApi.inspectPeriodCandidates(vmPart, { requested_month: '2026-09' });
    assert.equal(vmCand.resolution_state, 'single_unambiguous_candidate');
  });

  test('parses cross-realm host Date instances inside isolated VM and safely rejects invalid or spoofed Date objects', () => {
    const rawSource = fs.readFileSync(CANDIDATE_MODULE_PATH, 'utf8');
    const sandboxExports = {};
    const sandboxModule = { exports: sandboxExports };
    const bareContext = vm.createContext({
      exports: sandboxExports,
      module: sandboxModule,
    });
    vm.runInContext(rawSource, bareContext, { filename: 'tracker-recognition.js' });
    const vmApi = sandboxModule.exports;

    const spoofedDateTag = {
      [Symbol.toStringTag]: 'Date',
      getTime() {
        return 0;
      },
    };

    const vmDatePart = vmApi.partitionTrackerSheet({
      source_sheet: 'П',
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
        ['План работ на 8 месяц (сентябрь 2026)', null, null, null],
        [
          'Task-SYN-VM-001',
          new Date(Date.UTC(2026, 8, 15)),
          new Date(Date.UTC(2026, 8, 28)),
          'Выполнено',
        ],
        ['Task-SYN-VM-002', new Date('invalid'), spoofedDateTag, 'В работе'],
      ],
    });

    assert.equal(vmDatePart.row_accounting.silent_row_loss_count, 0);
    assert.equal(vmDatePart.blocks.length, 1);
    assert.equal(vmDatePart.blocks[0].observed_task_date_min, '2026-09-15');
    assert.equal(vmDatePart.blocks[0].observed_task_date_max, '2026-09-28');
    assert.equal(vmDatePart.blocks[0].content_rows[0].parsed_start_date, '2026-09-15');
    assert.equal(vmDatePart.blocks[0].content_rows[0].parsed_end_date, '2026-09-28');

    // Host-realm Invalid Date must be classified as INVALID_CALENDAR_DATE_CELL (value_type: 'date')
    const b4Anomaly = vmDatePart.row_anomalies.find(
      (a) => a.row_number === 4 && a.column === 'B'
    );
    assert.ok(b4Anomaly, 'Expected anomaly on B4 for cross-realm Invalid Date');
    assert.equal(b4Anomaly.code, 'INVALID_CALENDAR_DATE_CELL');
    assert.equal(b4Anomaly.value_type, 'date');

    // Spoofed Symbol.toStringTag object without [[DateValue]] slot stays NON_DATE_CELL_VALUE ('object')
    const c4Anomaly = vmDatePart.row_anomalies.find(
      (a) => a.row_number === 4 && a.column === 'C'
    );
    assert.ok(c4Anomaly, 'Expected anomaly on C4 for spoofed Date-tag object');
    assert.equal(c4Anomaly.code, 'NON_DATE_CELL_VALUE');
    assert.equal(c4Anomaly.value_type, 'object');
  });
});

describe('a) Worksheet format classification (classifyTrackerSheetFormat)', () => {
  test('selects П and ignores sibling capacity-budget tabs план and план (раб) with privacy-safe diagnostics', () => {
    const rc02 = getRecognitionCase('RC-02');
    const result = classifyTrackerSheetFormat(rc02.sheet_names);

    assert.equal(result.status, 'ok');
    assert.equal(result.error_code, null);
    assert.equal(result.format, 'plan');
    assert.equal(result.selected_sheet, 'П');
    assert.equal(result.expected_range, 'A:J');
    assert.deepEqual(result.candidate_sheets, ['П']);
    assert.deepEqual(result.ignored_sheet_names, ['план', 'план (раб)']);
    assert.ok(
      result.diagnostics.some((d) => d.code === 'SIBLING_SHEETS_IGNORED_BY_FORMAT_RULE'),
      'Expected SIBLING_SHEETS_IGNORED_BY_FORMAT_RULE diagnostic'
    );
    const budgetHints = result.diagnostics.filter((d) => d.role_hint === 'capacity_budget_candidate');
    assert.equal(budgetHints.length, 2);
  });

  test('handles Трекер, ambiguous П+Трекер, unsupported budget/empty/near-match lists, invalid inputs, and custom allowedSchemes', () => {
    const rc04 = getRecognitionCase('RC-04');

    const bareTracker = classifyTrackerSheetFormat(['Трекер']);
    assert.equal(bareTracker.status, 'ok');
    assert.equal(bareTracker.format, 'tracker');
    assert.equal(bareTracker.selected_sheet, 'Трекер');
    assert.equal(bareTracker.expected_range, 'A:K');
    assert.deepEqual(bareTracker.candidate_sheets, ['Трекер']);

    for (const sub of rc04.subcases) {
      const res = classifyTrackerSheetFormat(sub.sheet_names, sub.options);
      assert.equal(res.status, sub.expected_status, `Mismatch on ${sub.subcase_id}`);
      assert.equal(res.error_code, sub.expected_error_code, `Error code mismatch on ${sub.subcase_id}`);
      if ('expected_format' in sub) {
        assert.equal(res.format, sub.expected_format);
      }
      if ('expected_selected_sheet' in sub) {
        assert.equal(res.selected_sheet, sub.expected_selected_sheet);
      }
      if ('expected_range' in sub) {
        assert.equal(res.expected_range, sub.expected_range);
      }
      if (sub.subcase_id === 'RC-04-AMBIGUOUS-BOTH') {
        assert.deepEqual(res.candidate_sheets, ['П', 'Трекер']);
      }
      if (sub.expected_diagnostic_code) {
        assert.ok(
          res.diagnostics.some((d) => d.code === sub.expected_diagnostic_code),
          `Expected diagnostic ${sub.expected_diagnostic_code} on ${sub.subcase_id}`
        );
      }
    }

    // Ambiguous custom allowedSchemes (>=2 matches)
    const customAmbiguous = classifyTrackerSheetFormat(['CustomA', 'CustomB'], {
      allowedSchemes: [
        { sheet_name: 'CustomA', format: 'plan', expected_range: 'A:J' },
        { sheet_name: 'CustomB', format: 'tracker', expected_range: 'A:K' },
      ],
    });
    assert.equal(customAmbiguous.status, 'error');
    assert.equal(customAmbiguous.error_code, 'TASK_FORMAT_AMBIGUOUS');

    // Non-array sheetNames
    for (const badInput of [null, undefined, 'П', 42, { sheet: 'П' }]) {
      const badRes = classifyTrackerSheetFormat(badInput);
      assert.equal(badRes.status, 'error');
      assert.equal(badRes.error_code, 'INVALID_SHEET_LIST');
      assert.equal(badRes.selected_sheet, null);
    }

    // Diagnostics must never leak arbitrary sibling sheet names
    const secretSibling = classifyTrackerSheetFormat(['П', 'SecretClientTab_Canary_777']);
    assert.equal(
      JSON.stringify(secretSibling.diagnostics).includes('SecretClientTab_Canary_777'),
      false,
      'classifyTrackerSheetFormat diagnostics must not echo raw arbitrary sheet names'
    );
  });
});

describe('b) Explicit calendar date validation & date-range headings', () => {
  test('validates calendar dates strictly including leap-year rules and 4-digit year 1000..9999', () => {
    const rc05 = getRecognitionCase('RC-05');
    for (const vec of rc05.date_validation_vectors) {
      const res = validateExplicitCalendarDate(vec.input);
      assert.equal(res.valid, vec.valid, `Date valid mismatch for ${vec.input}`);
      assert.equal(res.iso_date, vec.iso_date, `ISO date mismatch for ${vec.input}`);
      assert.equal(res.error_code, vec.error_code, `Error code mismatch for ${vec.input}`);
      if (vec.format) {
        assert.equal(res.format, vec.format);
      }
    }

    for (const nonStr of [null, undefined, 20260901, {}, []]) {
      const res = validateExplicitCalendarDate(nonStr);
      assert.equal(res.valid, false);
      assert.equal(res.error_code, 'INVALID_DATE_SYNTAX');
    }
  });

  test('recognizes valid historical/leap/cross-month explicit date headings and flags invalid or inverted ranges', () => {
    const rc05 = getRecognitionCase('RC-05');
    for (const hv of rc05.heading_vectors) {
      const h = recognizeTrackerHeading(hv.raw_text);
      assert.equal(h.recognized, true, `Expected recognized=true for ${hv.raw_text}`);
      assert.equal(h.heading_kind, hv.expected_kind, `Kind mismatch for ${hv.raw_text}`);
      assert.equal(h.date_range_valid, hv.date_range_valid, `date_range_valid mismatch for ${hv.raw_text}`);

      if ('matches_oct9_diagnostic_regex' in hv) {
        assert.equal(h.matches_oct9_diagnostic_regex, hv.matches_oct9_diagnostic_regex);
      }
      if (hv.date_range_valid) {
        assert.equal(h.explicit_period_from, hv.explicit_period_from);
        assert.equal(h.explicit_period_to, hv.explicit_period_to);
        assert.equal(h.period_start_year_month, hv.explicit_period_from.slice(0, 7));
        assert.equal(h.period_end_year_month, hv.explicit_period_to.slice(0, 7));
      } else {
        assert.equal(h.explicit_period_from, null);
        assert.equal(h.explicit_period_to, null);
        assert.ok(h.ambiguity_codes.includes('INVALID_EXPLICIT_DATE_RANGE'));
      }
      if (hv.expected_ambiguity) {
        assert.ok(h.ambiguity_codes.includes(hv.expected_ambiguity));
        assert.ok(h.unresolved_fields.includes('implementation_month'));
        assert.equal(h.implementation_month ?? null, null);
      }
      if (hv.is_supplemental) {
        assert.equal(h.is_supplemental, true);
      }
    }

    // ISO explicit date range support
    const isoRange = recognizeTrackerHeading('План работ на 5 месяц (2026-05-01 - 2026-05-31)');
    assert.equal(isoRange.heading_kind, 'explicit_date_range');
    assert.equal(isoRange.date_range_valid, true);
    assert.equal(isoRange.explicit_period_from, '2026-05-01');
    assert.equal(isoRange.explicit_period_to, '2026-05-31');

    // Out-of-range year in named month heading must never be accepted as valid year 99 or 1999
    const year0099Named = recognizeTrackerHeading('План работ на 1 месяц (сентябрь 0099)');
    assert.notEqual(year0099Named.heading_kind, 'named_month_with_year');
    assert.equal(year0099Named.calendar_year, null);
  });

  test('isolates rows beneath invalid or inverted explicit date banners instead of merging into preceding block', () => {
    const rc05 = getRecognitionCase('RC-05');
    const part = partitionTrackerSheet(rc05.invalid_date_banner_isolation_sheet);

    assert.equal(part.row_accounting.silent_row_loss_count, 0);
    assert.equal(part.blocks.length, 3);

    assert.equal(part.blocks[0].heading.heading_kind, 'explicit_date_range');
    assert.deepEqual(part.blocks[0].content_row_numbers, [3, 4]);

    assert.equal(part.blocks[1].heading.heading_kind, 'invalid_explicit_date_range');
    assert.equal(part.blocks[1].heading.date_range_valid, false);
    assert.deepEqual(part.blocks[1].content_row_numbers, [6]);

    assert.equal(part.blocks[2].heading.heading_kind, 'invalid_explicit_date_range');
    assert.equal(part.blocks[2].heading.date_range_valid, false);
    assert.deepEqual(part.blocks[2].content_row_numbers, [8]);

    // Querying September must NOT pick the invalid 31.09.2026 block
    const septCheck = inspectPeriodCandidates(part, { requested_month: '2026-09' });
    assert.equal(septCheck.selected_block, null);
  });
});

describe('c) All 22 real П section banners from plan-sheet-structural-cases.json', () => {
  test('classifies all 22 retained П banners accurately with 0/22 matching dated Oct-9 regex', () => {
    const banners =
      structuralPack.categories.a_regular_named_month_headings_and_banner_catalog.all_22_section_banners;
    assert.equal(banners.length, 22);

    const expectedByShape = {
      supplemental_named_month_with_year: 'named_month_with_year',
      regular_named_month_with_year: 'named_month_with_year',
      colon_numbered_substream_local: 'substream_numbered',
      colon_numbered_substream_serm: 'substream_numbered',
      unnumbered_trailing_substream_local: 'substream_unnumbered',
      yearless_named_month: 'named_month_without_year',
      colored_bold_subbanner_non_plan_prefix: null,
    };

    let oct9Matches = 0;
    for (const banner of banners) {
      const h = recognizeTrackerHeading(banner.sanitized_header_text);
      if (h.matches_oct9_diagnostic_regex) oct9Matches += 1;
      assert.equal(
        h.matches_oct9_diagnostic_regex,
        false,
        `Expected 0/22 Oct-9 regex matches at row ${banner.row_number}`
      );

      const expectedKind = expectedByShape[banner.banner_shape_kind];
      assert.equal(
        h.heading_kind,
        expectedKind,
        `Heading kind mismatch at П!A${banner.row_number} (${banner.sanitized_header_text})`
      );

      if (banner.banner_shape_kind === 'supplemental_named_month_with_year') {
        assert.equal(h.recognized, true);
        assert.equal(h.is_supplemental, true);
        assert.match(h.named_year_month, /^2026-\d{2}$/);
      } else if (banner.banner_shape_kind === 'regular_named_month_with_year') {
        assert.equal(h.recognized, true);
        assert.equal(h.is_supplemental, false);
        assert.match(h.named_year_month, /^2026-\d{2}$/);
      } else if (banner.banner_shape_kind === 'colon_numbered_substream_local') {
        assert.equal(h.is_substream, true);
        assert.equal(h.substream_kind, 'local');
        assert.equal(typeof h.ordinal_month, 'number');
        assert.equal(h.calendar_year, null);
        assert.ok(h.ambiguity_codes.includes('SUBSTREAM_BLOCK_REQUIRES_AGGREGATION_RULE'));
        assert.ok(h.ambiguity_codes.includes('UNANCHORED_ORDINAL_MONTH'));
      } else if (banner.banner_shape_kind === 'colon_numbered_substream_serm') {
        assert.equal(h.is_substream, true);
        assert.equal(h.substream_kind, 'serm');
        assert.equal(typeof h.ordinal_month, 'number');
        assert.equal(h.calendar_year, null);
      } else if (banner.banner_shape_kind === 'unnumbered_trailing_substream_local') {
        assert.equal(h.is_substream, true);
        assert.equal(h.substream_kind, 'local');
        assert.equal(h.ordinal_month, null);
        assert.ok(h.ambiguity_codes.includes('UNNUMBERED_SUBSTREAM_BLOCK'));
      } else if (banner.banner_shape_kind === 'yearless_named_month') {
        assert.equal(h.calendar_month, 2);
        assert.equal(h.calendar_year, null);
        assert.equal(h.named_year_month, null);
        assert.equal(h.ordinal_month, 1);
        assert.ok(h.ambiguity_codes.includes('MISSING_YEAR'));
        assert.ok(h.unresolved_fields.includes('calendar_year'));
      } else if (banner.banner_shape_kind === 'colored_bold_subbanner_non_plan_prefix') {
        assert.equal(h.recognized, false);
        assert.equal(h.heading_kind, null);
      }
    }
    assert.equal(oct9Matches, 0);

    // Russian case / genitive / ё normalization & (дополнительный) placement variants
    assert.equal(recognizeTrackerHeading('СЕНТЯБРЬ 2026').named_year_month, '2026-09');
    assert.equal(recognizeTrackerHeading('План работ на мая 2026').named_year_month, '2026-05');
    assert.equal(recognizeTrackerHeading('План работ на февраля').heading_kind, 'named_month_without_year');
    assert.equal(recognizeTrackerHeading('Февраль').ambiguity_codes.includes('BARE_MONTH_HEADING'), true);
    const leadingSupp = recognizeTrackerHeading('Дополнительный план работ на 8 месяц (сентябрь 2026)');
    assert.equal(leadingSupp.heading_kind, 'named_month_with_year');
    assert.equal(leadingSupp.is_supplemental, true);
    assert.equal(leadingSupp.named_year_month, '2026-09');
  });
});

describe('d) Full 357-row structural conservation & A298/A299 ambiguity on retained П layout', () => {
  test('conserves all 357 rows (1 header + 1 orphan + 22 banners + 328 content + 5 empty = 357) with 0 silent row loss', () => {
    const rc01 = getRecognitionCase('RC-01');
    const verifiedCounts = structuralPack.verified_sheet_counts['П'].row_breakdown_1_to_357;
    const banners =
      structuralPack.categories.a_regular_named_month_headings_and_banner_catalog.all_22_section_banners;

    const part = partitionTrackerSheet(rc01.sheet_input);

    assert.deepEqual(part.row_accounting, {
      total_input_rows: 357,
      header_row_count: verifiedCounts.header_rows,
      pre_banner_empty_row_count: 0,
      orphan_row_count: verifiedCounts.orphan_pre_banner_rows,
      banner_row_count: verifiedCounts.section_banner_rows,
      in_block_content_row_count: verifiedCounts.in_block_non_banner_non_empty_rows,
      in_block_empty_row_count: verifiedCounts.completely_empty_rows,
      accounted_row_count: 357,
      silent_row_loss_count: 0,
    });

    assert.equal(part.orphan_rows.length, 1);
    assert.equal(part.orphan_rows[0].row_number, 2);

    const allInBlockEmpty = part.blocks.flatMap((b) => b.in_block_empty_row_numbers);
    assert.deepEqual(allInBlockEmpty, [323, 342, 352, 353, 354]);

    assert.equal(part.blocks.length, 22);
    for (let i = 0; i < 22; i += 1) {
      const actual = part.blocks[i];
      const expected = banners[i];

      assert.equal(actual.banner_row_number, expected.row_number, `Banner start mismatch at index ${i}`);
      assert.equal(actual.block_end_row, expected.block_end_row, `block_end_row mismatch at П!A${expected.row_number}`);
      assert.equal(actual.block_range, expected.block_range, `block_range mismatch at П!A${expected.row_number}`);
      assert.equal(
        actual.in_block_row_count,
        expected.in_block_row_count,
        `in_block_row_count mismatch at П!A${expected.row_number}`
      );
      assert.equal(
        actual.content_row_numbers.length + actual.in_block_empty_row_numbers.length,
        expected.in_block_row_count
      );
      assert.equal(actual.observed_task_date_min, expected.observed_task_date_min);
      assert.equal(actual.observed_task_date_max, expected.observed_task_date_max);
      assert.deepEqual(actual.observed_year_months, expected.observed_year_months);
    }

    // Verify П!A298 empty banner followed immediately by П!A299 unrecognized styled sub-banner
    const block298 = part.blocks[18];
    const block299 = part.blocks[19];
    assert.equal(block298.content_row_numbers.length, 0);
    assert.equal(block298.block_end_row, 298);
    assert.equal(block299.block_kind, 'unrecognized_styled_banner');
    assert.equal(block299.heading.heading_kind, 'unrecognized_styled_banner');
    assert.ok(block299.heading.ambiguity_codes.includes('UNRECOGNIZED_STYLED_BANNER_BOUNDARY'));
    assert.ok(block298.adjacent_empty_banner_ambiguity);
    assert.ok(block299.adjacent_empty_banner_ambiguity);
    assert.ok(
      part.diagnostics.some((d) => d.code === 'EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER'),
      'Expected EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER diagnostic for П!A298->A299'
    );
  });
});

describe('e) Conservative boundary & format-metadata degradation checks', () => {
  test('never splits on bold-only subheadings, unstyled bare month notes in plan format, or populated B..J/B..K rows', () => {
    const rc06 = getRecognitionCase('RC-06');
    const guardPart = partitionTrackerSheet(rc06.conservative_non_banner_guard_sheet);

    assert.equal(guardPart.row_accounting.silent_row_loss_count, 0);
    assert.equal(guardPart.blocks.length, 1);
    assert.deepEqual(guardPart.blocks[0].content_row_numbers, [3, 4, 5, 6, 7]);
    assert.ok(
      guardPart.diagnostics.some((d) => d.code === 'UNSTYLED_BARE_MONTH_TREATED_AS_NOTE'),
      'Expected UNSTYLED_BARE_MONTH_TREATED_AS_NOTE when unstyled bare \"Март\" appears inside formatted П block'
    );

    // Sibling 'план' capacity rows (A2='Март', B..L populated) must never start a monthly banner
    const planSliceRows = structuralPack.categories.f_sibling_capacity_budget_tabs.plan_tab_slice.rows;
    const planTabPart = partitionTrackerSheet({
      source_sheet: 'план',
      format: 'plan',
      format_metadata_available: false,
      rows: planSliceRows,
    });
    assert.equal(planTabPart.blocks.length, 0);
    assert.equal(planTabPart.row_accounting.silent_row_loss_count, 0);
  });

  test('partitions raw 2D values.get arrays cleanly without format metadata and handles empty / header-only / orphan-only inputs', () => {
    const rc06 = getRecognitionCase('RC-06');
    const raw2dPart = partitionTrackerSheet(rc06.values_only_2d_array_sheet);

    assert.equal(raw2dPart.row_accounting.silent_row_loss_count, 0);
    assert.equal(raw2dPart.row_accounting.header_row_count, 1);
    assert.equal(raw2dPart.blocks.length, 2);
    assert.equal(raw2dPart.blocks[0].heading.named_year_month, '2026-09');
    assert.deepEqual(raw2dPart.blocks[0].content_row_numbers, [3, 4]);
    assert.equal(raw2dPart.blocks[1].heading.named_year_month, '2026-08');
    assert.deepEqual(raw2dPart.blocks[1].content_row_numbers, [6]);
    assert.equal(raw2dPart.blocks[1].observed_task_date_min, '2026-08-05');
    assert.equal(raw2dPart.blocks[1].observed_task_date_max, '2026-08-20');

    // Values-only projection of full 357-row П sheet: 21 text-recognized banners (A299 degrades into A298 block), 0 lost rows
    const rc01 = getRecognitionCase('RC-01');
    const cols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    const valuesOnly357 = rc01.sheet_input.rows.map((r) => cols.map((c) => r.cells[c] ?? null));
    const partValues357 = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: valuesOnly357,
    });
    assert.equal(partValues357.row_accounting.total_input_rows, 357);
    assert.equal(partValues357.row_accounting.silent_row_loss_count, 0);
    assert.equal(partValues357.blocks.length, 21);

    // Empty, header-only, and orphan-only inputs
    const emptyPart = partitionTrackerSheet({ source_sheet: 'П', rows: [] });
    assert.equal(emptyPart.blocks.length, 0);
    assert.equal(emptyPart.row_accounting.total_input_rows, 0);
    assert.equal(emptyPart.row_accounting.silent_row_loss_count, 0);

    const headerOnlyPart = partitionTrackerSheet({
      source_sheet: 'П',
      rows: [['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче']],
    });
    assert.equal(headerOnlyPart.blocks.length, 0);
    assert.equal(headerOnlyPart.row_accounting.header_row_count, 1);
    assert.equal(headerOnlyPart.row_accounting.silent_row_loss_count, 0);

    const orphanOnlyPart = partitionTrackerSheet({
      source_sheet: 'П',
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
        ['Orphan-PreBanner-Task-SYN-002', null, null, null, 'Deliverable-Note-SYN-E002'],
      ],
    });
    assert.equal(orphanOnlyPart.blocks.length, 0);
    assert.equal(orphanOnlyPart.orphan_rows.length, 1);
    assert.equal(orphanOnlyPart.row_accounting.silent_row_loss_count, 0);

    // Nested style object { bold, fill_rgb } + array cells + Date instances
    const nestedStylePart = partitionTrackerSheet({
      source_sheet: 'П',
      rows: [
        { row_number: 1, cells: ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'] },
        {
          row_number: 2,
          style: { bold: true, fill_rgb: 'FFB6D7A8' },
          cells: ['План работ на 8 месяц (сентябрь 2026)', null, null, null],
        },
        {
          row_number: 3,
          cells: [
            'Task-SYN-950',
            new Date('2026-09-04T00:00:00.000Z'),
            new Date('2026-09-18T00:00:00.000Z'),
            'Выполнено',
          ],
        },
      ],
    });
    assert.equal(nestedStylePart.blocks.length, 1);
    assert.equal(nestedStylePart.blocks[0].observed_task_date_min, '2026-09-04');
    assert.equal(nestedStylePart.blocks[0].observed_task_date_max, '2026-09-18');
  });
});

describe('f) Candidate inspection & POLICY-01..04 preservation', () => {
  test('returns single_unambiguous_candidate ONLY when 1 primary block matches with zero competing blocks or neighbors', () => {
    const rc06 = getRecognitionCase('RC-06');
    const guardPart = partitionTrackerSheet(rc06.conservative_non_banner_guard_sheet);
    const singleRes = inspectPeriodCandidates(guardPart, { requested_month: '2026-09' });

    assert.equal(singleRes.status, 'ok');
    assert.equal(singleRes.resolution_state, 'single_unambiguous_candidate');
    assert.equal(singleRes.candidate_error_code, null);
    assert.ok(singleRes.selected_block !== null);
    assert.equal(singleRes.selected_block.heading.named_year_month, '2026-09');

    // Equivalent full-calendar-month { period_from, period_to } resolves identically
    const fullMonthRangeRes = inspectPeriodCandidates(guardPart, {
      period_from: '2026-09-01',
      period_to: '2026-09-30',
    });
    assert.equal(fullMonthRangeRes.resolution_state, 'single_unambiguous_candidate');
    assert.ok(fullMonthRangeRes.selected_block !== null);

    // Non-calendar range { period_from, period_to } surfaces POLICY-01 without guessing
    const nonCalendarRangeRes = inspectPeriodCandidates(guardPart, {
      period_from: '2026-09-09',
      period_to: '2026-10-08',
    });
    assert.equal(nonCalendarRangeRes.selected_block, null);
    assert.ok(nonCalendarRangeRes.unresolved_decisions.includes('POLICY-01'));
  });

  test('refuses to guess across multi-block months (Month 10 & Month 9), unnumbered Local neighbor (Month 7), and styled sub-banner neighbor (Month 3)', () => {
    const rc01 = getRecognitionCase('RC-01');
    const part357 = partitionTrackerSheet(rc01.sheet_input);

    // Month 10 (2026-11): A3 supplemental, A17 primary, A41 Local: 10 месяц, A44 SERM: 10 месяц
    const m10 = inspectPeriodCandidates(part357, { requested_month: '2026-11' });
    assert.equal(m10.selected_block, null);
    assert.equal(m10.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(m10.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
    assert.equal(m10.candidates.primary.length, 1);
    assert.equal(m10.candidates.supplemental.length, 1);
    assert.equal(m10.candidates.substream.length, 2);
    assert.ok(m10.unresolved_decisions.includes('POLICY-02'));

    // Month 9 (2026-10): A58 supplemental, A72 primary, A97 Local: 9 месяц, A101 SERM: 9 месяц
    const m9 = inspectPeriodCandidates(part357, { requested_month: '2026-10' });
    assert.equal(m9.selected_block, null);
    assert.equal(m9.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(m9.candidates.primary.length, 1);
    assert.equal(m9.candidates.supplemental.length, 1);
    assert.equal(m9.candidates.substream.length, 2);

    // Month 7 (2026-08): A148 primary + unnumbered trailing Local: at A186
    const m7 = inspectPeriodCandidates(part357, { requested_month: '2026-08' });
    assert.equal(m7.selected_block, null);
    assert.equal(m7.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(m7.candidates.primary.length, 1);
    assert.equal(m7.candidates.unnumbered_substream_neighbors.length, 1);
    const neighbor186 = m7.candidates.unnumbered_substream_neighbors[0];
    assert.equal(neighbor186.banner_row_number ?? neighbor186.start_row ?? neighbor186.row_number, 186);

    // Month 3 (2026-04): empty A298 + unrecognized styled sub-banner A299
    const m3 = inspectPeriodCandidates(part357, { requested_month: '2026-04' });
    assert.equal(m3.selected_block, null);
    assert.equal(m3.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(m3.candidates.primary.length, 1);
    assert.equal(m3.candidates.styled_subbanner_neighbors.length, 1);
    const neighbor299 = m3.candidates.styled_subbanner_neighbors[0];
    assert.equal(neighbor299.banner_row_number ?? neighbor299.start_row ?? neighbor299.row_number, 299);
  });

  test('keeps missing year (П!A343) and unanchored ordinal (Трекер \"1 месяц\") unresolved despite task dates or neighbor banners', () => {
    const rc01 = getRecognitionCase('RC-01');
    const part357 = partitionTrackerSheet(rc01.sheet_input);

    // Yearless П!A343 ('План работ на 1 месяц (февраль)') queried for 2026-02
    const feb = inspectPeriodCandidates(part357, { requested_month: '2026-02' });
    assert.equal(feb.selected_block, null);
    assert.equal(feb.candidates.yearless.length, 1);
    assert.equal(feb.candidates.yearless[0].heading.calendar_year, null);
    assert.ok(feb.unresolved_decisions.includes('POLICY-02'));

    // Dated-diagnostic-derived Трекер '1 месяц' (RC-03) queried for 2026-09
    const rc03 = getRecognitionCase('RC-03');
    for (const scen of rc03.scenarios) {
      const trkPart = partitionTrackerSheet(scen.sheet_input);
      assert.equal(trkPart.row_accounting.silent_row_loss_count, 0);
      assert.equal(trkPart.blocks.length, 1);
      assert.equal(trkPart.blocks[0].heading.heading_kind, 'ordinal_month_only');
      assert.equal(trkPart.blocks[0].heading.calendar_year, null);
      assert.equal(trkPart.blocks[0].heading.calendar_month, null);

      const trkCand = inspectPeriodCandidates(trkPart, { requested_month: scen.requested_month });
      assert.equal(trkCand.selected_block, null);
      assert.equal(trkCand.candidates.unanchored_ordinal.length, 1);
      assert.ok(trkCand.unresolved_decisions.includes('POLICY-02'));
    }

    // Synthetic Трекер multi-block sheet (RC-06): 'Сентябрь 2026' + 'Сентябрь 2026 (дополнительный)' -> ambiguous
    const rc06 = getRecognitionCase('RC-06');
    const multiTrkPart = partitionTrackerSheet(rc06.synthetic_tracker_multi_block_sheet);
    assert.equal(multiTrkPart.blocks.length, 4);
    const multiTrkSept = inspectPeriodCandidates(multiTrkPart, { requested_month: '2026-09' });
    assert.equal(multiTrkSept.selected_block, null);
    assert.equal(multiTrkSept.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');

    // Cross-month explicit date range queried by single YYYY-MM -> selected_block === null (POLICY-01)
    const crossPart = partitionTrackerSheet({
      source_sheet: 'П',
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
        ['План работ на 8 месяц (09.09.2026 - 08.10.2026)', null, null, null],
        ['Task-SYN-901', '2026-09-15', '2026-10-05', 'Выполнено'],
      ],
    });
    const crossQuery = inspectPeriodCandidates(crossPart, { requested_month: '2026-09' });
    assert.equal(crossQuery.selected_block, null);
    assert.equal(crossQuery.candidates.cross_month_explicit_overlap.length, 1);
    assert.ok(crossQuery.unresolved_decisions.includes('POLICY-01'));

    // Non-matching month -> no_matching_candidates / TASK_PERIOD_NOT_FOUND
    const notFound = inspectPeriodCandidates(crossPart, { requested_month: '2025-01' });
    assert.equal(notFound.selected_block, null);
    assert.equal(notFound.resolution_state, 'no_matching_candidates');
    assert.equal(notFound.candidate_error_code, 'TASK_PERIOD_NOT_FOUND');

    // Invalid query -> INVALID_PERIOD_QUERY
    for (const badQuery of [{}, { requested_month: '2026-13' }, { period_from: '2026-10-10', period_to: '2026-10-01' }]) {
      const badRes = inspectPeriodCandidates(crossPart, badQuery);
      assert.equal(badRes.status, 'invalid_query');
      assert.equal(badRes.candidate_error_code, 'INVALID_PERIOD_QUERY');
      assert.equal(badRes.selected_block, null);
    }
  });

  test('refuses auto-selection on HEADING_LABEL_DATE_RANGE_MISMATCH and double-parenthesized contradictory headings (POLICY-02)', () => {
    // Single-parenthesized contradictory heading: named August 2026 vs explicit September 2026 range
    const singleMisH = recognizeTrackerHeading('Август 2026 (01.09.2026 - 30.09.2026)');
    assert.equal(singleMisH.recognized, true);
    assert.equal(singleMisH.heading_kind, 'explicit_date_range');
    assert.equal(singleMisH.named_year_month, '2026-08');
    assert.equal(singleMisH.explicit_period_from, '2026-09-01');
    assert.equal(singleMisH.explicit_period_to, '2026-09-30');
    assert.ok(singleMisH.ambiguity_codes.includes('HEADING_LABEL_DATE_RANGE_MISMATCH'));
    assert.ok(singleMisH.unresolved_fields.includes('implementation_month'));

    const singleMisPart = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
        ['Август 2026 (01.09.2026 - 30.09.2026)', null, null, null],
        ['Task-SYN-MIS-001', '2026-09-05', '2026-09-20', 'Выполнено'],
      ],
    });
    assert.equal(singleMisPart.blocks.length, 1);

    for (const queriedMonth of ['2026-08', '2026-09']) {
      const res = inspectPeriodCandidates(singleMisPart, { requested_month: queriedMonth });
      assert.equal(res.selected_block, null, `Must not auto-select mismatched heading on ${queriedMonth}`);
      assert.equal(res.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
      assert.equal(res.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
      assert.ok(res.unresolved_decisions.includes('POLICY-02'));
    }

    // Double-parenthesized contradictory banner in values-only mode + sibling numbered substream
    const doubleMisH = recognizeTrackerHeading(
      'План работ на 7 месяц (август 2026) (01.09.2026 - 30.09.2026)'
    );
    assert.equal(doubleMisH.recognized, true);
    assert.equal(doubleMisH.heading_kind, 'explicit_date_range');
    assert.equal(doubleMisH.ordinal_month, 7);
    assert.equal(doubleMisH.named_year_month, '2026-08');
    assert.equal(doubleMisH.explicit_period_from, '2026-09-01');
    assert.equal(doubleMisH.explicit_period_to, '2026-09-30');
    assert.ok(doubleMisH.ambiguity_codes.includes('HEADING_LABEL_DATE_RANGE_MISMATCH'));
    assert.ok(doubleMisH.unresolved_fields.includes('implementation_month'));

    const doubleMisPart = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
        ['План работ на 8 месяц (октябрь 2026)', null, null, null],
        ['Task-SYN-MIS-010', '2026-10-03', '2026-10-15', 'Выполнено'],
        ['План работ на 7 месяц (август 2026) (01.09.2026 - 30.09.2026)', null, null, null],
        ['Task-SYN-MIS-011', '2026-09-04', '2026-09-19', 'Выполнено'],
        ['План работ по Local: 7 месяц', null, null, null],
        ['Task-SYN-MIS-012', '2026-09-10', '2026-09-25', 'В работе'],
      ],
    });
    assert.equal(doubleMisPart.row_accounting.silent_row_loss_count, 0);
    assert.equal(doubleMisPart.blocks.length, 3, 'Double-paren mismatched heading must split cleanly in values-only mode');
    assert.deepEqual(doubleMisPart.blocks[0].content_row_numbers, [3]);
    assert.deepEqual(doubleMisPart.blocks[1].content_row_numbers, [5]);
    assert.deepEqual(doubleMisPart.blocks[2].content_row_numbers, [7]);

    for (const queriedMonth of ['2026-08', '2026-09']) {
      const res = inspectPeriodCandidates(doubleMisPart, { requested_month: queriedMonth });
      assert.equal(res.selected_block, null);
      assert.equal(res.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
      assert.equal(res.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
      assert.ok(res.unresolved_decisions.includes('POLICY-02'));
    }
  });

  test('distinguishes full-calendar-month explicit date ranges from partial intra-month explicit date ranges (POLICY-01)', () => {
    // Full-calendar-month explicit ranges (30-day Sept, 29-day leap Feb, 31-day Aug) resolve unambiguously when isolated
    for (const [bannerText, monthKey] of [
      ['План работ на 8 месяц (01.09.2026 - 30.09.2026)', '2026-09'],
      ['План работ на 1 месяц (01.02.2024 - 29.02.2024)', '2024-02'],
      ['План работ на 7 месяц (01.08.2026 - 31.08.2026)', '2026-08'],
    ]) {
      const h = recognizeTrackerHeading(bannerText);
      assert.equal(h.heading_kind, 'explicit_date_range');
      assert.equal(h.ambiguity_codes.includes('PARTIAL_MONTH_EXPLICIT_RANGE'), false);

      const p = partitionTrackerSheet({
        source_sheet: 'П',
        rows: [
          ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
          [bannerText, null, null, null],
          ['Task-SYN-FULL-001', `${monthKey}-05`, `${monthKey}-20`, 'Выполнено'],
        ],
      });
      const c = inspectPeriodCandidates(p, { requested_month: monthKey });
      assert.equal(c.resolution_state, 'single_unambiguous_candidate');
      assert.equal(c.candidate_error_code, null);
      assert.ok(c.selected_block !== null);
    }

    // Partial intra-month explicit ranges (10..20 Sept 2026; 01..28 Feb 2024 in leap year) must NOT auto-select as full calendar months
    for (const [partialBanner, monthKey, fullFrom, fullTo] of [
      ['План работ на 8 месяц (10.09.2026 - 20.09.2026)', '2026-09', '2026-09-01', '2026-09-30'],
      ['План работ на 1 месяц (01.02.2024 - 28.02.2024)', '2024-02', '2024-02-01', '2024-02-29'],
    ]) {
      const ph = recognizeTrackerHeading(partialBanner);
      assert.equal(ph.heading_kind, 'explicit_date_range');
      assert.equal(ph.date_range_valid, true);
      assert.ok(ph.ambiguity_codes.includes('PARTIAL_MONTH_EXPLICIT_RANGE'));
      assert.ok(ph.unresolved_fields.includes('implementation_month'));

      const pp = partitionTrackerSheet({
        source_sheet: 'П',
        rows: [
          ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
          [partialBanner, null, null, null],
          ['Task-SYN-PART-001', `${monthKey}-12`, `${monthKey}-18`, 'Выполнено'],
        ],
      });

      for (const query of [
        { requested_month: monthKey },
        { period_from: fullFrom, period_to: fullTo },
      ]) {
        const pc = inspectPeriodCandidates(pp, query);
        assert.equal(pc.selected_block, null);
        assert.equal(pc.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
        assert.equal(pc.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
        assert.equal(pc.candidates.cross_month_explicit_overlap.length, 1);
        assert.ok(pc.unresolved_decisions.includes('POLICY-01'));
      }
    }
  });

  test('preserves cross-month task rows, carryovers, undated completed rows, non-date anomalies, zero Doc-section mapping, and unresolved-business-cases.json', () => {
    const rc01 = getRecognitionCase('RC-01');
    const part357 = partitionTrackerSheet(rc01.sheet_input);

    // П!A4 (2026-10-30 inside Month 10 ноябрь 2026 block A3..A16) remains in block 0 with cross_month_row_numbers=[4]
    const blockA3 = part357.blocks[0];
    assert.ok(blockA3.content_row_numbers.includes(4), 'П!A4 must remain in enclosing П!A3 block');
    assert.ok(blockA3.cross_month_row_numbers.includes(4), 'П!A4 must be flagged in cross_month_row_numbers');

    // Non-date cells in B/C (B8 string, B65=4, B67=5, B239, B282, B291, C296) recorded as row_anomalies without dropping rows
    const anomalyCoords = new Set(part357.row_anomalies.map((a) => `${a.column}${a.row_number}`));
    for (const expectedCoord of ['B8', 'B65', 'B67', 'B239', 'B282', 'B291', 'C296']) {
      assert.ok(anomalyCoords.has(expectedCoord), `Expected row_anomalies to record ${expectedCoord}`);
    }

    // Carryovers (e.g. 61, 62, 67, 123..126) and undated completed rows (195, 310, 311) remain in their enclosing blocks
    const allBlockContentRows = new Set(part357.blocks.flatMap((b) => b.content_row_numbers));
    for (const mustRemainRow of [8, 61, 62, 65, 67, 123, 124, 125, 126, 195, 296, 310, 311]) {
      assert.ok(allBlockContentRows.has(mustRemainRow), `Row ${mustRemainRow} must not be filtered out`);
    }

    // Zero status-to-Google-Doc-section mapping anywhere in partition or candidate inspection output
    const serializedPartition = JSON.stringify({
      diagnostics: part357.diagnostics,
      safe_heading_catalog: part357.safe_heading_catalog,
      blocks_meta: part357.blocks.map(({ content_rows, ...rest }) => rest),
    });
    for (const forbiddenSectionKey of [
      'section_vypolneno',
      'section_ozhidaem_ot_klienta',
      'section_plan_na_sleduyushchiy_period',
      'Ожидаем от клиента',
      'План на следующий период',
    ]) {
      assert.equal(serializedPartition.includes(forbiddenSectionKey), false);
    }

    // All 7 cases in fixtures/tracker/unresolved-business-cases.json retain approved_expected_output === null
    assert.equal(unresolvedPack.cases.length, 7);
    for (const c of unresolvedPack.cases) {
      assert.equal(c.resolution_status, 'UNRESOLVED_PENDING_OWNER_DECISION');
      assert.strictEqual(c.approved_expected_output, null);
    }
  });
});

describe('g) Untrusted input, prototype safety & diagnostic privacy audit', () => {
  test('never leaks private task prose, URLs, executors, custom brand tokens, or styled sub-banner text in diagnostics or safe_heading_catalog', () => {
    const rc07 = getRecognitionCase('RC-07');
    const partFixture = partitionTrackerSheet(rc07.sheet_input);
    const candFixture = inspectPeriodCandidates(partFixture, { ordinal_month: 5 });

    const fixtureSafeDump = JSON.stringify({
      diagnostics: partFixture.diagnostics,
      safe_heading_catalog: partFixture.safe_heading_catalog,
      row_anomalies: partFixture.row_anomalies,
      cand_diagnostics: candFixture.diagnostics,
    });
    for (const canary of rc07.canary_tokens_must_never_appear_in_diagnostics) {
      assert.equal(
        fixtureSafeDump.includes(canary),
        false,
        `Canary token "${canary}" leaked into diagnostics / safe_heading_catalog / row_anomalies`
      );
    }

    // Direct adversarial probe with exact literal canary strings from specification
    const literalCanaries = [
      'PRIVATE_CLIENT_SECRET_TASK_999',
      'https://client-secret-domain.com/doc',
      'client-secret-domain.com',
      'Executor-Private-Name',
      'SecretClientBrand',
      'Unrecognized-Secret-Styled-Banner-999',
      '(unclosed[regex',
    ];

    const customBrandHeading = recognizeTrackerHeading('План работ по SecretClientBrand: 5 месяц');
    assert.equal(customBrandHeading.heading_kind, 'substream_numbered');
    assert.equal(customBrandHeading.substream_kind, 'other');
    assert.equal(JSON.stringify(customBrandHeading).includes('SecretClientBrand'), false);

    const adversarialPart = partitionTrackerSheet({
      source_sheet: '__proto__',
      format: 'plan',
      format_metadata_available: true,
      rows: [
        { row_number: 1, cells: { A: 'Задача', B: 'Дата начала', C: 'Дата окончания', D: 'Статус по задаче' } },
        { row_number: 2, bold: true, fill_rgb: 'FF134F5C', cells: { A: 'План работ по SecretClientBrand: 5 месяц' } },
        {
          row_number: 3,
          cells: {
            A: 'PRIVATE_CLIENT_SECRET_TASK_999 (unclosed[regex',
            B: 'PRIVATE_CLIENT_SECRET_TASK_999',
            C: '31.09.2026',
            D: '__proto__',
            E: 'https://client-secret-domain.com/doc',
            F: 'Executor-Private-Name',
            G: 'constructor',
          },
        },
        {
          row_number: 4,
          bold: true,
          fill_rgb: 'FF00FFFF',
          cells: { A: 'Unrecognized-Secret-Styled-Banner-999 (unclosed[regex' },
        },
      ],
    });

    const adversarialCand = inspectPeriodCandidates(adversarialPart, {
      requested_month: '2026-09',
    });
    const classifyProto = classifyTrackerSheetFormat(['__proto__', 'constructor', 'toString', 'П']);
    assert.equal(classifyProto.selected_sheet, 'П');

    const safeTelemetryJson = JSON.stringify({
      part_diagnostics: adversarialPart.diagnostics,
      safe_heading_catalog: adversarialPart.safe_heading_catalog,
      row_anomalies: adversarialPart.row_anomalies,
      cand_diagnostics: adversarialCand.diagnostics,
      classify_diagnostics: classifyProto.diagnostics,
    });

    for (const canary of literalCanaries) {
      assert.equal(
        safeTelemetryJson.includes(canary),
        false,
        `Literal canary "${canary}" must NEVER appear in diagnostics, safe_heading_catalog, or row_anomalies`
      );
    }

    // Verify zero Object.prototype pollution
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'row_number'), false);
  });
});

describe('h) Sanitization & epistemic-boundary audit of fixtures/tracker-recognition/recognition-cases.json', () => {
  test('enforces strict URL, domain, email, long-token, placeholder, and synthetic Трекер provenance rules', () => {
    const recDir = path.join(REPO_ROOT, 'fixtures/tracker-recognition');
    const entries = fs.readdirSync(recDir);
    assert.deepEqual(entries.slice().sort(), ['real-tracker-reporting-cases.json', 'recognition-cases.json']);

    assert.equal(recognitionPack.stage_id, 'tracker-recognition');
    const seenKinds = new Set(recognitionPack.cases.map((c) => c.evidence_kind));
    assert.deepEqual(
      seenKinds,
      new Set([
        'real_retained_projection_sanitized',
        'dated_diagnostic_derived_synthetic',
        'synthetic_edge_case',
      ])
    );

    // Every case containing a 'Трекер' sheet_input must explicitly set direct_real_tracker_workbook_inspected === false
    for (const c of recognitionPack.cases) {
      const dumped = JSON.stringify(c);
      if (dumped.includes('"source_sheet":"Трекер"')) {
        assert.equal(
          c.direct_real_tracker_workbook_inspected,
          false,
          `Case ${c.case_id} touching Трекер must explicitly declare direct_real_tracker_workbook_inspected=false`
        );
        assert.notEqual(
          c.evidence_kind,
          'real_retained_projection_sanitized',
          `Case ${c.case_id} must never label synthetic Трекер rows as real_retained_projection_sanitized`
        );
      }
    }



    const syntheticGoogleUrlRe =
      /^https:\/\/docs\.google\.com\/(document|spreadsheets)\/d\/SYNTHETIC_[A-Z0-9_]+\/edit$/;
    const urlExtractRe = /https?:\/\/[^\s"'<>)]+/g;
    const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const forbiddenTldDomainRe =
      /\b(?!docs\.google\.com\b)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ru|su|рф|net|org|pro|live|io|ai|dev|biz|info|me|co|uk|de|com)\b/i;
    const longIdTokenRe = /\b[A-Za-z0-9_-]{28,}\b/g;

    for (const { path: jsonPath, value } of collectAllStrings(recognitionPack, 'recognition')) {
      assert.equal(emailRe.test(value), false, `Forbidden email pattern at ${jsonPath}: ${value}`);

      for (const u of value.match(urlExtractRe) || []) {
        assert.match(u, syntheticGoogleUrlRe, `Non-synthetic URL at ${jsonPath}: ${u}`);
      }

      const stripped = value.replace(
        /https:\/\/docs\.google\.com\/(?:document|spreadsheets)\/d\/SYNTHETIC_[A-Z0-9_]+\/edit/g,
        ''
      );
      assert.equal(
        forbiddenTldDomainRe.test(stripped),
        false,
        `Forbidden non-.test domain at ${jsonPath}: ${value}`
      );

      for (const tok of value.match(longIdTokenRe) || []) {
        if (tok.startsWith('SYNTHETIC_')) continue;
        if (/^[A-Za-z]+(?:_[A-Za-z0-9]+){2,}$/.test(tok)) continue;
        if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+){3,}$/.test(tok)) continue;
        assert.fail(`Forbidden real/untracked long ID token at ${jsonPath}: ${tok}`);
      }
    }

    const bannerRowNums = new Set(
      structuralPack.categories.a_regular_named_month_headings_and_banner_catalog.all_22_section_banners.map(
        (b) => b.row_number
      )
    );
    const pRows = collectPRowObjects(recognitionPack);
    assert.equal(pRows.length, 329);
    for (const rowObj of pRows) {
      if (!bannerRowNums.has(rowObj.row_number)) {
        assert.match(rowObj.cells.A, /-SYN-\d{3}$/);
      }
      if (rowObj.cells.F !== null) {
        assert.match(rowObj.cells.F, /^Executor-SYN-\d{2}$/);
      }
      if (rowObj.cells.E !== null) {
        assert.ok(
          syntheticGoogleUrlRe.test(rowObj.cells.E) || /^Deliverable-Note-SYN-E\d{3}$/.test(rowObj.cells.E)
        );
      }
    }
  });
});

function assertZeroNonEnumerableOwnProperties(node, currentPath = '$', seen = new WeakSet()) {
  if (node === null || typeof node !== 'object') return;
  if (seen.has(node)) return;
  seen.add(node);

  assert.equal(
    Object.getOwnPropertySymbols(node).length,
    0,
    `Unexpected own Symbol property at ${currentPath}`
  );

  const ownNames = Object.getOwnPropertyNames(node);
  const enumKeys = Object.keys(node);
  if (Array.isArray(node)) {
    const nonLengthOwn = ownNames.filter((k) => k !== 'length');
    assert.deepEqual(
      nonLengthOwn,
      enumKeys,
      `Unexpected non-enumerable own array property at ${currentPath}`
    );
    node.forEach((item, idx) =>
      assertZeroNonEnumerableOwnProperties(item, `${currentPath}[${idx}]`, seen)
    );
  } else {
    assert.equal(
      ownNames.length,
      enumKeys.length,
      `Unexpected non-enumerable own object property at ${currentPath}: ${ownNames.filter((k) => !enumKeys.includes(k)).join(', ')}`
    );
    for (const key of enumKeys) {
      assertZeroNonEnumerableOwnProperties(node[key], `${currentPath}.${key}`, seen);
    }
  }
}

describe('i) Values-only boundary uncertainty & JSON transport parity regressions', () => {
  test('ROOT-01: real-derived RC-01 A:J values-only projection (2026-04) preserves all 357 rows and refuses auto-selecting banner 298 across 2D-array, object-row, and JSON-serialized inputs', () => {
    const rc01 = getRecognitionCase('RC-01');
    const cols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    const row299RawText = rc01.sheet_input.rows.find((r) => r.row_number === 299).cells.A;

    const valuesOnly357 = rc01.sheet_input.rows.map((r) => cols.map((c) => r.cells[c] ?? null));
    const partValues357 = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: valuesOnly357,
    });

    assert.equal(partValues357.row_accounting.total_input_rows, 357);
    assert.equal(partValues357.row_accounting.silent_row_loss_count, 0);
    assert.equal(partValues357.blocks.length, 21);

    assert.ok(
      partValues357.diagnostics.some((d) => d.code === 'FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE'),
      'Expected FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE diagnostic'
    );
    assert.ok(
      partValues357.diagnostics.some(
        (d) =>
          d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY' &&
          d.row_number === 299 &&
          d.banner_row_number === 298
      ),
      'Expected MISSING_STYLE_METADATA_VALUES_ONLY referencing row 299 / banner 298'
    );

    const block298 = partValues357.blocks.find((b) => b.banner_row_number === 298);
    assert.ok(block298, 'Expected block at banner row 298');
    assert.equal(block298.content_row_count, 24);
    assert.equal(block298.style_boundary_uncertainty, true);
    assert.ok(block298.unverified_a_only_row_numbers.includes(299));
    assert.ok(block298.ambiguity_codes.includes('MISSING_STYLE_METADATA_VALUES_ONLY'));
    assert.ok(block298.ambiguity_codes.includes('MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'));
    assert.ok(block298.unresolved_fields.includes('style_boundary_verification'));

    const cat298 = partValues357.safe_heading_catalog.find((e) => e.row_number === 298);
    assert.ok(cat298, 'Expected safe_heading_catalog entry for row 298');
    assert.equal(cat298.style_boundary_uncertainty, true);
    assert.ok(cat298.unverified_a_only_row_numbers.includes(299));

    // Zero leaked cell text in diagnostics or safe_heading_catalog
    const safePartDump = JSON.stringify({
      diagnostics: partValues357.diagnostics,
      safe_heading_catalog: partValues357.safe_heading_catalog,
    });
    assert.equal(safePartDump.includes(row299RawText), false, 'Must not leak row 299 cell text');
    assert.equal(/-SYN-\d{3}/.test(safePartDump), false, 'Must not leak sanitized task/subheading prose');

    // Object-row values-only projections (without bold/fill_rgb, explicit false, and bold-only without fill_rgb)
    const objRowsNoStyle = rc01.sheet_input.rows.map((r) => ({
      row_number: r.row_number,
      cells: { ...r.cells },
    }));
    const partObjExplicitFalse = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: objRowsNoStyle,
    });
    const partObjImplicitNoStyle = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      rows: objRowsNoStyle,
    });
    const partObjBoldOnlyNoFill = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      rows: rc01.sheet_input.rows.map((r) => ({
        row_number: r.row_number,
        bold: Boolean(r.bold),
        cells: { ...r.cells },
      })),
    });
    const partValues357Json = JSON.parse(JSON.stringify(partValues357));

    assert.deepEqual(partValues357Json, partValues357);

    const directCand202604 = inspectPeriodCandidates(partValues357, { requested_month: '2026-04' });
    const jsonCand202604 = inspectPeriodCandidates(partValues357Json, { requested_month: '2026-04' });
    assert.deepEqual(jsonCand202604, directCand202604);

    for (const [variantLabel, partVariant] of [
      ['2d_values_only', partValues357],
      ['2d_values_only_json_roundtrip', partValues357Json],
      ['obj_rows_format_false', partObjExplicitFalse],
      ['obj_rows_implicit_no_style', partObjImplicitNoStyle],
      ['obj_rows_bold_only_no_fill', partObjBoldOnlyNoFill],
    ]) {
      const res = inspectPeriodCandidates(partVariant, { requested_month: '2026-04' });
      assert.equal(res.status, 'ok', `${variantLabel}: expected status ok`);
      assert.equal(res.selected_block, null, `${variantLabel}: must NOT auto-select banner 298`);
      assert.equal(res.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS', `${variantLabel}: expected TASK_PERIOD_AMBIGUOUS`);
      assert.equal(
        res.resolution_state,
        'ambiguous_multiple_blocks_pending_policy',
        `${variantLabel}: expected ambiguous_multiple_blocks_pending_policy`
      );
      assert.ok(res.unresolved_decisions.includes('POLICY-02'), `${variantLabel}: expected POLICY-02`);
      assert.ok(
        res.diagnostics.some(
          (d) => d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY' && d.banner_row_number === 298
        ),
        `${variantLabel}: expected MISSING_STYLE_METADATA_VALUES_ONLY in candidate diagnostics`
      );
      assert.ok(
        res.diagnostics.some(
          (d) =>
            d.code === 'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER' &&
            d.banner_row_number === 298 &&
            Array.isArray(d.unverified_a_only_row_numbers) &&
            d.unverified_a_only_row_numbers.includes(299)
        ),
        `${variantLabel}: expected MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER in candidate diagnostics`
      );
      const candDiagStr = JSON.stringify(res.diagnostics);
      assert.equal(candDiagStr.includes(row299RawText), false);
      assert.equal(/-SYN-\d{3}/.test(candDiagStr), false);
    }
  });

  test('ROOT-01: flags values-only plan bare-month truncation uncertainty while preserving complete-style RC-01 (2026-03 & 2026-04) and clean values-only RC-06 (2026-08 vs 2026-09)', () => {
    const rc01 = getRecognitionCase('RC-01');
    const rc06 = getRecognitionCase('RC-06');

    // 1. Values-only 'plan' bare-month truncation uncertainty ('Апрель' at row 4 after March 2026 at row 2)
    const barePart = partitionTrackerSheet(rc06.values_only_plan_bare_month_sheet);
    assert.equal(barePart.row_accounting.total_input_rows, 5);
    assert.equal(barePart.row_accounting.silent_row_loss_count, 0);
    assert.ok(
      barePart.diagnostics.some(
        (d) =>
          d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY' &&
          d.row_number === 4 &&
          d.banner_row_number === 2
      )
    );

    const marchBlk = barePart.blocks.find((b) => b.banner_row_number === 2);
    assert.ok(marchBlk);
    assert.equal(marchBlk.style_boundary_uncertainty, true);
    assert.ok(marchBlk.unverified_a_only_row_numbers.includes(4));
    assert.ok(marchBlk.ambiguity_codes.includes('MISSING_STYLE_METADATA_VALUES_ONLY'));
    assert.ok(
      marchBlk.ambiguity_codes.includes('TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE')
    );
    assert.ok(marchBlk.unresolved_fields.includes('style_boundary_verification'));

    const bareMarchDirect = inspectPeriodCandidates(barePart, { requested_month: '2026-03' });
    const bareMarchJson = inspectPeriodCandidates(JSON.parse(JSON.stringify(barePart)), {
      requested_month: '2026-03',
    });
    assert.deepEqual(bareMarchJson, bareMarchDirect);
    assert.equal(bareMarchDirect.selected_block, null);
    assert.equal(bareMarchDirect.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(bareMarchDirect.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
    assert.ok(bareMarchDirect.unresolved_decisions.includes('POLICY-02'));
    assert.ok(
      bareMarchDirect.diagnostics.some((d) => d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY')
    );
    assert.ok(
      bareMarchDirect.diagnostics.some(
        (d) => d.code === 'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'
      )
    );

    // 2. Complete-style RC-01 preservation: 2026-03 (П!A324 with uncolored bold subheadings 325, 331, 336) stays single_unambiguous_candidate; 2026-04 stays 22 blocks + styled_subbanner_neighbors
    const part357Styled = partitionTrackerSheet(rc01.sheet_input);
    assert.equal(part357Styled.blocks.length, 22);

    const styled202603 = inspectPeriodCandidates(part357Styled, { requested_month: '2026-03' });
    assert.equal(styled202603.resolution_state, 'single_unambiguous_candidate');
    assert.equal(styled202603.candidate_error_code, null);
    assert.ok(styled202603.selected_block !== null);
    assert.equal(styled202603.selected_block.banner_row_number, 324);
    assert.equal(styled202603.selected_block.style_boundary_uncertainty, false);
    assert.deepEqual(
      inspectPeriodCandidates(JSON.parse(JSON.stringify(part357Styled)), {
        requested_month: '2026-03',
      }),
      styled202603
    );

    const styled202604 = inspectPeriodCandidates(part357Styled, { requested_month: '2026-04' });
    assert.equal(styled202604.selected_block, null);
    assert.equal(styled202604.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(styled202604.candidates.styled_subbanner_neighbors.length, 1);
    assert.equal(styled202604.candidates.styled_subbanner_neighbors[0].banner_row_number, 299);
    assert.deepEqual(
      inspectPeriodCandidates(JSON.parse(JSON.stringify(part357Styled)), {
        requested_month: '2026-04',
      }),
      styled202604
    );

    // 3. Clean vs uncertain blocks in RC-06.values_only_2d_array_sheet
    const raw2dPart = partitionTrackerSheet(rc06.values_only_2d_array_sheet);
    const cleanAug = inspectPeriodCandidates(raw2dPart, { requested_month: '2026-08' });
    assert.equal(cleanAug.resolution_state, 'single_unambiguous_candidate');
    assert.equal(cleanAug.candidate_error_code, null);
    assert.ok(cleanAug.selected_block !== null);
    assert.equal(cleanAug.selected_block.banner_row_number, 5);
    assert.equal(cleanAug.selected_block.style_boundary_uncertainty, false);
    assert.deepEqual(
      inspectPeriodCandidates(JSON.parse(JSON.stringify(raw2dPart)), {
        requested_month: '2026-08',
      }),
      cleanAug
    );

    const uncertainSept = inspectPeriodCandidates(raw2dPart, { requested_month: '2026-09' });
    assert.equal(uncertainSept.selected_block, null);
    assert.equal(uncertainSept.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(uncertainSept.resolution_state, 'ambiguous_multiple_blocks_pending_policy');
    assert.ok(uncertainSept.unresolved_decisions.includes('POLICY-02'));
    assert.ok(
      uncertainSept.diagnostics.some((d) => d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY')
    );
    assert.ok(
      uncertainSept.diagnostics.some(
        (d) => d.code === 'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'
      )
    );
    assert.deepEqual(
      inspectPeriodCandidates(JSON.parse(JSON.stringify(raw2dPart)), {
        requested_month: '2026-09',
      }),
      uncertainSept
    );
  });

  test('ROOT-02: guarantees zero non-enumerable properties and exact direct vs JSON.parse(JSON.stringify(partition)) parity across all invalid-heading branches and full RC-01', () => {
    const codeOnly = stripJsComments(fs.readFileSync(CANDIDATE_MODULE_PATH, 'utf8'));
    assert.equal(
      /\bObject\.defineProperty\s*\(/.test(codeOnly),
      false,
      'Candidate module must not define non-enumerable properties via Object.defineProperty'
    );

    const rc01 = getRecognitionCase('RC-01');
    const rc05 = getRecognitionCase('RC-05');

    // Check recognizeTrackerHeading outputs across representative valid, unrecognized, and all invalid branches
    for (const sampleHeading of [
      'Task-SYN-001',
      'План работ на 8 месяц (сентябрь 2026)',
      'План работ на 8 месяц (01.09.2026 - 30.09.2026)',
      'План работ на 1 месяц (февраль)',
      '1 месяц',
      'План работ по Local: 8 месяц',
      'План работ по Local:',
      ...rc05.invalid_heading_json_parity_subcases.map((s) => s.invalid_banner_text),
      'Сентябрь 0099',
    ]) {
      const h = recognizeTrackerHeading(sampleHeading);
      assertZeroNonEnumerableOwnProperties(h, `heading(${sampleHeading})`);
      assert.equal(Array.isArray(h.syntactic_year_month_hints), true);
      assert.equal(
        Object.prototype.propertyIsEnumerable.call(h, 'syntactic_year_month_hints'),
        true
      );
      for (const hint of h.syntactic_year_month_hints) {
        assert.match(hint, /^\d{4}-\d{2}$/);
      }
      assert.deepEqual(JSON.parse(JSON.stringify(h)), h);
    }

    // Root's exact 4-row ROOT-02 reproduction (where valid September banner is banner_row_number === 3)
    const root02ExactPart = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: [
        ['План работ на 8 месяц (31.09.2026 - 30.09.2026)', null, null, null],
        ['Task-SYN-901', '2026-09-05', '2026-09-12', 'Выполнено'],
        ['План работ на 9 месяц (сентябрь 2026)', null, null, null],
        ['Task-SYN-902', '2026-09-15', '2026-09-25', 'Выполнено'],
      ],
    });
    assertZeroNonEnumerableOwnProperties(root02ExactPart, 'root02ExactPart');
    assert.deepEqual(JSON.parse(JSON.stringify(root02ExactPart)), root02ExactPart);

    const root02Direct = inspectPeriodCandidates(root02ExactPart, { requested_month: '2026-09' });
    const root02Json = inspectPeriodCandidates(JSON.parse(JSON.stringify(root02ExactPart)), {
      requested_month: '2026-09',
    });
    assert.deepEqual(root02Json, root02Direct);
    assert.equal(root02Json.selected_block, null, 'Must NOT auto-select banner 3 after JSON roundtrip');
    assert.equal(root02Json.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(root02Json.candidates.invalid_date_headings.length, 1);
    assert.equal(root02Json.candidates.primary.length, 1);
    assert.equal(root02Json.candidates.primary[0].banner_row_number, 3);

    // All 5 invalid-heading branches (4 invalid_explicit_date_range + 1 YEAR_OUT_OF_RANGE) across requested_month & period_from/period_to
    assert.equal(rc05.invalid_heading_json_parity_subcases.length, 5);
    for (const sub of rc05.invalid_heading_json_parity_subcases) {
      const hInvalid = recognizeTrackerHeading(sub.invalid_banner_text);
      assert.deepEqual(hInvalid.syntactic_year_month_hints, sub.expected_syntactic_hints);
      assert.equal(JSON.stringify(hInvalid).includes('31.09.2026'), false);
      assert.equal(JSON.stringify(hInvalid).includes('0099'), false);

      const styledPart = partitionTrackerSheet({
        source_sheet: 'П',
        format: 'plan',
        format_metadata_available: true,
        rows: [
          {
            row_number: 1,
            cells: {
              A: 'Задача',
              B: 'Дата начала',
              C: 'Дата окончания',
              D: 'Статус по задаче',
              E: undefined,
            },
          },
          {
            row_number: 2,
            bold: true,
            fill_rgb: 'FF134F5C',
            cells: { A: sub.invalid_banner_text, B: undefined },
          },
          {
            row_number: 3,
            cells: { A: 'Task-SYN-911', B: '2026-09-04', C: '2026-09-12', D: 'Выполнено' },
          },
          {
            row_number: 4,
            bold: true,
            fill_rgb: 'FF134F5C',
            cells: { A: sub.valid_banner_text },
          },
          {
            row_number: 5,
            cells: { A: 'Task-SYN-912', B: '2026-09-15', C: '2026-09-26', D: 'Выполнено' },
          },
        ],
      });

      const valuesPart = partitionTrackerSheet({
        source_sheet: 'П',
        format: 'plan',
        format_metadata_available: false,
        rows: [
          ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче'],
          [sub.invalid_banner_text, null, null, null],
          ['Task-SYN-911', '2026-09-04', '2026-09-12', 'Выполнено'],
          [sub.valid_banner_text, null, null, null],
          ['Task-SYN-912', '2026-09-15', '2026-09-26', 'Выполнено'],
        ],
      });

      for (const [modeName, part] of [
        ['styled', styledPart],
        ['values_only', valuesPart],
      ]) {
        assertZeroNonEnumerableOwnProperties(part, `${sub.subcase_id}:${modeName}`);
        const jsonPart = JSON.parse(JSON.stringify(part));
        assert.deepEqual(jsonPart, part, `${sub.subcase_id}:${modeName} partition JSON parity`);

        for (const query of [
          { requested_month: '2026-09' },
          { period_from: '2026-09-01', period_to: '2026-09-30' },
          { period_from: '2026-09-09', period_to: '2026-10-08' },
        ]) {
          const directRes = inspectPeriodCandidates(part, query);
          const jsonRes = inspectPeriodCandidates(jsonPart, query);
          assert.deepEqual(
            jsonRes,
            directRes,
            `Mismatch after JSON roundtrip on ${sub.subcase_id} (${modeName}) for ${JSON.stringify(query)}`
          );
          assert.equal(jsonRes.selected_block, null);
          assert.equal(jsonRes.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
          assert.equal(
            jsonRes.candidates.invalid_date_headings.length,
            1,
            `Expected 1 invalid_date_headings candidate on ${sub.subcase_id} (${modeName}) for ${JSON.stringify(query)}`
          );
        }
      }
    }

    // Full RC-01 (both complete-style and A:J values-only) zero non-enumerable props & direct vs JSON parity
    const cols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    const part357Styled = partitionTrackerSheet(rc01.sheet_input);
    const part357Values = partitionTrackerSheet({
      source_sheet: 'П',
      format: 'plan',
      format_metadata_available: false,
      rows: rc01.sheet_input.rows.map((r) => cols.map((c) => r.cells[c] ?? null)),
    });

    assertZeroNonEnumerableOwnProperties(part357Styled, 'RC-01:styled');
    assertZeroNonEnumerableOwnProperties(part357Values, 'RC-01:values_only');

    const part357StyledJson = JSON.parse(JSON.stringify(part357Styled));
    const part357ValuesJson = JSON.parse(JSON.stringify(part357Values));
    assert.deepEqual(part357StyledJson, part357Styled);
    assert.deepEqual(part357ValuesJson, part357Values);

    for (const query of [
      { requested_month: '2026-02' },
      { requested_month: '2026-03' },
      { requested_month: '2026-04' },
      { requested_month: '2026-08' },
      { requested_month: '2026-10' },
      { requested_month: '2026-11' },
      { period_from: '2026-09-09', period_to: '2026-10-08' },
      { ordinal_month: 9 },
    ]) {
      assert.deepEqual(
        inspectPeriodCandidates(part357StyledJson, query),
        inspectPeriodCandidates(part357Styled, query)
      );
      assert.deepEqual(
        inspectPeriodCandidates(part357ValuesJson, query),
        inspectPeriodCandidates(part357Values, query)
      );
    }
  });
});
