// Source-bound regression lane for the n8n Tasks adapter.
// Data-driven over fixtures/n8n/tasks-adapter-cases.json. No private files,
// no network, no wall-clock dependence. Run with: TZ=UTC node --test tests/n8n/
//
// The adapter location can be overridden with TASKS_ADAPTER_PATH (absolute
// path) so the lane can run against an integration copy before it is landed.
process.env.TZ = 'UTC';

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const ADAPTER_PATH = process.env.TASKS_ADAPTER_PATH
  ? path.resolve(process.env.TASKS_ADAPTER_PATH)
  : path.join(REPO_ROOT, 'src', 'n8n', 'tasks-adapter.js');
const RECOGNIZER_PATH = path.join(REPO_ROOT, 'src', 'tracker', 'tracker-recognition.js');
const CASES_PATH = path.join(REPO_ROOT, 'fixtures', 'n8n', 'tasks-adapter-cases.json');

const adapter = require(ADAPTER_PATH);
const recognizer = require(RECOGNIZER_PATH);
const pack = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
const CANARIES = pack.privacy_canaries;

const COLS = 'ABCDEFGHIJK'.split('');

/* ------------------------------------------------------------------ helpers */

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
}

function trimTrailingEmpty(row) {
  const out = row.slice();
  while (out.length && (out[out.length - 1] === '' || out[out.length - 1] == null)) out.pop();
  return out;
}

// Deterministic conversion declared in the fixture pack:
// "A..J for П / A..K for Трекер, trailing empty cells trimmed".
function convertRow(row, width) {
  let arr;
  if (Array.isArray(row)) {
    arr = row.slice(0, width).map((v) => (v == null ? '' : String(v)));
  } else {
    const cells = (row && row.cells) || {};
    arr = COLS.slice(0, width).map((c) => (cells[c] == null ? '' : String(cells[c])));
  }
  return trimTrailingEmpty(arr);
}

function resolveValues(c) {
  const ref = c.source_fixture_ref;
  const refCase = readJson(ref.file).cases.find((x) => x.case_id === ref.case_id);
  assert.ok(refCase, `referenced case ${ref.case_id} exists in ${ref.file}`);
  const width = c.node092_context.task_format === 'tracker' ? 11 : 10;
  const values = refCase.sheet_input.rows.map((r) => convertRow(r, width));
  const overlay = c.overlay;
  if (overlay && Array.isArray(overlay.set_column_K)) {
    for (const { row_number: rn, value } of overlay.set_column_K) {
      const row = values[rn - 1];
      while (row.length < 10) row.push('');
      row[10] = value;
    }
  }
  return { values, refCase };
}

function buildResponse(c) {
  if ('node094_response' in c) return c.node094_response;
  return { range: 'SYN!A1:K', majorDimension: 'ROWS', values: resolveValues(c).values };
}

function caseInputs(c) {
  let response = buildResponse(c);
  const out = [{ label: 'base', response }];
  for (const v of c.variants || []) {
    if (v.header_row && response && Array.isArray(response.values)) {
      const values = response.values.slice();
      values[0] = v.header_row.slice();
      out.push({ label: v.variant_id, response: { ...response, values } });
    }
  }
  return out;
}

function run(c, response) {
  return adapter.adaptTasksSheetRead(
    { context: structuredClone(c.node092_context), response: structuredClone(response) },
    recognizer,
    c.options ? structuredClone(c.options) : undefined
  );
}

function assertJsonSafe(value, where) {
  const seen = new Set();
  (function walk(v, p) {
    if (v === undefined) assert.fail(`${where}: undefined at ${p}`);
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `${where}: non-finite number at ${p}`);
    if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') {
      assert.fail(`${where}: non-JSON ${typeof v} at ${p}`);
    }
    if (v && typeof v === 'object') {
      assert.ok(!(v instanceof Date), `${where}: Date at ${p}`);
      assert.ok(!seen.has(v), `${where}: shared/cyclic reference at ${p}`);
      seen.add(v);
      const proto = Object.getPrototypeOf(v);
      assert.ok(proto === Object.prototype || proto === Array.prototype || proto === null,
        `${where}: non-plain object at ${p}`);
      for (const k of Reflect.ownKeys(v)) {
        assert.equal(typeof k, 'string', `${where}: symbol key at ${p}`);
        if (Array.isArray(v) && k === 'length') continue;
        assert.ok(Object.getOwnPropertyDescriptor(v, k).enumerable, `${where}: non-enumerable ${p}.${k}`);
        walk(v[k], `${p}.${k}`);
      }
      seen.delete(v);
    }
  })(value, '$');
}

