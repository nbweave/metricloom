import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import trackerDefault, {
  TRACKER_RECOGNITION_VERSION,
  TRACKER_REAL_SCHEMA_CANDIDATE_VERSION,
  OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE,
  validateExplicitCalendarDate,
  classifyTrackerSheetFormat,
  resolveTrackerColumnSchema,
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
const REAL_TRACKER_FIXTURES_PATH = path.join(
  REPO_ROOT,
  'fixtures/tracker-recognition/real-tracker-reporting-cases.json'
);
const RECOGNITION_FIXTURES_PATH = path.join(
  REPO_ROOT,
  'fixtures/tracker-recognition/recognition-cases.json'
);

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
      `Unexpected non-enumerable own object property at ${currentPath}: ${ownNames
        .filter((k) => !enumKeys.includes(k))
        .join(', ')}`
    );
    for (const key of enumKeys) {
      assertZeroNonEnumerableOwnProperties(node[key], `${currentPath}.${key}`, seen);
    }
  }
}

const { data: realTrackerPack } = readJson(REAL_TRACKER_FIXTURES_PATH);
const { data: recognitionPack } = readJson(RECOGNITION_FIXTURES_PATH);

function getRealTrackerCase(caseId) {
  const found = realTrackerPack.cases.find((c) => c.case_id === caseId);
  assert.ok(found, `Missing real-tracker fixture case: ${caseId}`);
  return found;
}

function getRecognitionCase(caseId) {
  const found = recognitionPack.cases.find((c) => c.case_id === caseId);
  assert.ok(found, `Missing recognition fixture case: ${caseId}`);
  return found;
}

