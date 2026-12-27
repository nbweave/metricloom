import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createCodeGsSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const contextCode = readFileSync(new URL('../../src/n8n/composite-context.code.js', import.meta.url), 'utf8');
const observed = '2026-06-26';
const june = ['2026-06-01', '2026-06-30'];
const may = ['2026-05-01', '2026-05-31'];
const period = item => [item.period_from, item.period_to];
const periodFields = ([period_from, period_to]) => ({ period_from, period_to });

const form = {
  report_type: 'tasks',
  project_key: 'tv1:101',
  ...periodFields([observed, observed]),
  gsc_property: 'sc-domain:example.test',
  traffic_month: '2026-06',
  traffic_comparison_month: '2026-05',
  traffic_months_count: 2,
  task_sheet_url: 'https://docs.google.com/spreadsheets/d/synthetic-tracker/edit',
  month: '2026-06'
};

const sources = [
  ['positions', 'All | Запустить Positions', 'Final Tasks | Positions не указаны', {
    ...periodFields([observed, observed]),
    analysis_context: { aggregate: { measured_to_total: 1 } }
  }],
  ['traffic', 'All | Запустить Traffic', 'Final Tasks | Traffic не указан', {
    ...periodFields(june),
    analysis_context: { period_history: [may, june].map((dates, i) => ({
      ...periodFields(dates), relative_index: i - 1, clicks: 100 + i
    })) }
  }],
  ['tasks', 'All | Запустить Tasks', 'All | Tasks не указаны', {
    selected_month: '2026-06', analysis_context: {}
  }]
];

function childResults(base) {
  return Object.fromEntries(sources.map(([type, selected, skipped, data]) =>
    base[`${type}_source_provided`]
      ? [selected, { report_type: type, status: 'success', source_provided: true, ...data }]
      : [skipped, { report_type: type, status: 'empty', source_provided: false }]
  ));
}

function evaluate(script, input, nodes) {
  const first = json => ({ json });
  const result = vm.runInNewContext(script, {
    $: name => ({ first: () => {
      if (!Object.hasOwn(nodes, name)) throw new Error(`Unexecuted node: ${name}`);
      return first(nodes[name]);
    } }),
    $input: { first: () => first(input) },
    $json: input,
    $execution: { id: 'synthetic-execution' },
    $now: { toISO: () => '2026-11-19T12:00:00Z' },
    $getWorkflowStaticData: () => ({})
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  return structuredClone(result);
}

function run(code, input, nodes) {
  return evaluate(`(() => {\n${code}\n})()`, input, nodes)[0].json;
}

function collect(base) {
  return run(contextCode, {}, { 'All | Подготовить запуск': base, ...childResults(base) });
}

const combined = {
  ...form,
  selected_month: form.month,
  positions_source_provided: true,
  traffic_source_provided: true,
  tasks_source_provided: true
};

test('calendar composite period spans the selected tracker month and preserves all source periods', () => {
  const output = collect(combined);
  const { period: reportPeriod } = output.report_context_v2;
  assert.deepEqual(period(output), june);
  assert.deepEqual(period(reportPeriod), june);
  assert.deepEqual(period(reportPeriod.source_periods.positions), [observed, observed]);
  assert.deepEqual(period(reportPeriod.source_periods.traffic), june);
  assert.equal(reportPeriod.source_periods.tasks.selected_month, '2026-06');
  assert.deepEqual(reportPeriod.gsc_history_periods.map(period), [may, june]);
  assert.deepEqual(output.module_results.slice(0, 2).map(period), [[observed, observed], june]);
});

test('calendar period calculation handles a leap month and December rollover', () => {
  for (const [month, end] of [['2028-02', '29'], ['2026-12', '31']]) {
    const dates = periodFields([`${month}-10`, `${month}-10`]);
    const output = collect({ ...combined, ...dates, selected_month: month, traffic_month: month });
    assert.deepEqual(period(output), [`${month}-01`, `${month}-${end}`]);
  }
});

test('an aligned tracker and a single measurement source use the same month', () => {
  const positionsAndTasks = collect({ ...combined, traffic_source_provided: false });
  const trafficAndTasks = collect({ ...combined, positions_source_provided: false, ...periodFields(june) });
  assert.deepEqual(period(positionsAndTasks), june);
  assert.deepEqual(period(trafficAndTasks), june);
});

test('single-source composites, trackerless composites and explicit GSC retain their existing periods', () => {
  const explicit = ['2026-05-27', '2026-06-26'];
  for (const [overrides, dates] of [
    [{ tasks_source_provided: false }, [observed, observed]],
    [{ tasks_source_provided: false, traffic_source_provided: false }, [observed, observed]],
    [{ tasks_source_provided: false, positions_source_provided: false, ...periodFields(june) }, june],
    [{ positions_source_provided: false, traffic_source_provided: false, ...periodFields([null, null]) }, [null, null]],
    [{ positions_source_provided: false, traffic_period_mode: 'explicit', ...periodFields(explicit) }, explicit],
    [{ traffic_period_mode: 'explicit' }, [observed, observed]]
  ]) {
    const output = collect({ ...combined, ...overrides });
    assert.deepEqual(period(output), dates);
    assert.deepEqual(period(output.report_context_v2.period), dates);
  }
});

test('different source months leave the existing parent period intact', () => {
  for (const overrides of [
    { selected_month: '2026-07' },
    { traffic_month: '2026-07' },
    { period_from: '2026-05-26' },
    { period_from: '2026-07-01', period_to: '2026-07-03' }
  ]) {
    const base = { ...combined, ...overrides };
    const output = collect(base);
    assert.deepEqual(period(output), period(base));
    assert.deepEqual(period(output.report_context_v2.period), period(base));
  }
});
