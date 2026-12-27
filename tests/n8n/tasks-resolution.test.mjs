// Explicit selections below are test inputs, not an approval of reporting policy.
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const adapter = require(process.env.TASKS_ADAPTER_PATH || path.join(root, 'src/n8n/tasks-adapter.js'));
const recognizer = require(path.join(root, 'src/tracker/tracker-recognition.js'));
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const cases = read('fixtures/n8n/tasks-resolution-cases.json').cases;
const baseCases = read('fixtures/n8n/tasks-adapter-cases.json').cases;

function inputFor(spec) {
  const base = baseCases.find((c) => c.case_id === spec.adapter_case);
  const ref = base.source_fixture_ref;
  const source = read(ref.file).cases.find((c) => c.case_id === ref.case_id);
  const context = structuredClone(base.node092_context);
  const width = context.task_format === 'tracker' ? 11 : 10;
  const values = source.sheet_input.rows.map((row) => {
    const cells = Array.isArray(row) ? row.slice(0, width) :
      'ABCDEFGHIJK'.slice(0, width).split('').map((column) => row.cells?.[column] ?? '');
    const out = cells.map((cell) => cell == null ? '' : String(cell));
    while (out.length && out.at(-1) === '') out.pop();
    return out;
  });
  const response = { range: 'SYN!A1:K', majorDimension: 'ROWS', values };
  const row_overrides = ['completed', 'waiting_client', 'next_plan'].flatMap((section) =>
    spec[section].map((row_number) => ({ row_number, sections: [section], reason: 'test classification' })));
  row_overrides.push(...spec.excluded_selected_rows.map((row_number) =>
    ({ row_number, sections: [], reason: 'test exclusion' })));
  context.tasks_resolution = {
    schema_version: '1', source_fingerprint: adapter.buildTasksSourceFingerprint(response, context),
    requested_month: context.requested_month,
    auxiliary_columns: structuredClone(spec.auxiliary_columns),
    current: structuredClone(spec.current), next: structuredClone(spec.next),
    excluded_blocks: spec.excluded_block_rows.map((banner_row_number) =>
      ({ banner_row_number, reason: 'test selection' })),
    excluded_rows: spec.excluded_rows.map((row_number) => ({ row_number, reason: 'test exclusion' })),
    classification: { rules: [], row_overrides },
  };
  return { context, response };
}
const run = (input) => adapter.adaptTasksSheetRead(input, recognizer);
function guarded(input) {
  const { tasks_item: item, sidecar } = run(input);
  assert.equal(item.status, 'error');
  assert.equal(item.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.equal(item.tasks_ready, false);
  assert.equal(sidecar.compatibility_decision.allowed, false);
  assert.ok(sidecar.compatibility_decision.reason_code, 'reason code identifies the unresolved input');
}

for (const spec of cases) {
  test(`${spec.case_id}: explicit selections preserve coordinates, text, and all rows`, () => {
    const input = inputFor(spec);
    const { tasks_item: item, sidecar } = run(input);
    assert.equal(item.status, 'success');
    assert.equal(item.tasks_ready, true);
    assert.equal(item.task_period_from, spec.current.period_from);
    assert.equal(item.task_period_to, spec.current.period_to);
    assert.equal(item.next_period_from, spec.next.period_from);
    assert.equal(item.next_period_to, spec.next.period_to);
    assert.equal(sidecar.compatibility_decision.owner_approved_rule, false);
    assert.equal(sidecar.partition.row_accounting.total_input_rows, input.response.values.length);
    assert.equal(sidecar.partition.row_accounting.accounted_row_count, input.response.values.length);
    assert.equal(sidecar.partition.row_accounting.silent_row_loss_count, 0);
    assert.equal(sidecar.raw_ledger.rows.length, input.response.values.length);
    const taskColumn = input.context.task_format === 'plan' ? 0 : 1;
    const letter = taskColumn ? 'B' : 'A';
    for (const section of ['completed', 'waiting_client', 'next_plan']) {
      assert.equal(item.counts[section], spec[section].length, section);
      assert.deepEqual(item[section].map((row) => row.source_order), spec[section], section);
      for (const row of item[section]) {
        assert.equal(row.source_coordinate, `${letter}${row.source_order}`);
        assert.equal(row.task, input.response.values[row.source_order - 1][taskColumn]);
      }
    }
    assert.ok(item.tasks_context_v2);
    const decisions = sidecar.explicit_resolution.row_decisions;
    const selected = [...spec.completed, ...spec.waiting_client, ...spec.next_plan, ...spec.excluded_selected_rows].sort((a,b) => a-b);
    assert.deepEqual(decisions.map((d) => d.row_number).sort((a,b) => a-b), selected);
    for (const d of decisions) {
      const expected = ['completed', 'waiting_client', 'next_plan'].filter((s) => spec[s].includes(d.row_number));
      assert.deepEqual(d.sections, expected);
      assert.ok(d.reason);
      assert.equal(d.period, spec.next_plan.includes(d.row_number) || d.row_number === 108 ? 'next' : 'current');
    }
  });

  test(`${spec.case_id}: absent resolution uses automatic selection`, () => {
    const input = inputFor(spec);
    delete input.context.tasks_resolution;
    if (spec.case_id === 'RC-01-explicit') {
      const { tasks_item: item, sidecar } = run(input);
      assert.equal(item.status, 'success');
      assert.equal(sidecar.compatibility_decision.lane, 'automatic_named_plan');
      assert.equal(sidecar.explicit_resolution, undefined);
      assert.deepEqual(item.counts, { completed: 18, waiting_client: 0, next_plan: 49 });
    } else {
      guarded(input);
    }
  });
  for (const [name, mutate] of [
    ['changed values', (i) => { i.response.values[0][0] += ' changed'; }],
    ['changed source tab', (i) => { i.context.task_sheet_name += ' changed'; }],
    ['changed source identity', (i) => { i.context.spreadsheet_id += '_changed'; }],
    ['changed source format', (i) => { i.context.task_format = i.context.task_format === 'plan' ? 'tracker' : 'plan'; }],
    ['missing next declaration', (i) => { delete i.context.tasks_resolution.next; }],
    ['invalid date bounds', (i) => { i.context.tasks_resolution.current.period_from = '2026-02-30'; }],
    ['overlapping periods', (i) => { i.context.tasks_resolution.next.period_from = i.context.tasks_resolution.current.period_to; }],
    ['reversed bounds', (i) => { i.context.tasks_resolution.current.period_to = '2020-01-01'; }],
    ['different requested month', (i) => { i.context.tasks_resolution.requested_month = '2025-01'; }],
    ['missing classification', (i) => { i.context.tasks_resolution.classification.row_overrides.shift(); }],
    ['duplicate row override', (i) => { const a = i.context.tasks_resolution.classification.row_overrides; a.push(structuredClone(a[0])); }],
    ['missing excluded block', (i) => { i.context.tasks_resolution.excluded_blocks.pop(); }],
    ['duplicate block selection', (i) => { i.context.tasks_resolution.current.block_rows.push(i.context.tasks_resolution.current.block_rows[0]); }],
    ['selected and excluded block', (i) => { i.context.tasks_resolution.excluded_blocks.push({ banner_row_number: i.context.tasks_resolution.current.block_rows[0], reason: 'duplicate' }); }],
  ]) {
    test(`${spec.case_id}: ${name} is guarded`, () => { const input = inputFor(spec); mutate(input); guarded(input); });
  }
}

test('RT-01: header-confirmed link-first roles reach explicit classification while paired headings stay ambiguous by default', () => {
  const spec = cases.find((c) => c.case_id === 'RT-01-explicit');
  const input = inputFor(spec);
  const { context, response } = input;
  const completedRow = spec.completed[0];
  const link = 'https://example.invalid/synthetic-explicit';
  response.values[completedRow - 1][5] = link;
  const expected = run(inputFor(spec)).tasks_item;
  for (const row of response.values) {
    if (row.length >= 5) [row[4], row[5]] = [row[5] ?? '', row[4]];
  }
  const classification = context.tasks_resolution.classification;
  classification.row_overrides = classification.row_overrides.filter((r) => r.row_number !== completedRow);
  classification.rules.push({
    match: { task_status: response.values[completedRow - 1][5], file_status: response.values[completedRow - 1][6], period: 'current' },
    sections: ['completed'],
    reason: 'synthetic exact rule',
  });
  context.tasks_resolution.source_fingerprint = adapter.buildTasksSourceFingerprint(response, context);
  const { tasks_item: item, sidecar } = run(input);
  assert.equal(item.status, 'success');
  assert.deepEqual(item.counts, expected.counts);
  const classified = item.completed.find((row) => row.source_order === completedRow);
  assert.equal(classified.link, link);
  assert.equal(classified.task_status, response.values[completedRow - 1][5]);
  assert.equal(sidecar.partition.column_schema.deliverable_ref_col, 'E');
  assert.equal(sidecar.partition.column_schema.task_status_col, 'F');

  delete context.tasks_resolution;
  const { tasks_item: unresolved, sidecar: evidence } = run(input);
  assert.equal(unresolved.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.equal(evidence.schema_resolution.status, 'ok');
  assert.equal(evidence.partition.blocks[0].heading.calendar_year, null);
  assert.equal(evidence.compatibility_decision.reason_code, 'TRACKER_CURRENT_BLOCK_AMBIGUOUS');
});

test('RT-01: one exact rule classifies a row; overlapping rules are guarded', () => {
  const spec = cases.find((c) => c.case_id === 'RT-01-explicit');
  const input = inputFor(spec);
  const classification = input.context.tasks_resolution.classification;
  // Rows 3, 6 and 10 have the same exact status values; exercise the rule
  // without row overrides for those three rows.
  classification.row_overrides = classification.row_overrides.filter((r) => ![3,6,10].includes(r.row_number));
  classification.rules.push({ match: { task_status: 'выполнено', file_status: 'не требует согласования', period: 'current' }, sections: ['completed'], reason: 'test exact rule' });
  const result = run(input);
  assert.equal(result.tasks_item.status, 'success');
  assert.deepEqual(result.tasks_item.completed.map((r) => r.source_order), spec.completed);
  classification.rules.push(structuredClone(classification.rules[0]));
  guarded(input);
});

test('RC-01: an orphan cannot disappear from explicit accounting', () => {
  const input = inputFor(cases.find((c) => c.case_id === 'RC-01-explicit'));
  input.context.tasks_resolution.excluded_rows = [];
  guarded(input);
});

test('RT-01: next null requires explicit exclusion of the formerly selected block', () => {
  const spec = cases.find((c) => c.case_id === 'RT-01-explicit');
  const input = inputFor(spec);
  input.context.tasks_resolution.next = null;
  input.context.tasks_resolution.excluded_blocks.push({ banner_row_number: 15, reason: 'test selection' });
  input.context.tasks_resolution.classification.row_overrides = input.context.tasks_resolution.classification.row_overrides.filter((r) => r.row_number < 15);
  const { tasks_item: item } = run(input);
  assert.equal(item.status, 'success');
  assert.equal(item.next_period_from, null);
  assert.equal(item.next_period_to, null);
  assert.deepEqual(item.next_plan, []);
});


test('fingerprint uses SHA-256 over canonical JSON, including Unicode and empty rows', () => {
  const response = { range: 'П!A1:C', values: [['Привет', ' x ', 3], []] };
  const context = { task_format: 'plan', task_sheet_name: 'П', spreadsheet_id: 'SYN' };
  const canonical = {
    fingerprint_version: 'tasks-source/1', spreadsheet_id: 'SYN', task_sheet_url: null,
    sheet_name: 'П', task_format: 'plan', response_range: 'П!A1:C', column_schema: null,
    rows: [
      { is_array: true, raw_length: 3, raw_cells: ['Привет', ' x ', 3] },
      { is_array: true, raw_length: 0, raw_cells: [] },
    ], non_json_cell_coordinates: [],
  };
  const stable = (value) => Array.isArray(value) ? value.map(stable) :
    value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])])) : value;
  const expected = 'sha256:' + createHash('sha256').update(JSON.stringify(stable(canonical)), 'utf8').digest('hex');
  assert.equal(adapter.buildTasksSourceFingerprint(response, context), expected);
});