function publicText(item) {
  return JSON.stringify([item.message, item.error_code, item.stage, item.warnings,
    item.diagnostics === undefined ? null : item.diagnostics]);
}

function sum(blocks, key) {
  return blocks.reduce((s, b) => s + (b[key] || 0), 0);
}

const runnable = pack.cases.filter((c) => c.node094_response !== null);

/* -------------------------------------------------------------- the lanes */

describe('fixture pack integrity', () => {
  test('pack metadata and 33 unique case ids', () => {
    assert.equal(pack.stage_id, 'tasks-adapter');
    assert.equal(pack.synthetic_only, true);
    assert.equal(pack.contains_client_task_prose, false);
    const ids = pack.cases.map((c) => c.case_id);
    assert.equal(ids.length, 33);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('every case has the required shape', () => {
    for (const c of pack.cases) {
      assert.ok(c.case_id && c.title && c.node092_context && c.expected, c.case_id);
      assert.ok('node094_response' in c || c.source_fixture_ref, `${c.case_id} has response or ref`);
      for (const k of ['status', 'error_code', 'tasks_ready', 'privacy_canaries_absent_in_public_fields']) {
        assert.ok(k in c.expected, `${c.case_id} expected.${k}`);
      }
      assert.ok(['success', 'empty', 'error'].includes(c.expected.status), c.case_id);
      assert.equal('source_provided' in c.node092_context, false, `${c.case_id} 092 ctx has no source_provided`);
      assert.equal('sheet_name' in c.node092_context, false, `${c.case_id} uses task_sheet_name`);
    }
  });

  test('column_schema only where explicit declaration is under test', () => {
    const allowed = new Set(['auto', 'task_leading', 'working_month_leading']);
    for (const c of pack.cases) {
      for (const holder of [c.node092_context, c.options || {}]) {
        if ('column_schema' in holder) {
          assert.ok(allowed.has(holder.column_schema) || typeof holder.column_schema === 'object',
            `${c.case_id} column_schema ${holder.column_schema}`);
        }
      }
    }
  });
});

describe('adapter exported surface', () => {
  test('versions and functions', () => {
    assert.equal(adapter.TASKS_ADAPTER_VERSION, '1.0.0');
    assert.equal(adapter.TASKS_SIDECAR_SCHEMA_VERSION, '1.0');
    assert.equal(adapter.TASKS_SIDECAR_FIELD, '_tasks_recognition_evidence');
    for (const fn of ['buildRawValuesLedger', 'adaptTasksSheetRead', 'runTasksNormalize', 'createTasksAdapter']) {
      assert.equal(typeof adapter[fn], 'function', fn);
    }
  });
});

describe('data-driven fixture cases', () => {
  for (const c of runnable) {
    for (const input of caseInputs(c)) {
      test(`${c.case_id} [${input.label}]`, () => {
        const e = c.expected;
        const { tasks_item: item, sidecar } = run(c, input.response);

        assert.equal(item.status, e.status, 'status');
        assert.equal(item.error_code, e.error_code, 'error_code');
        assert.equal(item.tasks_ready, e.tasks_ready, 'tasks_ready');
        assert.equal(item.report_type, 'tasks');

        if (e.status === 'error') {
          assert.equal(item.stage, 'tasks_normalization');
          assert.equal(item.report_url, null);
        } else {
          assert.equal(item.stage, 'tasks_normalized');
          assert.equal(item.error_code, null);
        }

        // Business counts / metrics only apply to classified results; for
        // error cases the fixture "counts" are row-accounting evidence and are
        // asserted in the ledger lane below.
        if (e.status !== 'error') {
          if (e.counts) assert.deepEqual(item.counts, e.counts, 'counts');
          if (e.metrics) {
            for (const [k, v] of Object.entries(e.metrics)) assert.equal(item.metrics[k], v, `metrics.${k}`);
          }
          if (e.period_bounds) {
            assert.equal(item.task_period_from, e.period_bounds.start, 'task_period_from');
            assert.equal(item.task_period_to, e.period_bounds.end, 'task_period_to');
          }
        }
        if (e.plan_layout_kind) assert.equal(sidecar.plan_layout_kind, e.plan_layout_kind, 'plan_layout_kind');
        if (e.effective_column_schema) {
          assert.equal(sidecar.partition.column_schema.schema_id, e.effective_column_schema);
        }

        if (e.warnings_min_count) assert.ok(item.warnings.length >= e.warnings_min_count, 'warnings_min_count');
        for (const sub of e.warnings_substrings || []) {
          assert.ok(item.warnings.some((w) => w.includes(sub)), `warning containing "${sub}"`);
        }

        // Privacy: canaries never reach public fields.
        const pub = publicText(item);
        for (const canary of CANARIES) assert.equal(pub.includes(canary), false, `canary in public fields`);

        // Sidecar contract.
        assert.equal(sidecar.format_metadata_available, false);
        assert.equal(sidecar.sidecar_schema_version, adapter.TASKS_SIDECAR_SCHEMA_VERSION);
        assert.equal(sidecar.adapter_version, adapter.TASKS_ADAPTER_VERSION);
        assert.equal(sidecar.compatibility_decision.owner_approved_rule, false);
        assert.deepEqual(item[adapter.TASKS_SIDECAR_FIELD], sidecar, 'sidecar attached to item');
        assert.ok(Object.getOwnPropertyDescriptor(item, adapter.TASKS_SIDECAR_FIELD).enumerable);

        // JSON safety and lossless round-trip of item and sidecar.
        assertJsonSafe(sidecar, 'sidecar');
        assertJsonSafe(item, 'tasks_item');
        assert.deepEqual(JSON.parse(JSON.stringify(sidecar)), sidecar);
        assert.deepEqual(JSON.parse(JSON.stringify(item)), item);

        // n8n wrapper parity.
        const wrapped = adapter.runTasksNormalize(
          structuredClone(input.response), structuredClone(c.node092_context), recognizer,
          c.options ? structuredClone(c.options) : undefined);
        assert.ok(Array.isArray(wrapped) && wrapped.length === 1);
        assert.deepEqual(wrapped[0].json, item);

        // Raw ledger accounts for every input row exactly.
        const values = input.response && Array.isArray(input.response.values) ? input.response.values : [];
        const ledger = sidecar.raw_ledger;
        assert.equal(ledger.total_raw_rows, values.length);
        assert.equal(ledger.rows.length, values.length);
        values.forEach((row, i) => {
          assert.equal(ledger.rows[i].row_number, i + 1);
          assert.equal(ledger.rows[i].raw_length, row.length);
          assert.deepEqual(ledger.rows[i].raw_cells, row);
        });
      });
    }
  }
});

describe('TC-09B unselected placeholder', () => {
  test('no node094 response; node180 placeholder path documented', () => {
    const c = pack.cases.find((x) => x.case_id === 'N8N-TC-09B');
    assert.equal(c.node094_response, null);
    assert.equal(c.node092_context.task_sheet_url, '');
    assert.equal(c.parent_base.tasks_source_provided, false);
    assert.equal(c.expected.path, 'node180_placeholder');
    assert.equal(c.expected.status, 'empty');
    assert.equal(c.expected.parent148.source_provided, false);
  });
});

describe('reference fixtures: raw ledger exactness', () => {
  for (const id of ['N8N-TC-01-2026-09', 'N8N-TC-01-2026-11']) {
    test(`${id}: 357-row П ledger and partition accounting`, () => {
      const c = pack.cases.find((x) => x.case_id === id);
      const { values, refCase } = resolveValues(c);
      assert.equal(values.length, 357);
      const { tasks_item: item, sidecar } = run(c, { values });
      assert.equal(item.status, 'success');
      assert.equal(item.error_code, null);
      const ledger = sidecar.raw_ledger;
      assert.equal(ledger.total_raw_rows, 357);
      assert.equal(ledger.expected_column_width, 10);
      const expectedShort = values.map((r, i) => (r.length < 10 ? i + 1 : null)).filter(Boolean);
      assert.deepEqual(ledger.short_row_numbers, expectedShort);
      assert.ok(expectedShort.length > 0, 'trimmed short rows exist');
      assert.deepEqual(ledger.col_k_populated_row_numbers, []);
      const acc = sidecar.partition.row_accounting;
      const exp = refCase.expected_row_accounting;
      assert.equal(acc.total_input_rows, exp.total_input_rows);
      assert.equal(acc.accounted_row_count, exp.accounted_row_count);
      assert.equal(acc.silent_row_loss_count, 0);
      // Values-only mode may turn a style-only banner into content; the row is
      // still accounted, so assert the invariant sum instead of the styled split.
      assert.equal(acc.banner_row_count + acc.in_block_content_row_count,
        c.expected.ledger_counts.banner_plus_in_block_content_row_count);
      assert.equal(exp.banner_row_count + exp.in_block_content_row_count,
        c.expected.ledger_counts.banner_plus_in_block_content_row_count);
      assert.equal(acc.orphan_row_count, exp.orphan_row_count);
      assert.equal(acc.in_block_empty_row_count, exp.in_block_empty_row_count);
      assert.equal(sidecar.compatibility_decision.allowed, true);
    });
  }

  for (const id of ['N8N-TC-02', 'N8N-TC-02-K-overlay']) {
    test(`${id}: 50-row Трекер ledger, partition and paired headings`, () => {
      const c = pack.cases.find((x) => x.case_id === id);
      const { values, refCase } = resolveValues(c);
      assert.equal(values.length, 50);
      const { tasks_item: item, sidecar } = run(c, { values });
      assert.equal(item.status, 'error');
      assert.equal(item.error_code, 'TASK_PERIOD_AMBIGUOUS');
      const ledger = sidecar.raw_ledger;
      assert.equal(ledger.total_raw_rows, 50);
      assert.equal(ledger.expected_column_width, 11);
      const expectedShort = values.map((r, i) => (r.length < 11 ? i + 1 : null)).filter(Boolean);
      assert.deepEqual(ledger.short_row_numbers, expectedShort);
      const kRows = (c.overlay && c.overlay.set_column_K || []).map((x) => x.row_number);
      assert.deepEqual(ledger.col_k_populated_row_numbers, kRows);
      for (const { row_number: rn, value } of (c.overlay && c.overlay.set_column_K) || []) {
        assert.equal(ledger.rows[rn - 1].raw_cells[10], value);
        assert.ok(ledger.rows[rn - 1].populated_coordinates.some((p) => p.a1 === `K${rn}` && p.raw_value === value));
      }
      if (c.expected.counts.column_K_values_preserved !== undefined) {
        assert.equal(ledger.col_k_populated_row_numbers.length, c.expected.counts.column_K_values_preserved);
      }

      const p = sidecar.partition;
      assert.equal(p.row_accounting.total_input_rows, 50);
      assert.equal(p.row_accounting.silent_row_loss_count, 0);
      assert.equal(sum(p.blocks, 'task_bearing_row_count'), 45);
      assert.equal(sum(p.blocks, 'complete_date_pair_count'), 23);
      assert.equal(sum(p.blocks, 'undated_task_row_count'), 22);
      const obs = refCase.expected_observations;
      assert.deepEqual(p.blocks.flatMap((b) => b.content_row_numbers), obs.task_bearing_row_numbers);
      const stub = p.blocks.find((b) => b.row_number === 50);
      assert.ok(stub, 'A50 stub block');
      assert.equal(stub.is_trailing_empty_stub, true);
      assert.equal(stub.heading.ordinal_month, 3);
      const paired = p.blocks.filter((b) => b.heading.heading_kind === 'paired_named_months_without_year');
      assert.deepEqual(paired.map((b) => b.row_number), [2, 15, 32]);
      for (const b of p.blocks) assert.equal(b.heading.calendar_year, null, 'no fabricated year');
      // Repeated "1..3 месяц" ordinals stay per block; nothing is merged.
      assert.deepEqual(paired.map((b) => b.observed_row_ordinals), [[1], [2], [3]]);
      assert.equal(item.task_period_from, undefined);
    });
  }
});

describe('bare vm.createContext({}) lexical-factory execution', () => {
  const recognizerSrc = fs.readFileSync(RECOGNIZER_PATH, 'utf8');
  const adapterSrc = fs.readFileSync(ADAPTER_PATH, 'utf8');
  const factory = (src) =>
    `(function(){ var module = { exports: {} }; var exports = module.exports;\n${src}\n;return module.exports; })()`;
  const script = `var __R = ${factory(recognizerSrc)};\nvar __A = ${factory(adapterSrc)};\n` +
    'globalThis.__run = function (json) { var a = JSON.parse(json);' +
    ' return JSON.stringify(__A.runTasksNormalize(a.response, a.context, __R, a.options)); };';
  const sandbox = vm.createContext({});
  vm.runInContext(script, sandbox, { filename: 'tasks-adapter-factory.vm.js' });

  test('sandbox has no Node globals', () => {
    assert.equal(vm.runInContext('typeof require', sandbox), 'undefined');
    assert.equal(vm.runInContext('typeof process', sandbox), 'undefined');
    assert.equal(vm.runInContext('typeof Buffer', sandbox), 'undefined');
  });

  for (const c of runnable) {
    test(`${c.case_id}: vm output equals direct output`, () => {
      const response = buildResponse(c);
      const direct = adapter.runTasksNormalize(structuredClone(response), structuredClone(c.node092_context),
        recognizer, c.options ? structuredClone(c.options) : undefined);
      const viaVm = sandbox.__run(JSON.stringify({ response, context: c.node092_context, options: c.options }));
      assert.deepEqual(JSON.parse(viaVm), JSON.parse(JSON.stringify(direct)));
    });
  }
});

describe('TC-11 JSON transport boundary', () => {
  test('sidecar and column K survive repeated JSON item hops', () => {
    const c = pack.cases.find((x) => x.case_id === 'N8N-TC-11');
    const [{ json }] = adapter.runTasksNormalize(structuredClone(c.node094_response),
      structuredClone(c.node092_context), recognizer);
    let hop = json;
    for (let i = 0; i < 3; i++) hop = JSON.parse(JSON.stringify(hop));
    assert.deepEqual(hop, json);
    const sc = hop[adapter.TASKS_SIDECAR_FIELD];
    assert.ok(sc && sc.raw_ledger);
    assert.deepEqual(sc.raw_ledger.col_k_populated_row_numbers, [1, 3]);
    assert.equal(sc.raw_ledger.rows[2].raw_cells[10], 'SYN K примечание');
    assert.ok(sc.raw_ledger.short_row_numbers.includes(4));
    // Public facade minus the sidecar field is a plain tasks-normalize success item.
    const { [adapter.TASKS_SIDECAR_FIELD]: _omit, ...pub } = hop;
    assert.equal(pub.status, 'success');
    assert.ok(pub.tasks_context_v2 && Array.isArray(pub.tasks_context_v2.current_tasks));
    assert.equal(JSON.stringify(pub).includes('raw_ledger'), false);
  });
});

describe('independent review regressions A1 A2 A3', () => {
  const caseById = (id) => structuredClone(pack.cases.find((c) => c.case_id === id));
  const observedPlan = () => caseById('N8N-TC-04B');

  function assertGuarded(result, reason) {
    assert.equal(result.tasks_item.status, 'error');
    assert.equal(result.tasks_item.error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(result.tasks_item.tasks_ready, false);
    assert.equal(result.sidecar.compatibility_decision.allowed, false);
    if (reason) assert.equal(result.sidecar.compatibility_decision.reason_code, reason);
    for (const canary of ['SYN comment', 'SYN executor', 'SYN auxiliary']) {
      assert.equal(publicText(result.tasks_item).includes(canary), false);
    }
    assertJsonSafe(result.sidecar, 'guarded sidecar');
  }

  test('A1: core Plan schema cannot certify contradicted executor/approval roles', () => {
    const c = observedPlan();
    const values = c.node094_response.values;
    values[0][5] = 'Комментарий';
    values[0][7] = 'Исполнитель';
    values[2][5] = 'SYN comment';
    values[2][7] = 'SYN executor';
    const result = run(c, c.node094_response);
    assert.equal(result.sidecar.schema_resolution.status, 'ok', 'core schema is deliberately valid');
    assertGuarded(result, 'PLAN_AUXILIARY_ROLES_REQUIRE_HEADER_EVIDENCE');
    assert.deepEqual(result.sidecar.plan_auxiliary_schema.unsupported_populated_columns, ['F', 'H']);
    assert.deepEqual(result.sidecar.raw_ledger.rows[2].raw_cells, values[2]);
    assert.equal(result.tasks_item.tasks_context_v2, undefined);
  });

  for (const [index, field] of [[5, 'executor'], [7, 'approval_date'],
    [8, 'implementation_status'], [9, 'implementation_date']]) {
    test(`A1: every populated auxiliary role requires independent header evidence (${field})`, () => {
      const c = observedPlan();
      c.node094_response.values[0][index] = 'Комментарий';
      c.node094_response.values[2][index] = 'SYN auxiliary';
      assertGuarded(run(c, c.node094_response), 'PLAN_AUXILIARY_ROLES_REQUIRE_HEADER_EVIDENCE');
    });
  }

  test('A1: actual evidenced Plan layout preserves every semantic auxiliary field', () => {
    const c = observedPlan();
    c.node094_response.values[2][7] = '21.09.2026';
    c.node094_response.values[2][8] = 'В работе';
    c.node094_response.values[2][9] = '22.09.2026';
    const { tasks_item: item, sidecar } = run(c, c.node094_response);
    assert.equal(item.status, 'success');
    const row = item.tasks_context_v2.current_tasks[0];
    assert.equal(row.executor, 'SYN исп.');
    assert.equal(row.comment, null);
    assert.deepEqual(row.dates, {
      start: '01.09.2026', end: '20.09.2026', approval: '21.09.2026',
      delivery: null, implementation: '22.09.2026', done: null,
    });
    assert.equal(row.statuses.task, 'Выполнено');
    assert.equal(row.statuses.file, 'Ожидает согласование');
    assert.equal(row.statuses.implementation, 'В работе');
    assert.deepEqual(sidecar.plan_auxiliary_schema.unsupported_populated_columns, []);
  });

  test('A1: seven-role explicit declaration cannot invent auxiliary roles without a header', () => {
    const c = observedPlan();
    c.node092_context.column_schema = 'task_leading';
    c.node094_response.values[0] = [];
    assertGuarded(run(c, c.node094_response), 'PLAN_AUXILIARY_ROLES_REQUIRE_HEADER_EVIDENCE');
  });

  test('A1: absent and unused auxiliary columns remain empty without guessing roles', () => {
    const c = observedPlan();
    for (const row of c.node094_response.values) {
      for (const index of [5, 7, 8, 9]) if (row.length > index) row[index] = '';
    }
    const { tasks_item: item } = run(c, c.node094_response);
    assert.equal(item.status, 'success');
    const row = item.tasks_context_v2.current_tasks[0];
    assert.equal(row.executor, null);
    assert.equal(row.dates.approval, null);
    assert.equal(row.statuses.implementation, null);
    assert.equal(row.dates.implementation, null);
  });

  for (const [from, to] of [['15.10.2026', '14.11.2026'], ['05.10.2026', '20.10.2026']]) {
    test(`A2: corrected Plan skips unresolved next range ${from} to ${to}`, () => {
      const c = observedPlan();
      c.node094_response.values[3][0] = `План работ на 9 месяц (${from} - ${to})`;
      c.node094_response.values[4][1] = from;
      c.node094_response.values[4][2] = '20.10.2026';
      const { tasks_item: item, sidecar } = run(c, c.node094_response);
      assert.equal(item.status, 'success', 'safe current month remains available');
      assert.equal(item.counts.completed, 1);
      assert.equal(item.counts.next_plan, 0);
      assert.equal(item.next_period_from, null);
      assert.equal(item.next_period_to, null);
      assert.deepEqual(item.tasks_context_v2.next_tasks, []);
      assert.deepEqual(sidecar.mapped_row_coordinates.next, []);
      assert.equal(sidecar.legacy_characterization.next_selection.status, 'skipped_hazard');
      assert.equal(sidecar.legacy_characterization.next_selection.reason_code,
        'NEXT_PERIOD_CANDIDATES_REQUIRE_POLICY');
      assert.ok(sidecar.next_period_inspection.unresolved_decisions.includes('POLICY-01'));
      assert.ok(item.warnings.some((w) => w.includes('Раздел плана не заполнен')));
      assert.deepEqual(sidecar.raw_ledger.rows[4].raw_cells, c.node094_response.values[4]);
    });

    test(`A2: characterized legacy Plan retains existing next-range rule ${from} to ${to}`, () => {
      const c = caseById('N8N-TC-04A');
      const values = c.node094_response.values;
      const nextHeadingIndex = values.findIndex((row) => String(row[0]).includes('01.10.2026'));
      assert.ok(nextHeadingIndex > 0);
      values[nextHeadingIndex][0] = `План работ на 9 месяц (${from} - ${to})`;
      const { tasks_item: item, sidecar } = run(c, c.node094_response);
      assert.equal(item.status, 'success');
      assert.equal(sidecar.compatibility_decision.lane, 'characterized_legacy_plan');
      assert.equal(sidecar.legacy_characterization.next_selection.status, 'ok');
      assert.equal(item.counts.next_plan, c.expected.counts.next_plan);
      assert.equal(item.next_period_from, from.split('.').reverse().join('-'));
      assert.equal(item.next_period_to, to.split('.').reverse().join('-'));
    });
  }

  test('A2: corrected Plan keeps the standard evidenced full-month next block', () => {
    const c = observedPlan();
    const { tasks_item: item, sidecar } = run(c, c.node094_response);
    assert.equal(item.counts.next_plan, 1);
    assert.equal(item.next_period_from, '2026-10-01');
    assert.equal(item.next_period_to, '2026-10-31');
    assert.equal(sidecar.next_period_inspection.resolution_state, 'single_unambiguous_candidate');
    assert.deepEqual(sidecar.next_period_inspection.unresolved_decisions, []);
  });

  const workingRoles = {
    working_month_col: 'A', task_col: 'B', start_date_col: 'C', end_date_col: 'D',
    task_status_col: 'E', deliverable_ref_col: 'F', file_status_col: 'G',
  };
  const reversedRoles = Object.fromEntries(Object.entries(workingRoles).reverse());
  function mergeSchemas(contextSchema, inputSchema, optionsSchema) {
    const c = caseById('N8N-TC-03C-explicit');
    const context = { ...c.node092_context };
    if (contextSchema === 'absent') delete context.column_schema;
    else context.column_schema = contextSchema;
    const input = { context, response: c.node094_response };
    if (inputSchema !== 'absent') input.column_schema = inputSchema;
    return adapter.adaptTasksSheetRead(input, recognizer,
      optionsSchema === 'absent' ? {} : { column_schema: optionsSchema });
  }

  for (const neutral of ['auto', null, undefined, 'absent']) {
    for (const direction of ['context', 'input']) {
      test(`A3: neutral ${String(neutral)} preserves explicit ${direction} schema`, () => {
        const result = direction === 'context'
          ? mergeSchemas('working_month_leading', neutral, 'auto')
          : mergeSchemas(neutral, 'working_month_leading', 'auto');
        assert.equal(result.tasks_item.status, 'success');
        assert.equal(result.sidecar.partition.column_schema.schema_id, 'working_month_leading');
      });
    }
  }

  for (const [contextSchema, inputSchema] of [
    [workingRoles, reversedRoles], ['working_month_leading', reversedRoles],
    [reversedRoles, 'working_month_leading'],
  ]) {
    test(`A3: equivalent declarations merge by roles (${typeof contextSchema}/${typeof inputSchema})`, () => {
      const result = mergeSchemas(contextSchema, inputSchema, workingRoles);
      assert.equal(result.tasks_item.status, 'success');
      for (const [field, column] of Object.entries(workingRoles)) {
        assert.equal(result.sidecar.partition.column_schema[field], column);
      }
    });
  }

  for (const [contextSchema, inputSchema, optionsSchema] of [
    ['working_month_leading', 'task_leading', 'absent'],
    ['task_leading', 'working_month_leading', 'absent'],
    [workingRoles, reversedRoles, 'task_leading'],
    ['invalid', 'auto', 'absent'], ['auto', 'invalid', 'absent'],
    ['working_month_leading', {}, 'absent'],
    [{ ...workingRoles, start_date_col: 'B' }, 'auto', 'absent'],
  ]) {
    test(`A3: contradictory or invalid declarations remain guarded (${JSON.stringify([contextSchema, inputSchema, optionsSchema])})`, () => {
      const result = mergeSchemas(contextSchema, inputSchema, optionsSchema);
      assertGuarded(result, 'COLUMN_SCHEMA_UNRESOLVED');
      assert.equal(result.sidecar.schema_resolution.status, 'error');
    });
  }
});