describe('1. Runtime neutrality & ESM / CommonJS / bare-VM export parity', () => {
  test('exports identical recognizer version constants and resolveTrackerColumnSchema across ESM named, ESM default, and CommonJS require', () => {
    assert.equal(TRACKER_RECOGNITION_VERSION, '1.0.0');
    assert.equal(TRACKER_REAL_SCHEMA_CANDIDATE_VERSION, '1.1.0');
    assert.equal(typeof OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE, 'string');

    assert.equal(trackerDefault.TRACKER_RECOGNITION_VERSION, TRACKER_RECOGNITION_VERSION);
    assert.equal(
      trackerDefault.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION,
      TRACKER_REAL_SCHEMA_CANDIDATE_VERSION
    );
    assert.equal(cjsModule.TRACKER_RECOGNITION_VERSION, TRACKER_RECOGNITION_VERSION);
    assert.equal(
      cjsModule.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION,
      TRACKER_REAL_SCHEMA_CANDIDATE_VERSION
    );

    const expectedFns = [
      ['validateExplicitCalendarDate', validateExplicitCalendarDate],
      ['classifyTrackerSheetFormat', classifyTrackerSheetFormat],
      ['resolveTrackerColumnSchema', resolveTrackerColumnSchema],
      ['recognizeTrackerHeading', recognizeTrackerHeading],
      ['partitionTrackerSheet', partitionTrackerSheet],
      ['inspectPeriodCandidates', inspectPeriodCandidates],
    ];

    for (const [name, fn] of expectedFns) {
      assert.equal(typeof fn, 'function', `Expected function export ${name}`);
      assert.equal(trackerDefault[name], fn, `ESM default.${name} must match named export`);
      assert.equal(cjsModule[name], fn, `CommonJS ${name} must match ESM named export`);
    }
  });

  test('executes full RT-01 schema resolution, partitioning, and candidate inspection identically inside an isolated bare vm.createContext({})', () => {
    const rawSource = fs.readFileSync(CANDIDATE_MODULE_PATH, 'utf8');
    const codeOnly = stripJsComments(rawSource);

    assert.equal(/\bimport\s+/.test(codeOnly), false, 'Must not contain ESM import statements');
    assert.equal(/\brequire\s*\(/.test(codeOnly), false, 'Must not call require(...)');
    assert.equal(/\bprocess\b/.test(codeOnly), false, 'Must not reference Node process');
    assert.equal(/\bBuffer\b/.test(codeOnly), false, 'Must not reference Node Buffer');
    assert.equal(/\bObject\.defineProperty\s*\(/.test(codeOnly), false);
    assert.equal(/\beval\s*\(/.test(codeOnly), false);
    assert.equal(/\bnew\s+Function\s*\(/.test(codeOnly), false);

    const rt01 = getRealTrackerCase('RT-01');
    const hostSchema = resolveTrackerColumnSchema(rt01.sheet_input);
    const hostPart = partitionTrackerSheet(rt01.sheet_input);
    const hostCandOct = inspectPeriodCandidates(hostPart, { requested_month: '2026-10' });
    const hostCandOrd3 = inspectPeriodCandidates(hostPart, { ordinal_month: 3 });

    // Bare VM context without module or exports globals
    const bareVm = vm.createContext({});
    vm.runInContext(rawSource, bareVm, { filename: 'tracker-recognition.js' });

    assert.equal(bareVm.TRACKER_RECOGNITION_VERSION, '1.0.0');
    assert.equal(bareVm.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION, '1.1.0');
    assert.equal(typeof bareVm.resolveTrackerColumnSchema, 'function');
    assert.equal(typeof bareVm.partitionTrackerSheet, 'function');
    assert.equal(typeof bareVm.inspectPeriodCandidates, 'function');

    const vmInput = vm.runInContext(
      `(${JSON.stringify(rt01.sheet_input)})`,
      bareVm
    );
    const vmSchema = bareVm.resolveTrackerColumnSchema(vmInput);
    const vmPart = bareVm.partitionTrackerSheet(vmInput);
    const vmCandOct = bareVm.inspectPeriodCandidates(
      vmPart,
      vm.runInContext('({ requested_month: "2026-10" })', bareVm)
    );
    const vmCandOrd3 = bareVm.inspectPeriodCandidates(
      vmPart,
      vm.runInContext('({ ordinal_month: 3 })', bareVm)
    );

    assert.deepEqual(JSON.parse(JSON.stringify(vmSchema)), hostSchema);
    assert.deepEqual(JSON.parse(JSON.stringify(vmPart)), hostPart);
    assert.deepEqual(JSON.parse(JSON.stringify(vmCandOct)), hostCandOct);
    assert.deepEqual(JSON.parse(JSON.stringify(vmCandOrd3)), hostCandOrd3);
  });
});

describe('2. Conservative schema discrimination & adapter validation (resolveTrackerColumnSchema + partitionTrackerSheet)', () => {
  test('resolves working_month_leading header (RT-01), task_leading header (RC-01), headerless default, explicit headerless working_month_leading, and custom object mapping', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const rc01 = getRecognitionCase('RC-01');

    // 1. Unambiguous working_month_leading Row-1 header (RT-01)
    const wmAuto = resolveTrackerColumnSchema(rt01.sheet_input);
    assert.equal(wmAuto.status, 'ok');
    assert.equal(wmAuto.error_code, null);
    assert.equal(wmAuto.schema_id, 'working_month_leading');
    assert.equal(wmAuto.detection_mode, 'header_detected');
    assert.equal(wmAuto.header_row_number, 1);
    assert.equal(wmAuto.working_month_col, 'A');
    assert.equal(wmAuto.task_col, 'B');
    assert.equal(wmAuto.start_date_col, 'C');
    assert.equal(wmAuto.end_date_col, 'D');
    assert.equal(wmAuto.task_status_col, 'E');
    assert.equal(wmAuto.deliverable_ref_col, 'F');
    assert.equal(wmAuto.file_status_col, 'G');
    assert.deepEqual(wmAuto.diagnostics, []);

    // Explicit working_month_leading confirmed by RT-01 Row-1 header
    const wmExplicitWithHeader = resolveTrackerColumnSchema(rt01.sheet_input, {
      column_schema: 'working_month_leading',
    });
    assert.equal(wmExplicitWithHeader.status, 'ok');
    assert.equal(wmExplicitWithHeader.schema_id, 'working_month_leading');
    assert.equal(wmExplicitWithHeader.detection_mode, 'explicit_and_header_confirmed');
    assert.equal(wmExplicitWithHeader.header_row_number, 1);

    // 2. Unambiguous task_leading Row-1 header (RC-01)
    const tlAuto = resolveTrackerColumnSchema(rc01.sheet_input);
    assert.equal(tlAuto.status, 'ok');
    assert.equal(tlAuto.error_code, null);
    assert.equal(tlAuto.schema_id, 'task_leading');
    assert.equal(tlAuto.detection_mode, 'header_detected');
    assert.equal(tlAuto.header_row_number, 1);
    assert.equal(tlAuto.working_month_col, null);
    assert.equal(tlAuto.task_col, 'A');
    assert.equal(tlAuto.start_date_col, 'B');
    assert.equal(tlAuto.end_date_col, 'C');
    assert.equal(tlAuto.task_status_col, 'D');
    assert.equal(tlAuto.deliverable_ref_col, 'E');
    assert.equal(tlAuto.file_status_col, 'G');

    // 3. Headerless default -> task_leading (preserves default)
    const headerlessPlanRows = [
      ['План работ на 8 месяц (сентябрь 2026)', null, null, null],
      ['Task-SYN-001', '2026-09-03', '2026-09-10', 'Выполнено'],
    ];
    const headerlessDefault = resolveTrackerColumnSchema({
      source_sheet: 'П',
      rows: headerlessPlanRows,
    });
    assert.equal(headerlessDefault.status, 'ok');
    assert.equal(headerlessDefault.schema_id, 'task_leading');
    assert.equal(headerlessDefault.detection_mode, 'default_task_leading');
    assert.equal(headerlessDefault.header_row_number, null);
    assert.equal(headerlessDefault.task_col, 'A');
    assert.equal(headerlessDefault.start_date_col, 'B');
    assert.equal(headerlessDefault.end_date_col, 'C');

    // Empty rows default -> task_leading
    const emptySchema = resolveTrackerColumnSchema({ source_sheet: 'Трекер', rows: [] });
    assert.equal(emptySchema.status, 'ok');
    assert.equal(emptySchema.schema_id, 'task_leading');
    assert.equal(emptySchema.detection_mode, 'default_task_leading');
    assert.equal(emptySchema.header_row_number, null);

    // 4. Headerless with explicit column_schema: 'working_month_leading'
    const headerlessRt01Rows = rt01.sheet_input.rows.slice(1);
    const headerlessWmSchema = resolveTrackerColumnSchema(headerlessRt01Rows, {
      source_sheet: 'Трекер',
      format: 'tracker',
      column_schema: 'working_month_leading',
    });
    assert.equal(headerlessWmSchema.status, 'ok');
    assert.equal(headerlessWmSchema.schema_id, 'working_month_leading');
    assert.equal(headerlessWmSchema.detection_mode, 'explicit_option');
    assert.equal(headerlessWmSchema.header_row_number, null);

    const headerlessWmPart = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      column_schema: 'working_month_leading',
      rows: headerlessRt01Rows,
    });
    assert.equal(headerlessWmPart.status, 'ok');
    assert.equal(headerlessWmPart.row_accounting.total_input_rows, 49);
    assert.equal(headerlessWmPart.row_accounting.header_row_count, 0);
    assert.equal(headerlessWmPart.row_accounting.banner_row_count, 4);
    assert.equal(headerlessWmPart.row_accounting.in_block_content_row_count, 45);
    assert.equal(headerlessWmPart.row_accounting.silent_row_loss_count, 0);
    assert.equal(headerlessWmPart.row_anomalies.length, 0);

    // 5. Custom object mapping
    const customMapping = {
      working_month_col: 'A',
      task_col: 'B',
      start_date_col: 'C',
      end_date_col: 'D',
      task_status_col: 'E',
      deliverable_ref_col: 'F',
      file_status_col: 'G',
    };
    const customRes = resolveTrackerColumnSchema(rt01.sheet_input, {
      column_schema: customMapping,
    });
    assert.equal(customRes.status, 'ok');
    assert.equal(customRes.schema_id, 'custom');
    assert.equal(customRes.detection_mode, 'explicit_and_header_confirmed');
    assert.equal(customRes.header_row_number, 1);
    assert.equal(customRes.working_month_col, 'A');
    assert.equal(customRes.task_col, 'B');
    assert.equal(customRes.start_date_col, 'C');
    assert.equal(customRes.end_date_col, 'D');
    assert.equal(customRes.task_status_col, 'E');
    assert.equal(customRes.deliverable_ref_col, 'F');
    assert.equal(customRes.file_status_col, 'G');

    const customPart = partitionTrackerSheet(rt01.sheet_input, {
      column_schema: customMapping,
    });
    assert.equal(customPart.status, 'ok');
    assert.equal(customPart.column_schema.schema_id, 'custom');
    assert.equal(customPart.row_accounting.in_block_content_row_count, 45);
    assert.equal(
      customPart.blocks.reduce((sum, b) => sum + b.complete_date_pair_count, 0),
      23
    );
    assert.equal(customPart.row_anomalies.length, 0);

    // Shifted custom object mapping on headerless object-row input (A=ordinal, C=task, D=start, E=end, F=task_status, H=file_status)
    const shiftedCustomPart = partitionTrackerSheet(
      {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [
          { row_number: 1, cells: { A: 'Сентябрь - Октябрь' } },
          {
            row_number: 2,
            cells: {
              A: '1 месяц',
              B: 'Note-SYN-01',
              C: 'CustomShifted-Task-SYN-01',
              D: '15.09.2026',
              E: '24.09.2026',
              F: 'Выполнено',
              H: 'Согласован',
            },
          },
        ],
      },
      {
        column_schema: {
          working_month_col: 'A',
          task_col: 'C',
          start_date_col: 'D',
          end_date_col: 'E',
          task_status_col: 'F',
          file_status_col: 'H',
        },
      }
    );
    assert.equal(shiftedCustomPart.status, 'ok');
    assert.equal(shiftedCustomPart.column_schema.schema_id, 'custom');
    assert.equal(shiftedCustomPart.column_schema.detection_mode, 'explicit_option');
    assert.equal(shiftedCustomPart.row_anomalies.length, 0);
    assert.equal(shiftedCustomPart.blocks[0].task_bearing_row_count, 1);
    assert.equal(shiftedCustomPart.blocks[0].complete_date_pair_count, 1);
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].task_column, 'C');
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].working_month_ordinal, 1);
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].parsed_start_date, '2026-09-15');
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].parsed_end_date, '2026-09-24');
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].task_status, 'Выполнено');
    assert.equal(shiftedCustomPart.blocks[0].content_rows[0].file_status, 'Согласован');
  });

  test('fails closed with INVALID_COLUMN_SCHEMA on unknown strings, non-letter columns, missing required columns, and duplicate/colliding role letters', () => {
    const sampleRows = [
      ['Сентябрь - Октябрь', '', '', ''],
      ['1 месяц', 'Task-SYN-01', '15.09.2026', '24.09.2026'],
    ];

    const invalidSchemaCases = [
      { label: 'unknown_string', opt: 'unknown_schema_v2', expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      { label: 'empty_string', opt: '', expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      { label: 'plan_format_name', opt: 'plan', expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      { label: 'numeric_primitive', opt: 42, expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      { label: 'array_value', opt: ['A', 'B', 'C'], expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      { label: 'date_instance', opt: new Date(0), expectedDiag: 'INVALID_COLUMN_SCHEMA' },
      {
        label: 'missing_task_col',
        opt: { start_date_col: 'C', end_date_col: 'D' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'missing_start_date_col',
        opt: { task_col: 'B', end_date_col: 'D' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'missing_end_date_col',
        opt: { task_col: 'B', start_date_col: 'C' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'lowercase_column_letter',
        opt: { task_col: 'b', start_date_col: 'C', end_date_col: 'D' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'digit_column_spec',
        opt: { task_col: '2', start_date_col: 'C', end_date_col: 'D' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'cell_coord_instead_of_letter',
        opt: { working_month_col: 'A1', task_col: 'B', start_date_col: 'C', end_date_col: 'D' },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'duplicate_task_and_start_col',
        opt: { working_month_col: 'A', task_col: 'B', start_date_col: 'B', end_date_col: 'D' },
        expectedDiag: 'DUPLICATE_SCHEMA_COLUMN_LETTERS',
      },
      {
        label: 'colliding_task_status_and_file_status_col',
        opt: {
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
          task_status_col: 'G',
          file_status_col: 'G',
        },
        expectedDiag: 'DUPLICATE_SCHEMA_COLUMN_LETTERS',
      },
    ];

    for (const { label, opt, expectedDiag } of invalidSchemaCases) {
      const schemaRes = resolveTrackerColumnSchema(
        { source_sheet: 'Трекер', rows: sampleRows },
        { column_schema: opt }
      );
      assert.equal(schemaRes.status, 'error', `${label}: expected error status`);
      assert.equal(schemaRes.error_code, 'INVALID_COLUMN_SCHEMA', `${label}: expected INVALID_COLUMN_SCHEMA`);
      assert.equal(schemaRes.column_schema, null, `${label}: column_schema must be null`);
      assert.ok(
        schemaRes.diagnostics.some((d) => d.code === expectedDiag),
        `${label}: expected diagnostic ${expectedDiag}`
      );

      const partRes = partitionTrackerSheet(
        { source_sheet: 'Трекер', rows: sampleRows },
        { column_schema: opt }
      );
      assert.equal(partRes.status, 'error', `${label}: partition must fail closed`);
      assert.equal(partRes.error_code, 'INVALID_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.equal(partRes.column_schema, null);
      assert.deepEqual(partRes.blocks, []);
      assert.ok(partRes.diagnostics.some((d) => d.code === expectedDiag));
    }

    // Invalid non-sheet inputs
    for (const badSheet of [null, undefined, 'Трекер', { source_sheet: 'Трекер' }]) {
      const badRes = resolveTrackerColumnSchema(badSheet);
      assert.equal(badRes.status, 'error');
      assert.equal(badRes.error_code, 'INVALID_SHEET_INPUT');
    }
  });

  test('fails closed with AMBIGUOUS_COLUMN_SCHEMA on all RT-02 conflicting/partial headers and when explicit column_schema contradicts Row-1 header', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const rt02 = getRealTrackerCase('RT-02');
    const rc01 = getRecognitionCase('RC-01');

    assert.equal(rt02.conflicting_and_partial_headers.length, 6);
    for (const sub of rt02.conflicting_and_partial_headers) {
      const sheetInput = {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [
          sub.header_row,
          ['Сентябрь - Октябрь', '', '', '', ''],
          ['1 месяц', 'Task-SYN-01', '15.09.2026', '24.09.2026', 'Выполнено'],
        ],
      };

      const res = resolveTrackerColumnSchema(sheetInput);
      assert.equal(res.status, sub.expected_status, `${sub.subcase_id}: status`);
      assert.equal(res.error_code, sub.expected_error_code, `${sub.subcase_id}: error_code`);
      assert.equal(res.column_schema, null);
      assert.ok(
        res.diagnostics.some((d) => d.code === sub.expected_diagnostic_code && d.row_number === 1),
        `${sub.subcase_id}: expected diagnostic ${sub.expected_diagnostic_code}`
      );

      const part = partitionTrackerSheet(sheetInput);
      assert.equal(part.status, 'error', `${sub.subcase_id}: partition status`);
      assert.equal(part.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${sub.subcase_id}: partition error_code`);
      assert.equal(part.column_schema, null);
      assert.deepEqual(part.blocks, []);
      assert.ok(
        part.diagnostics.some((d) => d.code === sub.expected_diagnostic_code && d.row_number === 1)
      );
    }

    // Explicit schema contradicting valid Row-1 headers
    const contradictionCases = [
      {
        label: 'explicit_task_leading_vs_working_month_row1',
        sheet: rt01.sheet_input,
        column_schema: 'task_leading',
      },
      {
        label: 'explicit_working_month_leading_vs_task_row1',
        sheet: rc01.sheet_input,
        column_schema: 'working_month_leading',
      },
      {
        label: 'explicit_shifted_custom_vs_working_month_row1',
        sheet: rt01.sheet_input,
        column_schema: {
          working_month_col: 'A',
          task_col: 'C',
          start_date_col: 'D',
          end_date_col: 'E',
        },
      },
    ];

    for (const { label, sheet, column_schema } of contradictionCases) {
      const schemaRes = resolveTrackerColumnSchema(sheet, { column_schema });
      assert.equal(schemaRes.status, 'error', `${label}: status`);
      assert.equal(schemaRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: error_code`);
      assert.ok(
        schemaRes.diagnostics.some(
          (d) => d.code === 'EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW' && d.row_number === 1
        ),
        `${label}: expected EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW`
      );

      const partRes = partitionTrackerSheet(sheet, { column_schema });
      assert.equal(partRes.status, 'error', `${label}: partition status`);
      assert.equal(partRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.ok(
        partRes.diagnostics.some(
          (d) => d.code === 'EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW' && d.row_number === 1
        )
      );
    }
  });

  test('fails closed on R2 Finding 1 regressions: shifted/unknown non-core headers, partial/date-less task_leading headers, duplicate non-core roles, and explicit schema vs non-core/unknown header contradictions', () => {
    const sampleDocUrl = 'https://docs.google.com/document/d/SYNTHETIC_DOC_R2_01/edit';

    // 1. Shifted/wrong non-core or unknown headers in working_month_leading -> PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER
    const wmConflictingHeaders = [
      {
        label: 'wm_deliverable_shifted_into_E',
        header: ['Месяц работы', 'Задача', 'Дата начала', 'Дата окончания', 'Ссылка на документ'],
      },
      {
        label: 'wm_deliverable_executor_file_status_shifted_into_E_F_G',
        header: [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Ссылка на документ',
          'Исполнитель',
          'Статус файла',
        ],
      },
      {
        label: 'wm_unknown_label_in_E',
        header: ['Месяц работы', 'Задача', 'Дата начала', 'Дата окончания', 'Ответственный'],
      },
      {
        label: 'wm_file_status_shifted_into_F',
        header: [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Статус файла',
        ],
      },
      {
        label: 'wm_unknown_label_in_G',
        header: [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Ответственный',
        ],
      },
    ];

    for (const { label, header } of wmConflictingHeaders) {
      const sheetInput = {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [
          header,
          ['Сентябрь - Октябрь', '', '', '', ''],
          ['1 месяц', 'Task-SYN-01', '15.09.2026', '24.09.2026', sampleDocUrl],
        ],
      };

      const schemaRes = resolveTrackerColumnSchema(sheetInput);
      assert.equal(schemaRes.status, 'error', `${label}: schema status`);
      assert.equal(schemaRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: schema error_code`);
      assert.equal(schemaRes.column_schema, null, `${label}: column_schema must be null`);
      assert.ok(
        schemaRes.diagnostics.some(
          (d) => d.code === 'PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER' && d.row_number === 1
        ),
        `${label}: expected PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER`
      );

      const partRes = partitionTrackerSheet(sheetInput);
      assert.equal(partRes.status, 'error', `${label}: partition status`);
      assert.equal(partRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.equal(partRes.column_schema, null);
      assert.deepEqual(partRes.blocks, []);
      assert.deepEqual(partRes.row_anomalies, []);
      assert.ok(
        partRes.diagnostics.some(
          (d) => d.code === 'PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER' && d.row_number === 1
        )
      );
    }

    // 2. Partial/date-less/shifted task_leading headers -> PARTIAL_OR_CONFLICTING_TASK_HEADER
    const tlConflictingHeaders = [
      {
        label: 'tl_missing_dates_deliverable_executor_status',
        header: ['Задача', 'Ссылка на документ', 'Исполнитель', 'Статус по задаче'],
      },
      {
        label: 'tl_missing_end_date_col_C',
        header: ['Задача', 'Дата начала', '', 'Статус по задаче'],
      },
      {
        label: 'tl_deliverable_shifted_into_D',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Ссылка на документ'],
      },
      {
        label: 'tl_file_status_shifted_into_E',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче', 'Статус файла'],
      },
      {
        label: 'tl_unknown_label_in_D',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Ответственный'],
      },
      {
        label: 'tl_unknown_label_in_G',
        header: [
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Исполнитель',
          'Ответственный',
        ],
      },
    ];

    for (const { label, header } of tlConflictingHeaders) {
      const sheetInput = {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [
          header,
          ['План работ на 8 месяц (сентябрь 2026)', '', '', ''],
          ['Task-SYN-01', sampleDocUrl, 'Executor-SYN-01', 'Выполнено'],
        ],
      };

      const schemaRes = resolveTrackerColumnSchema(sheetInput);
      assert.equal(schemaRes.status, 'error', `${label}: schema status`);
      assert.equal(schemaRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: schema error_code`);
      assert.equal(schemaRes.column_schema, null, `${label}: column_schema must be null`);
      assert.ok(
        schemaRes.diagnostics.some(
          (d) => d.code === 'PARTIAL_OR_CONFLICTING_TASK_HEADER' && d.row_number === 1
        ),
        `${label}: expected PARTIAL_OR_CONFLICTING_TASK_HEADER`
      );

      const partRes = partitionTrackerSheet(sheetInput);
      assert.equal(partRes.status, 'error', `${label}: partition status`);
      assert.equal(partRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.equal(partRes.column_schema, null);
      assert.deepEqual(partRes.blocks, []);
      assert.deepEqual(
        partRes.row_anomalies,
        [],
        `${label}: must fail closed before emitting false NON_DATE_CELL_VALUE anomalies`
      );
      assert.ok(
        partRes.diagnostics.some(
          (d) => d.code === 'PARTIAL_OR_CONFLICTING_TASK_HEADER' && d.row_number === 1
        )
      );
    }

    // 3. Duplicate non-core role headers (DELIVERABLE_REF and EXECUTOR) -> DUPLICATE_HEADER_COLUMN_ROLES
    const duplicateNonCoreHeaders = [
      {
        label: 'wm_duplicate_deliverable_ref_F_and_G',
        header: [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Ссылка',
        ],
      },
      {
        label: 'tl_duplicate_deliverable_ref_E_and_F',
        header: [
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Ссылка',
        ],
      },
      {
        label: 'tl_duplicate_executor_F_and_H',
        header: [
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Исполнитель',
          'Статус файла',
          'Исполнитель',
        ],
      },
      {
        label: 'wm_duplicate_executor_H_and_I',
        header: [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Статус файла',
          'Исполнитель',
          'Исполнитель',
        ],
      },
    ];

    for (const { label, header } of duplicateNonCoreHeaders) {
      const sheetInput = {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [header, ['Сентябрь - Октябрь', '', '', '']],
      };

      const schemaRes = resolveTrackerColumnSchema(sheetInput);
      assert.equal(schemaRes.status, 'error', `${label}: schema status`);
      assert.equal(schemaRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: schema error_code`);
      assert.equal(schemaRes.column_schema, null);
      assert.ok(
        schemaRes.diagnostics.some(
          (d) => d.code === 'DUPLICATE_HEADER_COLUMN_ROLES' && d.row_number === 1
        ),
        `${label}: expected DUPLICATE_HEADER_COLUMN_ROLES`
      );

      const partRes = partitionTrackerSheet(sheetInput);
      assert.equal(partRes.status, 'error', `${label}: partition status`);
      assert.equal(partRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.equal(partRes.column_schema, null);
      assert.deepEqual(partRes.blocks, []);
      assert.ok(
        partRes.diagnostics.some(
          (d) => d.code === 'DUPLICATE_HEADER_COLUMN_ROLES' && d.row_number === 1
        )
      );
    }

    // 4. Explicit column_schema contradicting non-core, date-less, or unknown mapped headers -> EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW
    const explicitContradictions = [
      {
        label: 'custom_dateless_noncore_on_B_and_C',
        header: ['Задача', 'Ссылка на документ', 'Исполнитель', 'Статус по задаче'],
        column_schema: {
          task_col: 'A',
          start_date_col: 'B',
          end_date_col: 'C',
          task_status_col: 'D',
        },
      },
      {
        label: 'explicit_working_month_leading_vs_deliverable_in_E',
        header: ['Месяц работы', 'Задача', 'Дата начала', 'Дата окончания', 'Ссылка на документ'],
        column_schema: 'working_month_leading',
      },
      {
        label: 'explicit_task_leading_vs_deliverable_in_D',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Ссылка на документ'],
        column_schema: 'task_leading',
      },
      {
        label: 'custom_missing_required_end_date_in_C',
        header: ['Задача', 'Дата начала', '', 'Статус по задаче'],
        column_schema: {
          task_col: 'A',
          start_date_col: 'B',
          end_date_col: 'C',
          task_status_col: 'D',
        },
      },
      {
        label: 'custom_unknown_non_empty_label_on_mapped_task_status_col_D',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Ответственный'],
        column_schema: {
          task_col: 'A',
          start_date_col: 'B',
          end_date_col: 'C',
          task_status_col: 'D',
        },
      },
      {
        label: 'custom_null_deliverable_ref_contradicted_by_header_deliverable_in_E',
        header: ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче', 'Ссылка на документ'],
        column_schema: {
          task_col: 'A',
          start_date_col: 'B',
          end_date_col: 'C',
          task_status_col: 'D',
        },
      },
    ];

    for (const { label, header, column_schema } of explicitContradictions) {
      const sheetInput = {
        source_sheet: 'Трекер',
        format: 'tracker',
        format_metadata_available: false,
        rows: [header, ['Сентябрь - Октябрь', '', '', '']],
      };

      const schemaRes = resolveTrackerColumnSchema(sheetInput, { column_schema });
      assert.equal(schemaRes.status, 'error', `${label}: schema status`);
      assert.equal(schemaRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: schema error_code`);
      assert.equal(schemaRes.column_schema, null);
      assert.ok(
        schemaRes.diagnostics.some(
          (d) => d.code === 'EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW' && d.row_number === 1
        ),
        `${label}: expected EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW`
      );

      const partRes = partitionTrackerSheet(sheetInput, { column_schema });
      assert.equal(partRes.status, 'error', `${label}: partition status`);
      assert.equal(partRes.error_code, 'AMBIGUOUS_COLUMN_SCHEMA', `${label}: partition error_code`);
      assert.equal(partRes.column_schema, null);
      assert.deepEqual(partRes.blocks, []);
      assert.ok(
        partRes.diagnostics.some(
          (d) => d.code === 'EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW' && d.row_number === 1
        )
      );
    }

    // Positive shorter-header control: A..C core header with empty optional columns still confirms cleanly
    const shortValidHeaderSheet = {
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      rows: [
        ['Задача', 'Дата начала', 'Дата окончания'],
        ['План работ на 8 месяц (сентябрь 2026)', '', ''],
        ['Task-SYN-01', '2026-09-03', '2026-09-10'],
      ],
    };
    const shortConfirmed = resolveTrackerColumnSchema(shortValidHeaderSheet, {
      column_schema: {
        task_col: 'A',
        start_date_col: 'B',
        end_date_col: 'C',
        task_status_col: 'D',
      },
    });
    assert.equal(shortConfirmed.status, 'ok');
    assert.equal(shortConfirmed.schema_id, 'custom');
    assert.equal(shortConfirmed.detection_mode, 'explicit_and_header_confirmed');
    assert.equal(shortConfirmed.header_row_number, 1);
  });

  test('demonstrates by direct execution why working_month_leading is required: forced task_leading on headerless shifted rows misassigns B tasks and C start dates', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const headerlessShiftedRows = rt01.sheet_input.rows.slice(1); // 49 rows beneath header

    // 1. Forced task_leading on headerless working-month-leading rows:
    // B (45 task strings) is inspected as start_date_col -> 45 NON_DATE_CELL_VALUE anomalies;
    // C (23 start dates) is misassigned to parsed_end_date while real D end dates are ignored.
    const misassignedPart = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      column_schema: 'task_leading',
      rows: headerlessShiftedRows,
    });
    assert.equal(misassignedPart.status, 'ok');
    assert.equal(misassignedPart.column_schema.schema_id, 'task_leading');
    assert.equal(misassignedPart.row_anomalies.length, 45);
    assert.ok(
      misassignedPart.row_anomalies.every(
        (a) => a.column === 'B' && a.code === 'NON_DATE_CELL_VALUE' && a.value_type === 'string'
      )
    );
    const misassignedContentRows = misassignedPart.blocks.flatMap((b) => b.content_rows);
    assert.equal(misassignedContentRows.length, 45);
    assert.equal(
      misassignedContentRows.filter((r) => r.parsed_start_date !== null).length,
      0,
      'Under task_leading, B holds task strings so parsed_start_date is always null'
    );
    assert.equal(
      misassignedContentRows.filter((r) => r.parsed_end_date !== null).length,
      23,
      'Under task_leading, C start dates are mislabeled as parsed_end_date'
    );
    assert.equal(
      misassignedPart.blocks.reduce((sum, b) => sum + b.complete_date_pair_count, 0),
      0
    );

    // 2. Explicit working_month_leading on the same 49 headerless rows AND auto on full 50-row RT-01:
    // 0 anomalies and all 23 complete C/D date pairs resolved accurately.
    const alignedHeaderlessPart = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      column_schema: 'working_month_leading',
      rows: headerlessShiftedRows,
    });
    const alignedAutoPart = partitionTrackerSheet(rt01.sheet_input);

    for (const [modeLabel, part] of [
      ['headerless_working_month_leading', alignedHeaderlessPart],
      ['auto_with_row1_header', alignedAutoPart],
    ]) {
      assert.equal(part.status, 'ok', modeLabel);
      assert.equal(part.column_schema.schema_id, 'working_month_leading', modeLabel);
      assert.equal(part.row_anomalies.length, 0, `${modeLabel}: expected 0 row_anomalies`);
      assert.equal(
        part.blocks.reduce((sum, b) => sum + b.task_bearing_row_count, 0),
        45,
        `${modeLabel}: expected 45 task-bearing rows`
      );
      assert.equal(
        part.blocks.reduce((sum, b) => sum + b.complete_date_pair_count, 0),
        23,
        `${modeLabel}: expected 23 complete C/D date pairs`
      );
    }
  });

  test('enforces CR-01 dual-schema invariants: conflicting explicit declarations fail closed, auto/null/undefined never erase an explicit schema, equivalent mappings succeed symmetrically, and invalid declarations never bypass validation', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const rc01 = getRecognitionCase('RC-01');

    // Exact root-code-review.md (L16-L27) synthetic sheet reproduction, deeply frozen
    const sheet = Object.freeze({
      source_sheet: 'Трекер',
      column_schema: 'working_month_leading',
      rows: Object.freeze([
        Object.freeze(['Сентябрь - Октябрь']),
        Object.freeze([
          '1 месяц',
          'Task-SYN-01',
          '15.09.2026',
          '24.09.2026',
          'DONE',
          'SYNTHETIC_DOC',
          'APPROVED',
        ]),
      ]),
    });

    const equivalentWmDescriptor = Object.freeze({
      working_month_col: 'A',
      task_col: 'B',
      start_date_col: 'C',
      end_date_col: 'D',
      task_status_col: 'E',
      deliverable_ref_col: 'F',
      file_status_col: 'G',
    });

    const equivalentTlDescriptorOmittedWm = Object.freeze({
      task_col: 'A',
      start_date_col: 'B',
      end_date_col: 'C',
      task_status_col: 'D',
      deliverable_ref_col: 'E',
      file_status_col: 'G',
    });

    const equivalentTlDescriptorNullWm = Object.freeze({
      working_month_col: null,
      task_col: 'A',
      start_date_col: 'B',
      end_date_col: 'C',
      task_status_col: 'D',
      deliverable_ref_col: 'E',
      file_status_col: 'G',
    });

    // 1a. Conflicting explicit declarations fail closed with AMBIGUOUS_COLUMN_SCHEMA + CONFLICTING_EXPLICIT_COLUMN_SCHEMAS
    const conflictingPairs = [
      {
        label: 'review_repro_wm_sheet_vs_tl_options',
        sheetSchema: 'working_month_leading',
        optSchema: 'task_leading',
      },
      {
        label: 'reverse_tl_sheet_vs_wm_options',
        sheetSchema: 'task_leading',
        optSchema: 'working_month_leading',
      },
      {
        label: 'wm_builtin_vs_custom_omitting_optional_E_F_G',
        sheetSchema: 'working_month_leading',
        optSchema: {
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
        },
      },
      {
        label: 'custom_omitting_optional_E_F_G_vs_wm_builtin',
        sheetSchema: {
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
        },
        optSchema: 'working_month_leading',
      },
      {
        label: 'wm_builtin_vs_shifted_task_status_custom',
        sheetSchema: 'working_month_leading',
        optSchema: {
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
          task_status_col: 'F',
          deliverable_ref_col: 'E',
          file_status_col: 'G',
        },
      },
      {
        label: 'shifted_task_col_custom_vs_wm_builtin',
        sheetSchema: {
          working_month_col: 'A',
          task_col: 'C',
          start_date_col: 'D',
          end_date_col: 'E',
          task_status_col: 'F',
          deliverable_ref_col: 'G',
          file_status_col: 'H',
        },
        optSchema: 'working_month_leading',
      },
      {
        label: 'custom_vs_custom_differing_on_file_status_col',
        sheetSchema: {
          working_month_col: 'A',
          task_col: 'C',
          start_date_col: 'D',
          end_date_col: 'E',
          task_status_col: 'F',
          file_status_col: 'H',
        },
        optSchema: {
          working_month_col: 'A',
          task_col: 'C',
          start_date_col: 'D',
          end_date_col: 'E',
          task_status_col: 'F',
          file_status_col: 'I',
        },
      },
    ];

    // Direct check on exact frozen `sheet` object from root-code-review.md L25
    const directConflictSchema = resolveTrackerColumnSchema(sheet, {
      column_schema: 'task_leading',
    });
    const directConflictPart = partitionTrackerSheet(sheet, {
      column_schema: 'task_leading',
    });
    assert.equal(directConflictSchema.status, 'error');
    assert.equal(directConflictSchema.error_code, 'AMBIGUOUS_COLUMN_SCHEMA');
    assert.equal(directConflictSchema.column_schema, null);
    assert.deepEqual(directConflictSchema.diagnostics, [
      { code: 'CONFLICTING_EXPLICIT_COLUMN_SCHEMAS', row_number: null },
    ]);
    assert.equal(directConflictPart.status, 'error');
    assert.equal(directConflictPart.error_code, 'AMBIGUOUS_COLUMN_SCHEMA');
    assert.equal(directConflictPart.format_metadata_available, false);
    assert.equal(directConflictPart.column_schema, null);
    assert.deepEqual(directConflictPart.blocks, []);
    assert.deepEqual(directConflictPart.row_anomalies, []);
    assert.deepEqual(directConflictPart.diagnostics, [
      { code: 'CONFLICTING_EXPLICIT_COLUMN_SCHEMAS', row_number: null },
    ]);
    assert.equal(sheet.column_schema, 'working_month_leading');
    assert.equal(sheet.rows.length, 2);

    for (const { label, sheetSchema, optSchema } of conflictingPairs) {
      const candidateSheet = Object.freeze({
        source_sheet: 'Трекер',
        column_schema: sheetSchema,
        rows: sheet.rows,
      });
      const candidateOpts = Object.freeze({ column_schema: optSchema });

      const sRes = resolveTrackerColumnSchema(candidateSheet, candidateOpts);
      assertZeroNonEnumerableOwnProperties(sRes, `conflictSchema(${label})`);
      assert.equal(sRes.status, 'error', `${label}: resolveTrackerColumnSchema status`);
      assert.equal(
        sRes.error_code,
        'AMBIGUOUS_COLUMN_SCHEMA',
        `${label}: resolveTrackerColumnSchema error_code`
      );
      assert.equal(sRes.column_schema, null, `${label}: column_schema must be null`);
      assert.deepEqual(
        sRes.diagnostics,
        [{ code: 'CONFLICTING_EXPLICIT_COLUMN_SCHEMAS', row_number: null }],
        `${label}: expected CONFLICTING_EXPLICIT_COLUMN_SCHEMAS`
      );

      const pRes = partitionTrackerSheet(candidateSheet, candidateOpts);
      assertZeroNonEnumerableOwnProperties(pRes, `conflictPart(${label})`);
      assert.equal(pRes.status, 'error', `${label}: partitionTrackerSheet status`);
      assert.equal(
        pRes.error_code,
        'AMBIGUOUS_COLUMN_SCHEMA',
        `${label}: partitionTrackerSheet error_code`
      );
      assert.equal(pRes.column_schema, null, `${label}: partition column_schema must be null`);
      assert.deepEqual(pRes.blocks, [], `${label}: blocks must be empty on conflict`);
      assert.deepEqual(pRes.row_anomalies, [], `${label}: zero bogus date anomalies`);
      assert.deepEqual(
        pRes.diagnostics,
        [{ code: 'CONFLICTING_EXPLICIT_COLUMN_SCHEMAS', row_number: null }],
        `${label}: partition diagnostics`
      );
    }

    // Consistent format_metadata_available on early schema error (matching EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW)
    const styledConflictPart = partitionTrackerSheet(
      { ...rc01.sheet_input, column_schema: 'task_leading' },
      { column_schema: 'working_month_leading' }
    );
    assert.equal(styledConflictPart.status, 'error');
    assert.equal(styledConflictPart.error_code, 'AMBIGUOUS_COLUMN_SCHEMA');
    assert.equal(styledConflictPart.format_metadata_available, true);

    // 1b. Non-erasure by 'auto', null, undefined, or omitted options on explicit sheet.column_schema
    function assertPreservedWorkingMonthLeadingRowEvidence(sRes, pRes, modeDesc) {
      assert.equal(sRes.status, 'ok', `${modeDesc}: schema status`);
      assert.equal(sRes.schema_id, 'working_month_leading', `${modeDesc}: schema_id`);
      assert.equal(sRes.detection_mode, 'explicit_option', `${modeDesc}: detection_mode`);
      assert.equal(sRes.header_row_number, null, `${modeDesc}: header_row_number`);

      assert.equal(pRes.status, 'ok', `${modeDesc}: partition status`);
      assert.equal(pRes.column_schema.schema_id, 'working_month_leading', `${modeDesc}: part schema_id`);
      assert.equal(pRes.column_schema.detection_mode, 'explicit_option', `${modeDesc}: part detection_mode`);
      assert.deepEqual(pRes.row_anomalies, [], `${modeDesc}: zero row_anomalies`);
      assert.equal(pRes.row_accounting.total_input_rows, 2, `${modeDesc}: total_input_rows`);
      assert.equal(pRes.row_accounting.banner_row_count, 1, `${modeDesc}: banner_row_count`);
      assert.equal(pRes.row_accounting.in_block_content_row_count, 1, `${modeDesc}: content count`);
      assert.equal(pRes.row_accounting.silent_row_loss_count, 0, `${modeDesc}: silent_row_loss_count`);
      assert.equal(pRes.blocks.length, 1, `${modeDesc}: 1 block`);

      const cr = pRes.blocks[0].content_rows[0];
      assert.equal(cr.working_month_ordinal, 1, `${modeDesc}: working_month_ordinal`);
      assert.equal(cr.task_column, 'B', `${modeDesc}: task_column`);
      assert.equal(cr.cells.B, 'Task-SYN-01', `${modeDesc}: cells.B`);
      assert.equal(cr.parsed_start_date, '2026-09-15', `${modeDesc}: parsed_start_date`);
      assert.equal(cr.parsed_end_date, '2026-09-24', `${modeDesc}: parsed_end_date`);
      assert.equal(cr.task_status, 'DONE', `${modeDesc}: task_status`);
      assert.equal(cr.cells.F, 'SYNTHETIC_DOC', `${modeDesc}: cells.F`);
      assert.equal(cr.file_status, 'APPROVED', `${modeDesc}: file_status`);
    }

    for (const [optLabel, optArg] of [
      ['options_auto', Object.freeze({ column_schema: 'auto' })],
      ['options_null_prop', Object.freeze({ column_schema: null })],
      ['options_undefined_prop', Object.freeze({ column_schema: undefined })],
      ['options_empty_obj', Object.freeze({})],
      ['options_undefined_arg', undefined],
      ['options_null_arg', null],
    ]) {
      const sRes = resolveTrackerColumnSchema(sheet, optArg);
      const pRes = partitionTrackerSheet(sheet, optArg);
      assertPreservedWorkingMonthLeadingRowEvidence(sRes, pRes, `sheet_explicit+${optLabel}`);
    }

    // 1c. Mirror non-erasure: 'auto' / null / undefined / omitted on sheetInput + explicit options.column_schema
    const explicitWmOpt = Object.freeze({ column_schema: 'working_month_leading' });
    for (const [sheetLabel, mirrorSheet] of [
      [
        'sheet_auto',
        Object.freeze({ source_sheet: 'Трекер', column_schema: 'auto', rows: sheet.rows }),
      ],
      [
        'sheet_null_prop',
        Object.freeze({ source_sheet: 'Трекер', column_schema: null, rows: sheet.rows }),
      ],
      [
        'sheet_undefined_prop',
        Object.freeze({ source_sheet: 'Трекер', column_schema: undefined, rows: sheet.rows }),
      ],
      ['sheet_omitted_prop', Object.freeze({ source_sheet: 'Трекер', rows: sheet.rows })],
    ]) {
      const sRes = resolveTrackerColumnSchema(mirrorSheet, explicitWmOpt);
      const pRes = partitionTrackerSheet(mirrorSheet, explicitWmOpt);
      assertPreservedWorkingMonthLeadingRowEvidence(sRes, pRes, `${sheetLabel}+opt_explicit`);
    }

    // 2. Semantically equivalent dual declarations (headerless and with confirming Row-1 header)
    const headerlessTlRows = Object.freeze([
      Object.freeze(['План работ на 8 месяц (сентябрь 2026)', null, null, null, null, null, null]),
      Object.freeze([
        'Task-SYN-TL-01',
        '15.09.2026',
        '24.09.2026',
        'DONE',
        'SYNTHETIC_DOC',
        'Executor-SYN-01',
        'APPROVED',
      ]),
    ]);

    const equivalentDualCases = [
      {
        label: 'wm_string_plus_wm_string',
        rows: sheet.rows,
        headeredSheet: rt01.sheet_input,
        sheetSchema: 'working_month_leading',
        optSchema: 'working_month_leading',
        expectedSchemaId: 'working_month_leading',
      },
      {
        label: 'wm_string_plus_equivalent_custom_obj',
        rows: sheet.rows,
        headeredSheet: rt01.sheet_input,
        sheetSchema: 'working_month_leading',
        optSchema: equivalentWmDescriptor,
        expectedSchemaId: 'working_month_leading',
      },
      {
        label: 'equivalent_custom_obj_plus_wm_string',
        rows: sheet.rows,
        headeredSheet: rt01.sheet_input,
        sheetSchema: equivalentWmDescriptor,
        optSchema: 'working_month_leading',
        expectedSchemaId: 'working_month_leading',
      },
      {
        label: 'tl_string_plus_tl_string',
        rows: headerlessTlRows,
        headeredSheet: rc01.sheet_input,
        sheetSchema: 'task_leading',
        optSchema: 'task_leading',
        expectedSchemaId: 'task_leading',
      },
      {
        label: 'tl_string_plus_equivalent_custom_omitted_wm',
        rows: headerlessTlRows,
        headeredSheet: rc01.sheet_input,
        sheetSchema: 'task_leading',
        optSchema: equivalentTlDescriptorOmittedWm,
        expectedSchemaId: 'task_leading',
      },
      {
        label: 'equivalent_custom_omitted_wm_plus_tl_string',
        rows: headerlessTlRows,
        headeredSheet: rc01.sheet_input,
        sheetSchema: equivalentTlDescriptorOmittedWm,
        optSchema: 'task_leading',
        expectedSchemaId: 'task_leading',
      },
      {
        label: 'tl_string_plus_equivalent_custom_null_wm',
        rows: headerlessTlRows,
        headeredSheet: rc01.sheet_input,
        sheetSchema: 'task_leading',
        optSchema: equivalentTlDescriptorNullWm,
        expectedSchemaId: 'task_leading',
      },
      {
        label: 'equivalent_custom_null_wm_plus_tl_string',
        rows: headerlessTlRows,
        headeredSheet: rc01.sheet_input,
        sheetSchema: equivalentTlDescriptorNullWm,
        optSchema: 'task_leading',
        expectedSchemaId: 'task_leading',
      },
    ];

    for (const item of equivalentDualCases) {
      // Headerless check
      const hlInput = {
        source_sheet: 'Трекер',
        column_schema: item.sheetSchema,
        rows: item.rows,
      };
      const hlOpts = { column_schema: item.optSchema };
      const hlSchema = resolveTrackerColumnSchema(hlInput, hlOpts);
      const hlPart = partitionTrackerSheet(hlInput, hlOpts);
      assert.equal(hlSchema.status, 'ok', `${item.label} (headerless): schema status`);
      assert.equal(hlSchema.schema_id, item.expectedSchemaId, `${item.label} (headerless): schema_id`);
      assert.equal(hlSchema.detection_mode, 'explicit_option', `${item.label} (headerless): mode`);
      assert.equal(hlPart.status, 'ok', `${item.label} (headerless): partition status`);
      assert.equal(
        hlPart.column_schema.schema_id,
        item.expectedSchemaId,
        `${item.label} (headerless): part schema_id`
      );
      assert.deepEqual(hlPart.row_anomalies, [], `${item.label} (headerless): zero anomalies`);

      // Confirming Row-1 header check
      const hdInput = {
        ...item.headeredSheet,
        column_schema: item.sheetSchema,
      };
      const hdSchema = resolveTrackerColumnSchema(hdInput, hlOpts);
      const hdPart = partitionTrackerSheet(hdInput, hlOpts);
      assert.equal(hdSchema.status, 'ok', `${item.label} (headered): schema status`);
      assert.equal(hdSchema.schema_id, item.expectedSchemaId, `${item.label} (headered): schema_id`);
      assert.equal(
        hdSchema.detection_mode,
        'explicit_and_header_confirmed',
        `${item.label} (headered): mode`
      );
      assert.equal(hdSchema.header_row_number, 1, `${item.label} (headered): header_row_number`);
      assert.equal(hdPart.status, 'ok', `${item.label} (headered): partition status`);
      assert.equal(
        hdPart.column_schema.schema_id,
        item.expectedSchemaId,
        `${item.label} (headered): part schema_id`
      );
    }

    // Equivalent custom shifted mappings (omitted optional key vs explicit null) -> schema_id: 'custom'
    const customShiftedRows = [
      { row_number: 1, cells: { A: 'Сентябрь - Октябрь' } },
      {
        row_number: 2,
        cells: {
          A: '1 месяц',
          B: 'Note-SYN-01',
          C: 'CustomShifted-Task-SYN-01',
          D: '15.09.2026',
          E: '24.09.2026',
          F: 'DONE',
          H: 'APPROVED',
        },
      },
    ];
    const customShiftedA = {
      working_month_col: 'A',
      task_col: 'C',
      start_date_col: 'D',
      end_date_col: 'E',
      task_status_col: 'F',
      file_status_col: 'H',
    };
    const customShiftedB = {
      schema_id: 'custom',
      working_month_col: 'A',
      task_col: 'C',
      start_date_col: 'D',
      end_date_col: 'E',
      task_status_col: 'F',
      deliverable_ref_col: null,
      file_status_col: 'H',
    };
    const customDualSchema = resolveTrackerColumnSchema(
      { source_sheet: 'Трекер', column_schema: customShiftedA, rows: customShiftedRows },
      { column_schema: customShiftedB }
    );
    const customDualPart = partitionTrackerSheet(
      { source_sheet: 'Трекер', column_schema: customShiftedA, rows: customShiftedRows },
      { column_schema: customShiftedB }
    );
    assert.equal(customDualSchema.status, 'ok');
    assert.equal(customDualSchema.schema_id, 'custom');
    assert.equal(customDualPart.status, 'ok');
    assert.equal(customDualPart.column_schema.schema_id, 'custom');
    assert.equal(customDualPart.blocks[0].content_rows[0].parsed_start_date, '2026-09-15');
    assert.equal(customDualPart.blocks[0].content_rows[0].parsed_end_date, '2026-09-24');

    // Round-tripping resolveTrackerColumnSchema(rt01.sheet_input).column_schema into partitionTrackerSheet
    const resolvedRt01SchemaObj = resolveTrackerColumnSchema(rt01.sheet_input).column_schema;
    for (const rt01Variant of [
      rt01.sheet_input,
      { ...rt01.sheet_input, column_schema: 'working_month_leading' },
    ]) {
      const roundTripSchema = resolveTrackerColumnSchema(rt01Variant, {
        column_schema: resolvedRt01SchemaObj,
      });
      const roundTripPart = partitionTrackerSheet(rt01Variant, {
        column_schema: resolvedRt01SchemaObj,
      });
      assert.equal(roundTripSchema.status, 'ok');
      assert.equal(roundTripSchema.schema_id, 'working_month_leading');
      assert.equal(roundTripSchema.detection_mode, 'explicit_and_header_confirmed');
      assert.equal(roundTripPart.status, 'ok');
      assert.equal(roundTripPart.column_schema.schema_id, 'working_month_leading');
      assert.equal(roundTripPart.row_accounting.in_block_content_row_count, 45);
      assert.equal(
        roundTripPart.blocks.reduce((sum, b) => sum + b.complete_date_pair_count, 0),
        23
      );
      assert.deepEqual(roundTripPart.row_anomalies, []);
    }

    // 3. Invalid declaration non-bypass in EITHER sheetInput or options
    const invalidDeclarations = [
      {
        label: 'unknown_string',
        badSchema: 'unknown_schema_v2',
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'duplicate_role_column_letters',
        badSchema: {
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'B',
          end_date_col: 'D',
        },
        expectedDiag: 'DUPLICATE_SCHEMA_COLUMN_LETTERS',
      },
      {
        label: 'self_contradictory_schema_id_wm_with_tl_columns',
        badSchema: {
          schema_id: 'working_month_leading',
          task_col: 'A',
          start_date_col: 'B',
          end_date_col: 'C',
        },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'self_contradictory_schema_id_wm_missing_E_F_G',
        badSchema: {
          schema_id: 'working_month_leading',
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
        },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
      {
        label: 'invalid_schema_id_auto_on_descriptor_object',
        badSchema: {
          schema_id: 'auto',
          working_month_col: 'A',
          task_col: 'B',
          start_date_col: 'C',
          end_date_col: 'D',
          task_status_col: 'E',
          deliverable_ref_col: 'F',
          file_status_col: 'G',
        },
        expectedDiag: 'INVALID_COLUMN_SCHEMA',
      },
    ];

    for (const { label, badSchema, expectedDiag } of invalidDeclarations) {
      // Valid in sheetInput + invalid in options
      const validSheetInvalidOptSchema = resolveTrackerColumnSchema(sheet, {
        column_schema: badSchema,
      });
      const validSheetInvalidOptPart = partitionTrackerSheet(sheet, {
        column_schema: badSchema,
      });
      assert.equal(validSheetInvalidOptSchema.status, 'error', `${label} (in opts): schema status`);
      assert.equal(
        validSheetInvalidOptSchema.error_code,
        'INVALID_COLUMN_SCHEMA',
        `${label} (in opts): schema error_code`
      );
      assert.deepEqual(validSheetInvalidOptSchema.diagnostics, [
        { code: expectedDiag, row_number: null },
      ]);
      assert.equal(validSheetInvalidOptPart.status, 'error', `${label} (in opts): part status`);
      assert.equal(
        validSheetInvalidOptPart.error_code,
        'INVALID_COLUMN_SCHEMA',
        `${label} (in opts): part error_code`
      );
      assert.deepEqual(validSheetInvalidOptPart.blocks, []);

      // Invalid in sheetInput + valid in options
      const invalidSheetInput = {
        source_sheet: 'Трекер',
        column_schema: badSchema,
        rows: sheet.rows,
      };
      const invalidSheetValidOptSchema = resolveTrackerColumnSchema(invalidSheetInput, {
        column_schema: 'working_month_leading',
      });
      const invalidSheetValidOptPart = partitionTrackerSheet(invalidSheetInput, {
        column_schema: 'working_month_leading',
      });
      assert.equal(invalidSheetValidOptSchema.status, 'error', `${label} (in sheet): schema status`);
      assert.equal(
        invalidSheetValidOptSchema.error_code,
        'INVALID_COLUMN_SCHEMA',
        `${label} (in sheet): schema error_code`
      );
      assert.deepEqual(invalidSheetValidOptSchema.diagnostics, [
        { code: expectedDiag, row_number: null },
      ]);
      assert.equal(invalidSheetValidOptPart.status, 'error', `${label} (in sheet): part status`);
      assert.equal(
        invalidSheetValidOptPart.error_code,
        'INVALID_COLUMN_SCHEMA',
        `${label} (in sheet): part error_code`
      );
      assert.deepEqual(invalidSheetValidOptPart.blocks, []);

      for (const errPayload of [
        validSheetInvalidOptSchema,
        validSheetInvalidOptPart,
        invalidSheetValidOptSchema,
        invalidSheetValidOptPart,
      ]) {
        const serializedErr = JSON.stringify(errPayload);
        for (const forbidden of ['Task-SYN-01', 'SYNTHETIC_DOC', 'DONE', 'APPROVED', 'unknown_schema_v2']) {
          assert.equal(serializedErr.includes(forbidden), false);
        }
      }
    }

    // Bare node:vm parity on exact CR-01 conflict & 'auto' non-erasure reproduction
    const rawSource = fs.readFileSync(CANDIDATE_MODULE_PATH, 'utf8');
    const bareVm = vm.createContext({});
    vm.runInContext(rawSource, bareVm, { filename: 'tracker-recognition.js' });
    const vmSheet = vm.runInContext(`(${JSON.stringify(sheet)})`, bareVm);
    const vmConflict = bareVm.partitionTrackerSheet(
      vmSheet,
      vm.runInContext('({ column_schema: "task_leading" })', bareVm)
    );
    const vmAuto = bareVm.partitionTrackerSheet(
      vmSheet,
      vm.runInContext('({ column_schema: "auto" })', bareVm)
    );
    assert.deepEqual(JSON.parse(JSON.stringify(vmConflict)), directConflictPart);
    assert.deepEqual(
      JSON.parse(JSON.stringify(vmAuto)),
      partitionTrackerSheet(sheet, { column_schema: 'auto' })
    );
  });
});

describe('3. Paired yearless month heading grammar (recognizeTrackerHeading)', () => {
  test('recognizes observed paired yearless month separators, rollover, punctuation/plan/supplemental/ordinal variants, out-of-range years, and rejects identical-month pairs', () => {
    const rt02 = getRealTrackerCase('RT-02');

    // Direct checks on the 3 observed real separators + December-January rollover
    for (const [rawHeading, expectedPair] of [
      ['Сентябрь - Октябрь', [9, 10]],
      ['Октябрь - Ноябрь', [10, 11]],
      ['Ноябрь - Декабрь', [11, 12]],
      ['Декабрь - Январь', [12, 1]],
    ]) {
      const h = recognizeTrackerHeading(rawHeading);
      assert.equal(h.recognized, true, rawHeading);
      assert.equal(h.heading_kind, 'paired_named_months_without_year', rawHeading);
      assert.deepEqual(h.paired_calendar_months, expectedPair, rawHeading);
      assert.equal(h.matches_oct9_diagnostic_regex, false);
      assert.equal(h.calendar_year, null);
      assert.equal(h.calendar_month, null);
      assert.equal(h.named_year_month, null);
      assert.equal(h.date_range_valid, null);
      assert.equal(h.explicit_period_from, null);
      assert.equal(h.explicit_period_to, null);
      assert.equal(h.period_start_year_month, null);
      assert.equal(h.period_end_year_month, null);
      assert.equal(h.implementation_month, null);
      assert.ok(h.ambiguity_codes.includes('MISSING_YEAR'));
      assert.ok(h.ambiguity_codes.includes('PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES'));
      for (const unresolvedField of [
        'calendar_year',
        'calendar_month',
        'explicit_period_from',
        'explicit_period_to',
        'implementation_month',
      ]) {
        assert.ok(
          h.unresolved_fields.includes(unresolvedField),
          `${rawHeading}: missing unresolved field ${unresolvedField}`
        );
      }
    }

    // All 6 fixture variants in RT-02.paired_heading_variants (hyphen, en-dash, em-dash, rollover, slash+plan+supplemental, ordinal+paren)
    assert.equal(rt02.paired_heading_variants.length, 6);
    for (const variant of rt02.paired_heading_variants) {
      const h = recognizeTrackerHeading(variant.raw_heading);
      assert.equal(h.recognized, variant.expected.recognized, variant.raw_heading);
      assert.equal(h.heading_kind, variant.expected.heading_kind, variant.raw_heading);
      assert.deepEqual(
        h.paired_calendar_months,
        variant.expected.paired_calendar_months,
        variant.raw_heading
      );
      assert.equal(h.is_supplemental, variant.expected.is_supplemental, variant.raw_heading);
      assert.equal(h.ordinal_month, variant.expected.ordinal_month, variant.raw_heading);
      assert.equal(h.calendar_year, null, variant.raw_heading);
      assert.equal(h.calendar_month, null, variant.raw_heading);
      assert.equal(h.explicit_period_from, null, variant.raw_heading);
      assert.equal(h.explicit_period_to, null, variant.raw_heading);
      assert.equal(h.implementation_month, null, variant.raw_heading);
      assert.deepEqual(h.ambiguity_codes, variant.expected.ambiguity_codes, variant.raw_heading);
    }

    // Out-of-range year 'Сентябрь - Октябрь 0099' -> YEAR_OUT_OF_RANGE, low confidence, calendar_year === null
    const outOfRangeYear = recognizeTrackerHeading('Сентябрь - Октябрь 0099');
    assert.equal(outOfRangeYear.recognized, true);
    assert.equal(outOfRangeYear.heading_kind, 'paired_named_months_without_year');
    assert.equal(outOfRangeYear.confidence, 'low');
    assert.deepEqual(outOfRangeYear.paired_calendar_months, [9, 10]);
    assert.equal(outOfRangeYear.calendar_year, null);
    assert.equal(outOfRangeYear.calendar_month, null);
    assert.equal(outOfRangeYear.explicit_period_from, null);
    assert.equal(outOfRangeYear.explicit_period_to, null);
    assert.equal(outOfRangeYear.implementation_month, null);
    assert.ok(outOfRangeYear.ambiguity_codes.includes('YEAR_OUT_OF_RANGE'));
    assert.ok(outOfRangeYear.ambiguity_codes.includes('MISSING_YEAR'));
    assert.ok(outOfRangeYear.ambiguity_codes.includes('PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES'));
    assert.equal(JSON.stringify(outOfRangeYear).includes('0099'), false);

    // Paired heading with valid year still leaves single calendar_month, explicit_period_from/to, and implementation_month null
    const pairedWithYear = recognizeTrackerHeading('Сентябрь - Октябрь 2026');
    assert.equal(pairedWithYear.recognized, true);
    assert.equal(pairedWithYear.heading_kind, 'paired_named_months_with_year');
    assert.deepEqual(pairedWithYear.paired_calendar_months, [9, 10]);
    assert.equal(pairedWithYear.calendar_year, 2026);
    assert.equal(pairedWithYear.calendar_month, null);
    assert.equal(pairedWithYear.explicit_period_from, null);
    assert.equal(pairedWithYear.explicit_period_to, null);
    assert.equal(pairedWithYear.implementation_month, null);
    assert.deepEqual(pairedWithYear.syntactic_year_month_hints, ['2026-09', '2026-10']);
    assert.ok(pairedWithYear.ambiguity_codes.includes('PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES'));

    // Identical-month rejection ('Сентябрь - Сентябрь' and 'Октябрь / Октябрь')
    for (const identicalPair of ['Сентябрь - Сентябрь', 'Октябрь / Октябрь']) {
      const rejected = recognizeTrackerHeading(identicalPair);
      assert.equal(rejected.recognized, false, `${identicalPair} must not be accepted as paired range`);
      assert.equal(rejected.heading_kind, null);
      assert.equal(rejected.paired_calendar_months, null);
    }

    // Non-paired headings expose enumerable paired_calendar_months === null
    for (const singleHeading of ['1 месяц', 'План работ на 8 месяц (сентябрь 2026)', 'Task-SYN-01']) {
      const singleRes = recognizeTrackerHeading(singleHeading);
      assert.equal(singleRes.paired_calendar_months, null);
      assert.equal(
        Object.prototype.propertyIsEnumerable.call(singleRes, 'paired_calendar_months'),
        true
      );
    }
  });

  test('handles R2 Finding 2 rollover and inverted paired headings: zero year invention on single-year rollover, null calendar_year on explicit two-year rollover, and INVERTED_EXPLICIT_DATE_RANGE quarantine', () => {
    // 1. Single-year rollover with trailing year: 'Декабрь - Январь 2027'
    const singleTrailingRollover = recognizeTrackerHeading('Декабрь - Январь 2027');
    assert.equal(singleTrailingRollover.recognized, true);
    assert.equal(singleTrailingRollover.heading_kind, 'paired_named_months_without_year');
    assert.equal(singleTrailingRollover.confidence, 'medium');
    assert.equal(singleTrailingRollover.calendar_year, null);
    assert.equal(singleTrailingRollover.calendar_month, null);
    assert.deepEqual(singleTrailingRollover.paired_calendar_months, [12, 1]);
    assert.deepEqual(singleTrailingRollover.syntactic_year_month_hints, ['2027-01']);
    assert.deepEqual(singleTrailingRollover.ambiguity_codes, [
      'MISSING_YEAR',
      'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
    ]);
    assert.ok(singleTrailingRollover.unresolved_fields.includes('calendar_year'));
    assert.ok(singleTrailingRollover.unresolved_fields.includes('calendar_month'));
    assert.ok(singleTrailingRollover.unresolved_fields.includes('explicit_period_from'));
    assert.ok(singleTrailingRollover.unresolved_fields.includes('explicit_period_to'));
    assert.ok(singleTrailingRollover.unresolved_fields.includes('implementation_month'));
    const serializedTrailingRollover = JSON.stringify(singleTrailingRollover);
    assert.equal(
      serializedTrailingRollover.includes('2026-12'),
      false,
      'Must never invent prior-year 2026-12 hint'
    );
    assert.equal(
      serializedTrailingRollover.includes('2027-12'),
      false,
      'Must never claim December belongs to 2027'
    );

    // 2. Single-year rollover with leading year: 'Декабрь 2026 - Январь'
    const singleLeadingRollover = recognizeTrackerHeading('Декабрь 2026 - Январь');
    assert.equal(singleLeadingRollover.recognized, true);
    assert.equal(singleLeadingRollover.heading_kind, 'paired_named_months_without_year');
    assert.equal(singleLeadingRollover.confidence, 'medium');
    assert.equal(singleLeadingRollover.calendar_year, null);
    assert.equal(singleLeadingRollover.calendar_month, null);
    assert.deepEqual(singleLeadingRollover.paired_calendar_months, [12, 1]);
    assert.deepEqual(singleLeadingRollover.syntactic_year_month_hints, ['2026-12']);
    assert.deepEqual(singleLeadingRollover.ambiguity_codes, [
      'MISSING_YEAR',
      'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
    ]);
    assert.ok(singleLeadingRollover.unresolved_fields.includes('calendar_year'));
    const serializedLeadingRollover = JSON.stringify(singleLeadingRollover);
    assert.equal(
      serializedLeadingRollover.includes('2027-01'),
      false,
      'Must never invent next-year 2027-01 hint'
    );
    assert.equal(
      serializedLeadingRollover.includes('2026-01'),
      false,
      'Must never claim January belongs to 2026'
    );

    // 3. Explicit two-year rollover: 'Декабрь 2026 - Январь 2027'
    const explicitTwoYearRollover = recognizeTrackerHeading('Декабрь 2026 - Январь 2027');
    assert.equal(explicitTwoYearRollover.recognized, true);
    assert.equal(explicitTwoYearRollover.heading_kind, 'paired_named_months_with_year');
    assert.equal(explicitTwoYearRollover.confidence, 'medium');
    assert.equal(explicitTwoYearRollover.calendar_year, null);
    assert.equal(explicitTwoYearRollover.calendar_month, null);
    assert.deepEqual(explicitTwoYearRollover.paired_calendar_months, [12, 1]);
    assert.deepEqual(explicitTwoYearRollover.syntactic_year_month_hints, ['2026-12', '2027-01']);
    assert.deepEqual(explicitTwoYearRollover.ambiguity_codes, [
      'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
    ]);
    assert.deepEqual(explicitTwoYearRollover.unresolved_fields, [
      'calendar_year',
      'calendar_month',
      'explicit_period_from',
      'explicit_period_to',
      'implementation_month',
    ]);

    // Contrast: explicit same-year two-token non-rollover ('Сентябрь 2026 - Октябрь 2026') retains shared calendar_year: 2026
    const explicitSameYearPair = recognizeTrackerHeading('Сентябрь 2026 - Октябрь 2026');
    assert.equal(explicitSameYearPair.heading_kind, 'paired_named_months_with_year');
    assert.equal(explicitSameYearPair.calendar_year, 2026);
    assert.deepEqual(explicitSameYearPair.syntactic_year_month_hints, ['2026-09', '2026-10']);
    assert.equal(explicitSameYearPair.unresolved_fields.includes('calendar_year'), false);

    // 4. Chronologically inverted two-year pairs -> paired_named_months_without_year, low confidence, INVERTED_EXPLICIT_DATE_RANGE
    const invertedPairCases = [
      {
        raw: 'Октябрь 2027 - Ноябрь 2026',
        expectedPair: [10, 11],
        expectedHints: ['2027-10', '2026-11'],
      },
      {
        raw: 'Декабрь 2027 - Январь 2026',
        expectedPair: [12, 1],
        expectedHints: ['2027-12', '2026-01'],
      },
      {
        raw: 'Декабрь 2026 - Январь 2026',
        expectedPair: [12, 1],
        expectedHints: ['2026-12', '2026-01'],
      },
    ];

    for (const { raw, expectedPair, expectedHints } of invertedPairCases) {
      const inv = recognizeTrackerHeading(raw);
      assertZeroNonEnumerableOwnProperties(inv, `heading(${raw})`);
      assert.equal(inv.recognized, true, raw);
      assert.equal(inv.heading_kind, 'paired_named_months_without_year', raw);
      assert.equal(inv.confidence, 'low', raw);
      assert.equal(inv.calendar_year, null, raw);
      assert.equal(inv.calendar_month, null, raw);
      assert.deepEqual(inv.paired_calendar_months, expectedPair, raw);
      assert.deepEqual(inv.syntactic_year_month_hints, expectedHints, raw);
      assert.equal(inv.explicit_period_from, null, raw);
      assert.equal(inv.explicit_period_to, null, raw);
      assert.equal(inv.implementation_month, null, raw);
      assert.deepEqual(
        inv.ambiguity_codes,
        ['INVERTED_EXPLICIT_DATE_RANGE', 'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES'],
        raw
      );
      assert.ok(inv.unresolved_fields.includes('calendar_year'), raw);
    }
  });
});

describe('4. Full 50-row real-Tracker fixture (RT-01) lossless partitioning, coordinates, ordinals, dates, statuses & trailing stub', () => {
  test('conserves all 50 rows (1 header + 4 banners + 45 tasks = 50), 3 paired-month content blocks, and 1 distinct trailing empty stub at A50', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const obs = rt01.expected_observations;

    const sheetFormat = classifyTrackerSheetFormat(['Трекер']);
    assert.equal(sheetFormat.status, 'ok');
    assert.equal(sheetFormat.format, 'tracker');
    assert.equal(sheetFormat.selected_sheet, 'Трекер');
    assert.equal(sheetFormat.expected_range, 'A:K');

    const part = partitionTrackerSheet(rt01.sheet_input);
    assert.equal(part.status, 'ok');
    assert.equal(part.error_code, null);
    assert.equal(part.source_sheet, 'Трекер');
    assert.equal(part.format, 'tracker');
    assert.equal(part.format_metadata_available, false);
    assert.ok(
      part.diagnostics.some((d) => d.code === 'FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE')
    );

    assert.equal(part.column_schema.schema_id, 'working_month_leading');
    assert.equal(part.column_schema.detection_mode, 'header_detected');
    assert.equal(part.column_schema.header_row_number, 1);
    assert.deepEqual(part.header_rows, [1]);
    assert.deepEqual(part.orphan_rows, []);
    assert.deepEqual(part.row_accounting, rt01.expected_row_accounting);
    assert.equal(part.row_accounting.silent_row_loss_count, 0);

    // 3 content-bearing blocks [0, 1, 2] + 1 empty trailing stub [3]
    assert.equal(part.blocks.length, 4);
    assert.deepEqual(part.content_bearing_block_indices, [0, 1, 2]);
    assert.deepEqual(part.empty_stub_block_indices, [3]);

    for (let i = 0; i < 3; i += 1) {
      const blk = part.blocks[i];
      const expRegion = obs.paired_month_separator_rows[i];

      assert.equal(blk.banner_row_number, expRegion.row_number);
      assert.equal(blk.first_content_row, expRegion.task_row_range[0]);
      assert.equal(blk.last_content_row, expRegion.task_row_range[1]);
      assert.equal(blk.block_end_row, expRegion.task_row_range[1]);
      assert.equal(
        blk.block_range,
        `A${expRegion.row_number}:K${expRegion.task_row_range[1]}`
      );
      assert.equal(blk.heading.heading_kind, 'paired_named_months_without_year');
      assert.equal(blk.heading.calendar_year, null);
      assert.equal(blk.heading.calendar_month, null);
      assert.deepEqual(blk.paired_calendar_months, expRegion.paired_calendar_months);
      assert.equal(blk.content_row_count, expRegion.task_bearing_row_count);
      assert.equal(blk.task_bearing_row_count, expRegion.task_bearing_row_count);
      assert.deepEqual(blk.observed_row_ordinals, expRegion.observed_row_ordinals);
      assert.equal(blk.complete_date_pair_count, expRegion.complete_date_pair_count);
      assert.equal(blk.undated_task_row_count, expRegion.undated_task_row_count);
      assert.equal(blk.observed_task_date_min, expRegion.observed_task_date_min);
      assert.equal(blk.observed_task_date_max, expRegion.observed_task_date_max);
      assert.equal(blk.is_empty_stub_block, false);
      assert.equal(blk.is_trailing_empty_stub, false);
    }

    // Trailing empty stub block at row 50 ('3 месяц')
    const stubBlk = part.blocks[3];
    assert.equal(stubBlk.banner_row_number, 50);
    assert.equal(stubBlk.block_end_row, 50);
    assert.equal(stubBlk.block_range, 'A50:K50');
    assert.equal(stubBlk.heading.heading_kind, 'ordinal_month_only');
    assert.equal(stubBlk.heading.ordinal_month, 3);
    assert.equal(stubBlk.heading.calendar_year, null);
    assert.equal(stubBlk.heading.calendar_month, null);
    assert.equal(stubBlk.paired_calendar_months, null);
    assert.equal(stubBlk.content_row_count, 0);
    assert.equal(stubBlk.task_bearing_row_count, 0);
    assert.deepEqual(stubBlk.observed_row_ordinals, []);
    assert.equal(stubBlk.is_empty_stub_block, true);
    assert.equal(stubBlk.is_trailing_empty_stub, true);
    assert.ok(stubBlk.ambiguity_codes.includes('EMPTY_SECTION_BLOCK'));
    assert.ok(stubBlk.ambiguity_codes.includes('TRAILING_EMPTY_STUB_BLOCK'));
    assert.ok(
      part.diagnostics.some((d) => d.code === 'EMPTY_SECTION_BLOCK' && d.row_number === 50)
    );
    assert.ok(
      part.diagnostics.some((d) => d.code === 'TRAILING_EMPTY_STUB_BLOCK' && d.row_number === 50)
    );
  });

  test('preserves repeated A ordinals as row metadata, verbatim A..J cells & row coordinates, exact 23 date pairs / 22 undated rows / 0 anomalies, and task/file statuses without Doc section mapping', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const obs = rt01.expected_observations;
    const part = partitionTrackerSheet(rt01.sheet_input);

    const allContentRows = part.blocks.flatMap((b) => b.content_rows);
    assert.equal(allContentRows.length, 45);
    assert.deepEqual(
      allContentRows.map((r) => r.row_number),
      obs.task_bearing_row_numbers
    );

    // Repeated '1 месяц' / '2 месяц' / '3 месяц' in column A stay row metadata, never 45 banners
    const siblingKeptDiags = part.diagnostics.filter(
      (d) => d.code === 'HEADING_LIKE_ROW_WITH_SIBLING_CELLS_KEPT_AS_CONTENT'
    );
    assert.deepEqual(
      siblingKeptDiags.map((d) => d.row_number),
      obs.task_bearing_row_numbers
    );

    const colsAtoJ = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    const rowByNumber = new Map(allContentRows.map((r) => [r.row_number, r]));

    for (const cr of allContentRows) {
      assert.equal(cr.row_role, 'task_row');
      assert.equal(cr.task_column, 'B');
      assert.equal(cr.has_task_text, true);
      const expectedOrdinal =
        cr.row_number <= 14 ? 1 : cr.row_number <= 31 ? 2 : 3;
      assert.equal(cr.working_month_ordinal, expectedOrdinal);

      const rawInputRow = rt01.sheet_input.rows[cr.row_number - 1];
      colsAtoJ.forEach((colLetter, idx) => {
        assert.equal(
          cr.cells[colLetter],
          rawInputRow[idx],
          `Cell ${colLetter}${cr.row_number} must match raw input verbatim`
        );
      });
      assert.equal(cr.cells.K, null, 'Tracker A:K normalization pads missing K with null');
    }

    // Verify 6 reused cross-region task placeholder pairs ([8,21]..[13,26]) and H approval cells
    for (const [rFirst, rSecond] of obs.cross_region_reused_task_row_pairs) {
      assert.equal(rowByNumber.get(rFirst).cells.B, rowByNumber.get(rSecond).cells.B);
    }
    assert.equal(rowByNumber.get(11).cells.H, '08.10.2026');
    assert.equal(rowByNumber.get(21).cells.H, '12.11');
    for (const noteRow of obs.approval_date_col_h_sanitized_note_rows) {
      assert.equal(rowByNumber.get(noteRow).cells.H, 'Approval-Note-SYN-01');
    }

    // Zero date anomalies (B task prose never inspected as start date)
    assert.deepEqual(part.row_anomalies, []);
    for (const blk of part.blocks) {
      assert.deepEqual(blk.row_anomalies, []);
    }

    // Exact 23 complete C/D ISO date pairs, 22 undated task rows, 0 partial/inverted
    const datedRows = allContentRows.filter(
      (r) => r.parsed_start_date !== null && r.parsed_end_date !== null
    );
    const undatedRows = allContentRows.filter(
      (r) => r.parsed_start_date === null && r.parsed_end_date === null
    );
    const partialDatedRows = allContentRows.filter(
      (r) => (r.parsed_start_date === null) !== (r.parsed_end_date === null)
    );
    const invertedRows = datedRows.filter((r) => r.parsed_start_date > r.parsed_end_date);
    const equalStartEndRows = datedRows
      .filter((r) => r.parsed_start_date === r.parsed_end_date)
      .map((r) => r.row_number);

    assert.equal(datedRows.length, 23);
    assert.deepEqual(
      datedRows.map((r) => r.row_number),
      obs.complete_date_pair_row_numbers
    );
    assert.equal(undatedRows.length, 22);
    assert.deepEqual(
      undatedRows.map((r) => r.row_number),
      obs.undated_task_row_numbers
    );
    assert.deepEqual(
      part.blocks.slice(0, 3).map((b) =>
        b.content_rows
          .filter((r) => r.parsed_start_date === null && r.parsed_end_date === null)
          .map((r) => r.row_number)
      ),
      [
        [7],
        [16, 18, 19, 20],
        [33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
      ]
    );
    assert.equal(partialDatedRows.length, 0);
    assert.equal(invertedRows.length, 0);
    assert.deepEqual(equalStartEndRows, [13, 25, 26, 27, 28, 29, 30, 31]);

    // Cross-calendar-month task span at row 6 (2026-09-30 .. 2026-10-08)
    const row6 = rowByNumber.get(6);
    assert.equal(row6.parsed_start_date, '2026-09-30');
    assert.equal(row6.parsed_end_date, '2026-10-08');
    assert.deepEqual(part.blocks[0].cross_month_row_numbers, [6]);
    assert.deepEqual(part.blocks[1].cross_month_row_numbers, []);
    assert.deepEqual(part.blocks[2].cross_month_row_numbers, []);

    // Task status (E) & file status (G) exact counts and coordinates (POLICY-03)
    const taskStatusCounts = { Выполнено: 0, Переносится: 0, null: 0 };
    const carryoverRows = [];
    for (const cr of allContentRows) {
      const key = cr.task_status === null ? 'null' : cr.task_status;
      taskStatusCounts[key] = (taskStatusCounts[key] || 0) + 1;
      if (cr.task_status === 'Переносится') {
        carryoverRows.push(cr.row_number);
      }
    }
    assert.deepEqual(taskStatusCounts, {
      Выполнено: 23,
      Переносится: 2,
      null: 20,
    });
    assert.deepEqual(carryoverRows, [18, 19]);

    const fileStatusCounts = {
      'Не требует согласования': 0,
      'Ожидаем реализации': 0,
      Согласован: 0,
      'Ожидает согласование': 0,
      null: 0,
    };
    for (const cr of allContentRows) {
      const key = cr.file_status === null ? 'null' : cr.file_status;
      fileStatusCounts[key] = (fileStatusCounts[key] || 0) + 1;
    }
    assert.deepEqual(fileStatusCounts, {
      'Не требует согласования': 10,
      'Ожидаем реализации': 2,
      Согласован: 5,
      'Ожидает согласование': 6,
      null: 22,
    });

    // Zero invented Google Doc report-section mappings anywhere in partition output
    const serializedMeta = JSON.stringify({
      diagnostics: part.diagnostics,
      safe_heading_catalog: part.safe_heading_catalog,
      blocks_meta: part.blocks.map(({ content_rows, ...rest }) => rest),
    });
    for (const forbiddenKey of [
      'section_vypolneno',
      'section_ozhidaem_ot_klienta',
      'section_plan_na_sleduyushchiy_period',
      'Выполненные работы',
      'Ожидаем от клиента',
      'План на следующий период',
    ]) {
      assert.equal(serializedMeta.includes(forbiddenKey), false);
    }
  });
});

describe('5. Partial PDF corroboration guard & values-only boundary uncertainty (ROOT-01)', () => {
  test('never drops ordinal-1 rows 3..14 or flips format_metadata_available when rendered_corroboration (partial PDF omitting ordinal-1) is supplied', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const pdfCorroboration = rt01.provenance.pdf_companion_corroboration;

    assert.equal(pdfCorroboration.omitted_csv_ordinal_group, 1);
    assert.deepEqual(
      pdfCorroboration.omitted_csv_task_row_numbers,
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
    );
    assert.equal(pdfCorroboration.omitted_csv_date_cell_count, 22);
    assert.equal(pdfCorroboration.authority_to_drop_csv_rows, false);

    // Test both via options.rendered_corroboration and sheetInput.rendered_corroboration
    // (including an attempted format_metadata_available: true override without per-row cell style props)
    const viaOptions = partitionTrackerSheet(rt01.sheet_input, {
      rendered_corroboration: pdfCorroboration,
    });
    const viaSheetPropWithAttemptedTrue = partitionTrackerSheet({
      ...rt01.sheet_input,
      format_metadata_available: true,
      rendered_corroboration: pdfCorroboration,
    });

    for (const [label, part] of [
      ['options.rendered_corroboration', viaOptions],
      ['sheetInput.rendered_corroboration_with_true_override', viaSheetPropWithAttemptedTrue],
    ]) {
      assert.equal(part.status, 'ok', label);
      assert.equal(part.format_metadata_available, false, `${label}: PDF is not GridData cell style`);
      assert.equal(part.row_accounting.total_input_rows, 50, label);
      assert.equal(part.row_accounting.in_block_content_row_count, 45, label);
      assert.equal(part.row_accounting.silent_row_loss_count, 0, label);

      assert.deepEqual(
        part.blocks[0].content_row_numbers,
        [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        `${label}: all 12 ordinal-1 rows must remain intact`
      );
      assert.equal(part.blocks[0].task_bearing_row_count, 12, label);
      assert.equal(part.blocks[0].complete_date_pair_count, 11, label);

      assert.ok(
        part.diagnostics.some(
          (d) => d.code === 'PARTIAL_RENDER_CORROBORATION_CANNOT_DROP_SOURCE_ROWS'
        ),
        `${label}: expected PARTIAL_RENDER_CORROBORATION_CANNOT_DROP_SOURCE_ROWS`
      );
      assert.ok(
        part.diagnostics.some((d) => d.code === 'FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE'),
        `${label}: expected FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE`
      );
    }
  });

  test('flags style_boundary_uncertainty and MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER on RT-02.values_only_concealed_a_only_row_sheet', () => {
    const rt02 = getRealTrackerCase('RT-02');
    const concealedCase = rt02.values_only_concealed_a_only_row_sheet;

    const part = partitionTrackerSheet(concealedCase.sheet_input);
    assert.equal(part.status, 'ok');
    assert.equal(part.column_schema.schema_id, concealedCase.expected_column_schema_id);
    assert.equal(part.format_metadata_available, false);
    assert.equal(part.row_accounting.total_input_rows, 5);
    assert.equal(part.row_accounting.silent_row_loss_count, 0);
    assert.equal(part.blocks.length, 1);

    const blk = part.blocks[0];
    assert.equal(blk.style_boundary_uncertainty, true);
    assert.deepEqual(
      blk.unverified_a_only_row_numbers,
      concealedCase.expected_unverified_a_only_row_numbers
    );
    assert.ok(blk.ambiguity_codes.includes('MISSING_STYLE_METADATA_VALUES_ONLY'));
    assert.ok(blk.ambiguity_codes.includes('MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'));
    assert.ok(blk.unresolved_fields.includes('style_boundary_verification'));
    assert.equal(blk.task_bearing_row_count, 2);
    assert.equal(blk.content_row_count, 3);
    assert.equal(blk.content_rows[1].row_number, 4);
    assert.equal(blk.content_rows[1].row_role, 'in_block_subheading_or_note');
    assert.equal(blk.content_rows[1].has_task_text, false);

    assert.equal(part.safe_heading_catalog[0].style_boundary_uncertainty, true);
    assert.deepEqual(part.safe_heading_catalog[0].unverified_a_only_row_numbers, [4]);
    assert.equal(
      JSON.stringify({
        diagnostics: part.diagnostics,
        safe_heading_catalog: part.safe_heading_catalog,
      }).includes('Subheading-SYN-01'),
      false
    );

    for (const query of [{ requested_month: '2026-09' }, { ordinal_month: 1 }]) {
      const directCand = inspectPeriodCandidates(part, query);
      const jsonCand = inspectPeriodCandidates(JSON.parse(JSON.stringify(part)), query);
      assert.deepEqual(jsonCand, directCand);
      assert.equal(directCand.selected_block, null);
      assert.equal(directCand.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
      assert.ok(directCand.unresolved_decisions.includes('POLICY-02'));
      assert.ok(
        directCand.diagnostics.some(
          (d) =>
            d.code === 'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER' &&
            d.banner_row_number === 2 &&
            Array.isArray(d.unverified_a_only_row_numbers) &&
            d.unverified_a_only_row_numbers.includes(4)
        )
      );
    }
  });
});

describe('6. Period candidate inspection & JSON round-trip parity (ROOT-02 & POLICY-01..04)', () => {
  test('guarantees zero non-enumerable properties and exact JSON.parse(JSON.stringify(part)) parity across all 8 RT-01 period/ordinal queries without auto-selecting paired yearless blocks', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const schemaRes = resolveTrackerColumnSchema(rt01.sheet_input);
    const part = partitionTrackerSheet(rt01.sheet_input);

    assertZeroNonEnumerableOwnProperties(schemaRes, 'RT-01.schema');
    assertZeroNonEnumerableOwnProperties(part, 'RT-01.partition');
    for (const rawBanner of ['Сентябрь - Октябрь', 'Октябрь - Ноябрь', 'Ноябрь - Декабрь', '3 месяц']) {
      const h = recognizeTrackerHeading(rawBanner);
      assertZeroNonEnumerableOwnProperties(h, `heading(${rawBanner})`);
      assert.deepEqual(JSON.parse(JSON.stringify(h)), h);
    }

    const jsonPart = JSON.parse(JSON.stringify(part));
    assert.deepEqual(jsonPart, part);

    const queryMatrix = [
      {
        label: 'requested_month_2026_09',
        query: { requested_month: '2026-09' },
        expectedYearlessBanners: [2],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-02', 'POLICY-03'],
      },
      {
        label: 'requested_month_2026_10_overlaps_two_paired_blocks',
        query: { requested_month: '2026-10' },
        expectedYearlessBanners: [2, 15],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-02', 'POLICY-03'],
      },
      {
        label: 'requested_month_2026_11_overlaps_two_paired_blocks',
        query: { requested_month: '2026-11' },
        expectedYearlessBanners: [15, 32],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-02'],
      },
      {
        label: 'requested_month_2026_12',
        query: { requested_month: '2026-12' },
        expectedYearlessBanners: [32],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-02'],
      },
      {
        label: 'non_calendar_period_2026_09_15_to_2026_10_14',
        query: { period_from: '2026-09-15', period_to: '2026-10-14' },
        expectedYearlessBanners: [2, 15],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-01', 'POLICY-02', 'POLICY-03'],
      },
      {
        label: 'ordinal_month_1',
        query: { ordinal_month: 1 },
        expectedYearlessBanners: [2],
        expectedUnanchoredBanners: [],
        expectedDecisions: ['POLICY-02', 'POLICY-03'],
      },
      {
        label: 'ordinal_month_3_surfaces_both_A32_tasks_and_A50_stub',
        query: { ordinal_month: 3 },
        expectedYearlessBanners: [32],
        expectedUnanchoredBanners: [50],
        expectedDecisions: ['POLICY-02'],
      },
      {
        label: 'combined_requested_month_2026_10_and_ordinal_2',
        query: { requested_month: '2026-10', ordinal_month: 2 },
        expectedYearlessBanners: [15],
        expectedUnanchoredBanners: [],
        expectedDecisions: ['POLICY-02'],
      },
    ];

    for (const item of queryMatrix) {
      const directRes = inspectPeriodCandidates(part, item.query);
      const jsonRes = inspectPeriodCandidates(jsonPart, item.query);

      assertZeroNonEnumerableOwnProperties(directRes, `cand(${item.label})`);
      assert.deepEqual(jsonRes, directRes, `${item.label}: JSON round-trip parity`);

      assert.equal(directRes.status, 'ok', item.label);
      assert.equal(directRes.selected_block, null, `${item.label}: must never auto-select`);
      assert.equal(directRes.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS', item.label);
      assert.deepEqual(directRes.candidates.primary, [], `${item.label}: paired yearless never primary`);

      assert.deepEqual(
        directRes.candidates.yearless.map((b) => b.banner_row_number),
        item.expectedYearlessBanners,
        `${item.label}: candidates.yearless banner rows`
      );
      assert.deepEqual(
        directRes.candidates.unanchored_ordinal.map((b) => b.banner_row_number),
        item.expectedUnanchoredBanners,
        `${item.label}: candidates.unanchored_ordinal banner rows`
      );

      for (const dec of item.expectedDecisions) {
        assert.ok(
          directRes.unresolved_decisions.includes(dec),
          `${item.label}: expected ${dec} in unresolved_decisions`
        );
      }
      assert.ok(
        directRes.diagnostics.some((d) => d.code === 'PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE'),
        `${item.label}: expected PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE`
      );
    }

    // Specifically verify ordinal_month: 3 keeps content-bearing A32 and trailing stub A50 distinct
    const ord3Res = inspectPeriodCandidates(jsonPart, { ordinal_month: 3 });
    assert.equal(ord3Res.candidates.yearless[0].banner_row_number, 32);
    assert.equal(ord3Res.candidates.yearless[0].task_bearing_row_count, 17);
    assert.equal(ord3Res.candidates.yearless[0].is_empty_stub_block, false);
    assert.equal(ord3Res.candidates.unanchored_ordinal[0].banner_row_number, 50);
    assert.equal(ord3Res.candidates.unanchored_ordinal[0].task_bearing_row_count, 0);
    assert.equal(ord3Res.candidates.unanchored_ordinal[0].is_trailing_empty_stub, true);
  });

  test('preserves JSON round-trip parity and non-auto-selection for paired_named_months_with_year and YEAR_OUT_OF_RANGE paired banners', () => {
    const part = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      rows: [
        [
          'Месяц работы',
          'Задача',
          'Дата начала',
          'Дата окончания',
          'Статус по задаче',
          'Ссылка на документ',
          'Статус файла',
        ],
        ['Сентябрь - Октябрь 2026', '', '', '', '', '', ''],
        ['1 месяц', 'PairedYr-Task-SYN-01', '15.09.2026', '05.10.2026', 'Выполнено', '', 'Согласован'],
        ['Сентябрь - Октябрь 0099', '', '', '', '', '', ''],
        ['2 месяц', 'PairedYr-Task-SYN-02', '10.10.2026', '20.10.2026', 'Выполнено', '', 'Согласован'],
      ],
    });

    assertZeroNonEnumerableOwnProperties(part, 'pairedWithYearPart');
    const jsonPart = JSON.parse(JSON.stringify(part));
    assert.deepEqual(jsonPart, part);

    for (const query of [
      { requested_month: '2026-09' },
      { requested_month: '2026-10' },
      { period_from: '2026-09-01', period_to: '2026-10-31' },
      { ordinal_month: 1 },
      { ordinal_month: 2 },
    ]) {
      const directRes = inspectPeriodCandidates(part, query);
      const jsonRes = inspectPeriodCandidates(jsonPart, query);
      assertZeroNonEnumerableOwnProperties(directRes);
      assert.deepEqual(jsonRes, directRes);
      assert.equal(directRes.selected_block, null);
      assert.equal(directRes.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS');
      assert.ok(directRes.unresolved_decisions.includes('POLICY-02'));
      assert.ok(
        directRes.diagnostics.some((d) => d.code === 'PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE')
      );
    }
  });

  test('routes R2 Finding 2 single-year rollover banners to candidates.yearless, explicit two-year rollover to candidates.cross_month_explicit_overlap, and inverted two-year pairs to candidates.invalid_date_headings with 100% JSON round-trip parity', () => {
    const headerRow = [
      'Месяц работы',
      'Задача',
      'Дата начала',
      'Дата окончания',
      'Статус по задаче',
      'Ссылка на документ',
      'Статус файла',
    ];

    // 1. Isolated single-year rollover sheet -> resolution_state: 'unresolved_missing_anchor', routed strictly to candidates.yearless
    const singleRolloverPart = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      rows: [
        headerRow,
        ['Декабрь - Январь 2027', '', '', '', '', '', ''], // banner row 2: explicit 2027-01, yearless 12
        ['1 месяц', 'Rollover-Task-SYN-01', '10.01.2027', '20.01.2027', 'Выполнено', '', 'Согласован'],
        ['Декабрь 2026 - Январь', '', '', '', '', '', ''], // banner row 4: explicit 2026-12, yearless 1
        ['2 месяц', 'Rollover-Task-SYN-02', '10.12.2026', '20.12.2026', 'Выполнено', '', 'Согласован'],
      ],
    });

    assertZeroNonEnumerableOwnProperties(singleRolloverPart, 'singleRolloverPart');
    const jsonSingleRolloverPart = JSON.parse(JSON.stringify(singleRolloverPart));
    assert.deepEqual(jsonSingleRolloverPart, singleRolloverPart);

    const singleRolloverQueryMatrix = [
      {
        label: 'month_2027_01_matches_both_explicit_jan2027_and_yearless_jan',
        query: { requested_month: '2027-01' },
        expectedYearlessBanners: [2, 4],
      },
      {
        label: 'month_2028_01_matches_only_yearless_jan_on_row4_not_explicit_2027_01_on_row2',
        query: { requested_month: '2028-01' },
        expectedYearlessBanners: [4],
      },
      {
        label: 'month_2026_12_matches_both_yearless_dec_on_row2_and_explicit_dec2026_on_row4',
        query: { requested_month: '2026-12' },
        expectedYearlessBanners: [2, 4],
      },
      {
        label: 'month_2025_12_matches_only_yearless_dec_on_row2_not_explicit_2026_12_on_row4',
        query: { requested_month: '2025-12' },
        expectedYearlessBanners: [2],
      },
      {
        label: 'period_2026_12_15_to_2027_01_15',
        query: { period_from: '2026-12-15', period_to: '2027-01-15' },
        expectedYearlessBanners: [2, 4],
      },
      {
        label: 'ordinal_month_1_row2',
        query: { ordinal_month: 1 },
        expectedYearlessBanners: [2],
      },
      {
        label: 'ordinal_month_2_row4',
        query: { ordinal_month: 2 },
        expectedYearlessBanners: [4],
      },
    ];

    for (const item of singleRolloverQueryMatrix) {
      const directRes = inspectPeriodCandidates(singleRolloverPart, item.query);
      const jsonRes = inspectPeriodCandidates(jsonSingleRolloverPart, item.query);
      assertZeroNonEnumerableOwnProperties(directRes, `singleRollover(${item.label})`);
      assert.deepEqual(jsonRes, directRes, `${item.label}: JSON round-trip parity`);
      assert.equal(directRes.status, 'ok', item.label);
      assert.equal(directRes.selected_block, null, item.label);
      assert.equal(directRes.resolution_state, 'unresolved_missing_anchor', item.label);
      assert.equal(directRes.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS', item.label);
      assert.deepEqual(directRes.candidates.primary, [], item.label);
      assert.deepEqual(directRes.candidates.cross_month_explicit_overlap, [], item.label);
      assert.deepEqual(directRes.candidates.invalid_date_headings, [], item.label);
      assert.deepEqual(
        directRes.candidates.yearless.map((b) => b.banner_row_number),
        item.expectedYearlessBanners,
        `${item.label}: candidates.yearless`
      );
      assert.ok(directRes.unresolved_decisions.includes('POLICY-02'), item.label);
      assert.ok(
        directRes.diagnostics.some((d) => d.code === 'YEARLESS_HEADING_CANNOT_AUTO_RESOLVE'),
        item.label
      );
      assert.ok(
        directRes.diagnostics.some((d) => d.code === 'PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE'),
        item.label
      );
    }

    // 2. Combined rollover + explicit two-year rollover + chronologically inverted two-year pairs sheet
    const combinedR2Part = partitionTrackerSheet({
      source_sheet: 'Трекер',
      format: 'tracker',
      format_metadata_available: false,
      rows: [
        headerRow,
        ['Декабрь - Январь 2027', '', '', '', '', '', ''], // row 2 -> yearless
        ['1 месяц', 'R2-Task-SYN-01', '10.01.2027', '20.01.2027', 'Выполнено', '', 'Согласован'],
        ['Декабрь 2026 - Январь', '', '', '', '', '', ''], // row 4 -> yearless
        ['2 месяц', 'R2-Task-SYN-02', '10.12.2026', '20.12.2026', 'Выполнено', '', 'Согласован'],
        ['Декабрь 2026 - Январь 2027', '', '', '', '', '', ''], // row 6 -> cross_month_explicit_overlap
        ['3 месяц', 'R2-Task-SYN-03', '20.12.2026', '15.01.2027', 'Выполнено', '', 'Согласован'],
        ['Октябрь 2027 - Ноябрь 2026', '', '', '', '', '', ''], // row 8 -> invalid_date_headings
        ['4 месяц', 'R2-Task-SYN-04', '10.10.2026', '20.10.2026', 'Выполнено', '', 'Согласован'],
        ['Декабрь 2027 - Январь 2026', '', '', '', '', '', ''], // row 10 -> invalid_date_headings
        ['5 месяц', 'R2-Task-SYN-05', '10.12.2026', '20.12.2026', 'Выполнено', '', 'Согласован'],
        ['Декабрь 2026 - Январь 2026', '', '', '', '', '', ''], // row 12 -> invalid_date_headings
        ['6 месяц', 'R2-Task-SYN-06', '12.12.2026', '22.12.2026', 'Выполнено', '', 'Согласован'],
      ],
    });

    assertZeroNonEnumerableOwnProperties(combinedR2Part, 'combinedR2Part');
    const jsonCombinedR2Part = JSON.parse(JSON.stringify(combinedR2Part));
    assert.deepEqual(jsonCombinedR2Part, combinedR2Part);

    const combinedQueryMatrix = [
      {
        label: 'october_2027_surfaces_inverted_row8_in_invalid_date_headings',
        query: { requested_month: '2027-10' },
        expectedYearless: [],
        expectedCrossMonth: [],
        expectedInvalid: [8],
      },
      {
        label: 'november_2026_surfaces_inverted_row8_in_invalid_date_headings',
        query: { requested_month: '2026-11' },
        expectedYearless: [],
        expectedCrossMonth: [],
        expectedInvalid: [8],
      },
      {
        label: 'december_2026_routes_rows_2_4_to_yearless_row6_to_cross_month_rows_10_12_to_invalid',
        query: { requested_month: '2026-12' },
        expectedYearless: [2, 4],
        expectedCrossMonth: [6],
        expectedInvalid: [10, 12],
      },
      {
        label: 'january_2027_routes_rows_2_4_to_yearless_row6_to_cross_month_rows_10_12_to_invalid',
        query: { requested_month: '2027-01' },
        expectedYearless: [2, 4],
        expectedCrossMonth: [6],
        expectedInvalid: [10, 12],
      },
      {
        label: 'january_2026_surfaces_row4_yearless_and_rows_10_12_invalid_without_row2_or_row6',
        query: { requested_month: '2026-01' },
        expectedYearless: [4],
        expectedCrossMonth: [],
        expectedInvalid: [10, 12],
      },
      {
        label: 'period_2026_12_01_to_2027_01_31',
        query: { period_from: '2026-12-01', period_to: '2027-01-31' },
        expectedYearless: [2, 4],
        expectedCrossMonth: [6],
        expectedInvalid: [10, 12],
      },
      {
        label: 'ordinal_month_3_explicit_two_year_rollover_row6',
        query: { ordinal_month: 3 },
        expectedYearless: [],
        expectedCrossMonth: [6],
        expectedInvalid: [],
      },
      {
        label: 'ordinal_month_4_inverted_oct2027_nov2026_row8',
        query: { ordinal_month: 4 },
        expectedYearless: [],
        expectedCrossMonth: [],
        expectedInvalid: [8],
      },
      {
        label: 'ordinal_month_5_inverted_dec2027_jan2026_row10',
        query: { ordinal_month: 5 },
        expectedYearless: [],
        expectedCrossMonth: [],
        expectedInvalid: [10],
      },
      {
        label: 'ordinal_month_6_inverted_dec2026_jan2026_row12',
        query: { ordinal_month: 6 },
        expectedYearless: [],
        expectedCrossMonth: [],
        expectedInvalid: [12],
      },
    ];

    for (const item of combinedQueryMatrix) {
      const directRes = inspectPeriodCandidates(combinedR2Part, item.query);
      const jsonRes = inspectPeriodCandidates(jsonCombinedR2Part, item.query);

      assertZeroNonEnumerableOwnProperties(directRes, `combinedR2(${item.label})`);
      assert.deepEqual(jsonRes, directRes, `${item.label}: JSON round-trip parity`);
      assert.equal(directRes.status, 'ok', item.label);
      assert.equal(directRes.selected_block, null, `${item.label}: must never auto-select`);
      assert.equal(directRes.candidate_error_code, 'TASK_PERIOD_AMBIGUOUS', item.label);
      assert.deepEqual(directRes.candidates.primary, [], item.label);
      assert.deepEqual(
        directRes.candidates.yearless.map((b) => b.banner_row_number),
        item.expectedYearless,
        `${item.label}: candidates.yearless`
      );
      assert.deepEqual(
        directRes.candidates.cross_month_explicit_overlap.map((b) => b.banner_row_number),
        item.expectedCrossMonth,
        `${item.label}: candidates.cross_month_explicit_overlap`
      );
      assert.deepEqual(
        directRes.candidates.invalid_date_headings.map((b) => b.banner_row_number),
        item.expectedInvalid,
        `${item.label}: candidates.invalid_date_headings`
      );
      assert.ok(directRes.unresolved_decisions.includes('POLICY-02'), item.label);
      assert.ok(
        directRes.diagnostics.some((d) => d.code === 'PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE'),
        item.label
      );
      if (item.expectedInvalid.length > 0) {
        assert.ok(
          directRes.diagnostics.some((d) => d.code === 'INVALID_DATE_HEADING_CANDIDATE_PRESENT'),
          `${item.label}: expected INVALID_DATE_HEADING_CANDIDATE_PRESENT`
        );
      }
      if (item.expectedCrossMonth.length > 0) {
        assert.ok(directRes.unresolved_decisions.includes('POLICY-01'), item.label);
      }
    }
  });
});

describe('7. Fixture sanitization & privacy-canary audit on real-tracker-reporting-cases.json', () => {
  test('enforces strict URL, domain, email, long-ID token, provenance, and placeholder rules across real-tracker-reporting-cases.json', () => {
    assert.equal(realTrackerPack.stage_id, 'real-tracker-schema');
    assert.deepEqual(realTrackerPack.allowed_evidence_kinds, [
      'real_selected_tab_csv_sanitized',
      'synthetic_edge_case',
    ]);

    const rt01 = getRealTrackerCase('RT-01');
    assert.equal(rt01.evidence_kind, 'real_selected_tab_csv_sanitized');
    assert.equal(rt01.provenance.capture_kind, 'selected_reporting_tab_csv_values_only');
    assert.equal(rt01.provenance.full_workbook_or_griddata_export, false);
    assert.equal(rt01.provenance.pdf_companion_corroboration.format_metadata_supplied_by_pdf, false);
    assert.equal(rt01.provenance.pdf_companion_corroboration.authority_to_drop_csv_rows, false);

    const documentedAuditShas = new Set([
      '2df9e1f42ef45e2db08439c87b8b0e5f625f405329b91262c97d61065edcebd5',
      '596e4a4f7f2f16ac4ea0ca28320a61e33baafd5850ff7d05a947d8f4842d2ad7',
    ]);

    const syntheticGoogleUrlRe =
      /^https:\/\/docs\.google\.com\/(document|spreadsheets)\/d\/SYNTHETIC_[A-Z0-9_]+\/edit$/;
    const urlExtractRe = /https?:\/\/[^\s"'<>)]+/g;
    const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const forbiddenTldDomainRe =
      /\b(?!docs\.google\.com\b)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ru|su|рф|net|org|pro|live|io|ai|dev|biz|info|me|co|uk|de|com)\b/i;
    const longIdTokenRe = /\b[A-Za-z0-9_-]{28,}\b/g;

    const allStrings = collectAllStrings(realTrackerPack, 'realTrackerPack');
    assert.ok(allStrings.length > 700);

    for (const { path: jsonPath, value } of allStrings) {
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
        `Forbidden domain at ${jsonPath}: ${value}`
      );

      for (const tok of value.match(longIdTokenRe) || []) {
        if (tok.startsWith('SYNTHETIC_')) continue;
        if (documentedAuditShas.has(tok)) continue;
        if (/^[A-Za-z]+(?:_[A-Za-z0-9]+){2,}$/.test(tok)) continue;
        if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+){3,}$/.test(tok)) continue;
        assert.fail(`Forbidden real/untracked long ID token at ${jsonPath}: ${tok}`);
      }
    }

    // Placeholder format audit across all 49 non-header rows of RT-01
    const distinctTasks = new Set();
    const distinctDocUrls = new Set();
    const distinctNonUrlRefs = new Set();
    let nonEmptyCellsTotal = 0;

    rt01.sheet_input.rows.forEach((row, idx) => {
      const rowNum = idx + 1;
      assert.equal(row.length, 10, `Row ${rowNum} must have 10 columns`);
      row.forEach((cell) => {
        if (cell !== '') nonEmptyCellsTotal += 1;
      });
      if (rowNum === 1) return;

      const [, colB, , , , colF, , colH, colI, colJ] = row;
      if (colB !== '') {
        assert.match(colB, /^RealTracker-Task-SYN-\d{2}$/, `Row ${rowNum} col B placeholder`);
        distinctTasks.add(colB);
      }
      if (colF !== '') {
        if (syntheticGoogleUrlRe.test(colF)) {
          distinctDocUrls.add(colF);
        } else {
          assert.match(colF, /^Deliverable-Ref-SYN-\d{2}$/, `Row ${rowNum} col F placeholder`);
          distinctNonUrlRefs.add(colF);
        }
      }
      if (colH !== '') {
        assert.ok(
          colH === '08.10.2026' || colH === '12.11' || /^Approval-Note-SYN-\d{2}$/.test(colH),
          `Row ${rowNum} col H sanitized token`
        );
      }
      assert.equal(colI, '');
      assert.equal(colJ, '');
    });

    assert.equal(nonEmptyCellsTotal, 225);
    assert.equal(distinctTasks.size, 39);
    assert.equal(distinctDocUrls.size, 6);
    assert.equal(distinctNonUrlRefs.size, 14);
  });

  test('leaks zero canary tokens, invalid date strings, or task_status / file_status values into diagnostics, safe_heading_catalog, or row_anomalies', () => {
    const rt01 = getRealTrackerCase('RT-01');
    const rt02 = getRealTrackerCase('RT-02');
    const canaryCase = rt02.privacy_canary_working_month_sheet;

    const schemaRes = resolveTrackerColumnSchema(canaryCase.sheet_input);
    const partCanary = partitionTrackerSheet(canaryCase.sheet_input);
    const candMonth = inspectPeriodCandidates(partCanary, { requested_month: '2026-11' });
    const candOrd = inspectPeriodCandidates(partCanary, { ordinal_month: 2 });

    assert.equal(partCanary.row_accounting.total_input_rows, 5);
    assert.equal(partCanary.row_accounting.silent_row_loss_count, 0);
    assert.equal(partCanary.row_anomalies.length, 1);
    assert.equal(partCanary.row_anomalies[0].row_number, 3);
    assert.equal(partCanary.row_anomalies[0].column, 'C');
    assert.equal(partCanary.row_anomalies[0].code, 'INVALID_CALENDAR_DATE_CELL');

    const partRt01 = partitionTrackerSheet(rt01.sheet_input);
    const candRt01 = inspectPeriodCandidates(partRt01, { requested_month: '2026-10' });

    const safeTelemetryDump = JSON.stringify({
      canary_schema_diagnostics: schemaRes.diagnostics,
      canary_part_diagnostics: partCanary.diagnostics,
      canary_safe_heading_catalog: partCanary.safe_heading_catalog,
      canary_row_anomalies: partCanary.row_anomalies,
      canary_cand_month_diagnostics: candMonth.diagnostics,
      canary_cand_ord_diagnostics: candOrd.diagnostics,
      rt01_diagnostics: partRt01.diagnostics,
      rt01_safe_heading_catalog: partRt01.safe_heading_catalog,
      rt01_row_anomalies: partRt01.row_anomalies,
      rt01_cand_diagnostics: candRt01.diagnostics,
    });

    const forbiddenTelemetryStrings = [
      ...canaryCase.canary_tokens_must_never_appear_in_diagnostics,
      '31.11.2026',
      '15.11.2026',
      'RealTracker-Task-SYN-',
      'Deliverable-Ref-SYN-',
      'SYNTHETIC_REAL_TRACKER_DOC_',
      'Approval-Note-SYN-01',
      'Выполнено',
      'Переносится',
      'Не требует согласования',
      'Ожидаем реализации',
      'Согласован',
      'Ожидает согласование',
    ];

    for (const forbidden of forbiddenTelemetryStrings) {
      assert.equal(
        safeTelemetryDump.includes(forbidden),
        false,
        `Forbidden cell/status/canary string "${forbidden}" must never appear in diagnostics, safe_heading_catalog, or row_anomalies`
      );
    }
  });
});