test('row override takes precedence over matching rule', () => {
  const input = inputFor(cases.find((c) => c.case_id === 'RT-01-explicit'));
  const classification = input.context.tasks_resolution.classification;
  classification.rules.push({ match: { task_status: 'выполнено', file_status: 'не требует согласования', period: 'current' }, sections: ['waiting_client'], reason: 'test rule' });
  const { tasks_item: item, sidecar } = run(input);
  assert.equal(item.status, 'success');
  assert.ok(item.completed.some((row) => row.source_order === 3));
  assert.ok(!item.waiting_client.some((row) => row.source_order === 3));
  assert.deepEqual(sidecar.explicit_resolution.row_decisions.find((row) => row.row_number === 3).sections, ['completed']);
});


test('selected taskless content requires an explicit exclusion decision', () => {
  const input = inputFor(cases.find((c) => c.case_id === 'RT-01-explicit'));
  input.response.values[6] = ['1 месяц', '', '05.10.2026', '06.10.2026', 'В работе'];
  input.context.tasks_resolution.source_fingerprint = adapter.buildTasksSourceFingerprint(input.response, input.context);
  let result = run(input);
  assert.equal(result.tasks_item.status, 'success');
  assert.deepEqual(result.sidecar.explicit_resolution.row_decisions.find((d) => d.row_number === 7).sections, []);
  const overrides = input.context.tasks_resolution.classification.row_overrides;
  const index = overrides.findIndex((r) => r.row_number === 7);
  const saved = overrides.splice(index, 1)[0];
  guarded(input);
  saved.sections = ['completed'];
  overrides.push(saved);
  result = run(input);
  assert.equal(result.tasks_item.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.equal(result.sidecar.compatibility_decision.reason_code, 'EXPLICIT_CLASSIFICATION_TASK_TEXT_REQUIRED');
});

test('carryover requires next bounds even when no next block is selected', () => {
  const input = inputFor(cases.find((c) => c.case_id === 'RT-01-explicit'));
  const config = input.context.tasks_resolution;
  config.next = null;
  config.excluded_blocks.push({ banner_row_number: 15, reason: 'test selection' });
  config.classification.row_overrides = config.classification.row_overrides.filter((r) => r.row_number < 15);
  config.classification.row_overrides.find((r) => r.row_number === 7).sections = ['next_plan'];
  let result = run(input);
  assert.equal(result.tasks_item.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.equal(result.sidecar.compatibility_decision.reason_code, 'EXPLICIT_NEXT_BOUNDS_REQUIRED');
  config.next = { period_from: '2026-10-15', period_to: '2026-11-14', block_rows: [] };
  result = run(input);
  assert.equal(result.tasks_item.status, 'success');
  assert.deepEqual(result.tasks_item.next_plan.map((row) => row.source_order), [7]);
  assert.equal(result.tasks_item.next_period_from, '2026-10-15');
  assert.equal(result.tasks_item.next_period_to, '2026-11-14');
});

for (const spec of cases) {
  test(`${spec.case_id}: declared auxiliary roles preserve source metadata`, () => {
    const input = inputFor(spec);
    const rowNumber = spec.case_id.startsWith('RC') ? 118 : 3;
    const row = input.response.values[rowNumber - 1];
    while (row.length < 10) row.push('');
    if (spec.case_id.startsWith('RC')) row[5] = 'Synthetic executor';
    row[7] = '21.09.2026'; row[8] = 'Synthetic implementation status'; row[9] = '22.09.2026';
    input.context.tasks_resolution.source_fingerprint = adapter.buildTasksSourceFingerprint(input.response, input.context);
    const { tasks_item: item } = run(input);
    assert.equal(item.status, 'success');
    const actual = item.tasks_context_v2.current_tasks.find((r) => r.source_order === rowNumber);
    assert.ok(actual);
    if (spec.case_id.startsWith('RC')) assert.equal(actual.executor, 'Synthetic executor');
    assert.equal(actual.dates.approval, '21.09.2026');
    assert.equal(actual.statuses.implementation, 'Synthetic implementation status');
    assert.equal(actual.dates.implementation, '22.09.2026');
  });
  for (const invalid of [null, false]) {
    test(`${spec.case_id}: invalid auxiliary declaration ${invalid} is guarded`, () => {
      const input = inputFor(spec);
      input.context.tasks_resolution.auxiliary_columns = invalid;
      guarded(input);
    });
  }
}
