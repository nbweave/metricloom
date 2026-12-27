import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildCompositeSummary } from '../../src/n8n/composite-summary-table.mjs';

const contextCode = readFileSync(new URL('../../src/n8n/composite-context.code.js', import.meta.url), 'utf8');
const finalizeCode = readFileSync(new URL('../../src/n8n/composite-finalize.code.js', import.meta.url), 'utf8');
const fields = ['visits', 'users', 'pageviews', 'bounce_rate', 'page_depth', 'avg_visit_duration_seconds'];
const current = { has_data: true, visits: 120, users: 90, pageviews: 240, bounce_rate: 0.2, page_depth: 2, avg_visit_duration_seconds: 80 };
const previous = { has_data: true, visits: 100, users: 80, pageviews: 150, bounce_rate: 0.25, page_depth: 1.5, avg_visit_duration_seconds: 60 };
const dates = {
  current_period_from: '2026-11-04', current_period_to: '2026-11-24',
  previous_period_from: '2026-09-02', previous_period_to: '2026-09-12',
  current_period_days: 21, previous_period_days: 11
};
const row = (values, from = dates.current_period_from, to = dates.current_period_to) => ({ ...values, period_from: from, period_to: to });
const sourceMetadata = { counter_timezone: 'Europe/Moscow', filter: 'search', sampling: { known: false } };
function analysis(overrides = {}) {
  return {
    traffic_provider: 'metrica', metrica_counter_id: '123456', ...dates,
    source_metadata: sourceMetadata,
    summary: { current, previous, change: {
      visits: 20, visits_percent: 20, users: 10, users_percent: 12.5,
      pageviews: 90, pageviews_percent: 60, bounce_rate: -0.05, bounce_rate_pp: -5,
      page_depth: 0.5, avg_visit_duration_seconds: 20
    } },
    period_history: [row(current)],
    daily: [{ date: '2026-11-04', ...current }],
    search_engines_current: [{ engine: 'Yandex', ...current }],
    search_engines_previous: [{ engine: 'Yandex', ...previous }],
    ...overrides
  };
}
function run(code, nodes, state = {}) {
  const output = runInNewContext(`(() => {\n${code}\n})()`, {
    $: name => ({ first: () => {
      assert.ok(Object.hasOwn(nodes, name), 'Unexpected node: ' + name);
      return { json: nodes[name] };
    } }),
    $getWorkflowStaticData: () => state
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  return JSON.parse(JSON.stringify(output[0].json));
}
function collect({ base = {}, traffic = {}, positions = {}, tasks = {}, context = analysis() } = {}) {
  return run(contextCode, {
    'All | Подготовить запуск': {
      traffic_provider: 'metrica', metrica_counter_id: '123456', traffic_source_provided: true,
      positions_source_provided: false, tasks_source_provided: false,
      traffic_period_mode: 'explicit', traffic_period_from: dates.current_period_from,
      traffic_period_to: dates.current_period_to, period_from: '2026-11-01', period_to: '2026-11-30',
      selected_month: '2026-11', project_key: 'metrica:123456',
      ...base
    },
    'All | Запустить Traffic': { status: 'success', source_provided: true, analysis_context: context, ...traffic },
    'Final Tasks | Traffic не указан': { status: 'empty', source_provided: false },
    'All | Запустить Positions': { status: 'success', source_provided: true, ...positions },
    'Final Tasks | Positions не указаны': { status: 'empty', source_provided: false },
    'All | Запустить Tasks': { status: 'success', source_provided: true, ...tasks },
    'All | Tasks не указаны': { status: 'empty', source_provided: false }
  });
}
function table(output, positionsSelected = false) {
  return buildCompositeSummary(output.report_context_v2,
    { positionsSelected, positionsHasData: positionsSelected }, date => date);
}
function finalize(output, state = {}) {
  return run(finalizeCode, { 'All | Проверить итоговый документ': {
    ...output, document_ready: true, document_id: 'synthetic-document', report_number: 7
  } }, state);
}

test('Metrica context keeps provider identity, normalized metrics and source metadata without GSC aliases', () => {
  const output = collect({ base: { gsc_property: 'sc-domain:stale.test' } });
  const ctx = output.report_context_v2;
  assert.equal(output.project_name, 'Яндекс Метрика 123456');
  assert.equal(output.project_url, null);
  assert.equal(ctx.project.gsc_property, null);
  assert.equal(ctx.project.metrica_counter_id, '123456');
  assert.equal(ctx.gsc.source_provided, false);
  assert.equal(ctx.gsc.summary, null);
  assert.deepEqual(ctx.gsc.period_history, []);
  assert.deepEqual(ctx.period.gsc_history_periods, []);
  assert.equal(ctx.metrica.source_provided, true);
  assert.deepEqual(ctx.metrica.summary.current, current);
  assert.deepEqual(ctx.metrica.source_metadata, sourceMetadata);
  assert.equal(ctx.metrica.daily[0].visits, 120);
  assert.equal(ctx.metrica.search_engines_current[0].engine, 'Yandex');
  for (const [key, value] of Object.entries(dates)) assert.equal(ctx.traffic[key], value);
  assert.equal(ctx.period.source_periods.traffic.comparison_from, dates.previous_period_from);
  assert.deepEqual(ctx.availability.final_report_policy.selected_sources, ['traffic']);
  assert.doesNotMatch(JSON.stringify(ctx.metrica), /clicks|impressions|ctr|position/u);
});

test('Metrica summary shows independent comparison, units and lower-bounce improvement', () => {
  const { tableData, tableDeltaTones } = table(collect());
  assert.equal(tableData.length, 7);
  assert.deepEqual(tableData[0], ['Показатель', 'Сравнение\n2026-09-02\n2026-09-12',
    'Текущий период\n2026-11-04\n2026-11-24', 'Динамика']);
  assert.equal(tableData[4][1], '25,00%');
  assert.equal(tableData[4][2], '20,00%');
  assert.match(tableData[4][3], /-5,00 п\.п\. \(снижение\)/u);
  assert.match(tableData[5][0], /стр\.\/визит/u);
  assert.match(tableData[6][0], /\(с\)/u);
  assert.deepEqual(tableDeltaTones, [null, ...Array(6).fill('improvement')]);
  assert.doesNotMatch(JSON.stringify(tableData), /GSC|Google|CTR|Клики|Показы|позиция/u);
});

test('measured zeros stay zero; missing metrics and unavailable comparison stay blank and neutral', () => {
  const zero = Object.fromEntries(fields.map(field => [field, 0]));
  const ctx = analysis({ summary: { current: { ...zero, has_data: true }, previous: { has_data: false },
    change: Object.fromEntries(fields.map(field => [field, -100])) }, period_history: [] });
  const output = collect({ context: ctx });
  assert.equal(output.report_context_v2.metrica.summary.current.has_data, true);
  const { tableData, tableDeltaTones } = table(output);
  assert.equal(tableData[0].length, 4);
  assert.deepEqual(tableData.slice(1).map(values => values[1]), Array(6).fill('—'));
  assert.deepEqual(tableData.slice(1).map(values => values[2]), ['0', '0', '0', '0,00%', '0,00', '0,00']);
  assert.deepEqual(tableData.slice(1).map(values => values[3]), Array(6).fill('—'));
  assert.deepEqual(tableDeltaTones, Array(7).fill(null));
});

test('a dated comparison with no summary or history still receives its own empty column', () => {
  const output = collect({ context: analysis({ summary: { current }, period_history: [row(current)] }) });
  const values = table(output).tableData;
  assert.equal(values[0][1], 'Сравнение\n2026-09-02\n2026-09-12');
  assert.deepEqual(values.slice(1).map(row => row[1]), Array(6).fill('—'));
});

test('summary history is chronological and keeps independently selected operands beyond five periods', () => {
  const history = [5, 4, 3, 2, 1, 0].map(index => row(current, `2026-10-${String(index + 1).padStart(2, '0')}`,
    `2026-10-${String(index + 2).padStart(2, '0')}`));
  const output = collect({ context: analysis({ period_history: history }) });
  const header = table(output).tableData[0];
  assert.equal(header.length, 9);
  assert.equal(header[1], 'Сравнение\n2026-09-02\n2026-09-12');
  assert.equal(header.at(-2), 'Текущий период\n2026-11-04\n2026-11-24');
});

test('Metrica with Topvisor and tracker preserves Topvisor dates, aggregates and selected subset', () => {
  const output = collect({ base: { positions_source_provided: true, tasks_source_provided: true },
    positions: { period_from: '2026-10-01', period_to: '2026-10-31', project_name: 'example.test',
      analysis_context: { project_url: 'https://example.test', aggregate: {
        from: { top_1_3: 0 }, to: { top_1_3: 4 }, change: { top_1_3: 4 },
        measured_from_total: 1, measured_to_total: 1, compared_regions: 1
      } } }, tasks: { project_name: 'example.test' },
    context: analysis({ project_url: 'https://example.test' }) });
  assert.equal(output.source_alignment.tasks.status, 'match');
  assert.equal(output.report_context_v2.period.source_periods.positions.period_from, '2026-10-01');
  assert.deepEqual(output.report_context_v2.availability.final_report_policy.selected_sources, ['positions', 'traffic', 'tasks']);
  const topvisor = table(output, true).tableData[7];
  assert.match(topvisor[0], /2026-10-01 → 2026-10-31/u);
  assert.equal(topvisor.at(-2), '0 → 4');
  assert.equal(finalize(output).chart_data.positions_top.available, true);
});

test('partial and failed Metrica have source-correct warnings and preserve all-failed policy', () => {
  const partialWarning = 'Яндекс Метрика: часть детализации недоступна.';
  const partial = collect({ traffic: { warnings: [partialWarning] } });
  assert.ok(partial.warnings.includes(partialWarning));
  const mixed = collect({ base: { tasks_source_provided: true },
    traffic: { status: 'error', error_code: 'METRICA_API_ERROR', analysis_context: null } });
  assert.equal(mixed.stage, 'final_tasks_context_v2_ready');
  assert.equal(mixed.has_partial_data, true);
  assert.match(mixed.warnings[0], /Яндекс Метрика/u);
  assert.doesNotMatch(JSON.stringify(mixed.warnings), /Google|GSC/u);
  assert.equal(finalize(mixed).status, 'success');
  const failed = collect({ traffic: { status: 'error', source_provided: false, analysis_context: null } });
  assert.equal(failed.error_code, 'ALL_SELECTED_SOURCES_FAILED');
  const state = {};
  const finalized = finalize(failed, state);
  assert.equal(finalized.status, 'error');
  assert.equal(finalized.report_url, null);
  assert.deepEqual(state, {});
});

test('finalization emits Metrica charts with chronological normalized rows, null gaps and real zero', () => {
  const zero = { has_data: true, ...Object.fromEntries(fields.map(field => [field, 0])) };
  const output = collect({ context: analysis({ period_history: [row(zero),
    row({ ...current, has_data: false }, '2026-10-01', '2026-10-31')] }) });
  const state = {};
  const final = finalize(output, state);
  assert.equal(final.chart_data.traffic_provider, 'metrica');
  assert.equal(final.chart_data.metrica_counter_id, '123456');
  assert.deepEqual(final.chart_data.source_metadata, sourceMetadata);
  assert.deepEqual(final.chart_data.gsc_history, []);
  assert.equal(final.chart_data.has_data, true);
  assert.equal(final.chart_data.metrica_history.length, 2);
  const [gap, measured] = final.chart_data.metrica_history;
  assert.equal(gap.has_data, false);
  for (const field of fields) { assert.equal(gap[field], null); assert.equal(measured[field], 0); }
  assert.equal(final.module_results.find(item => item.report_type === 'traffic').traffic_provider, 'metrica');
  assert.equal(state.seo_all_reports_counter, 7);
});

test('an empty Metrica source uses Metrica warning labels and no chart availability', () => {
  const output = collect({ traffic: { status: 'empty' }, context: analysis({ period_history: [row({ has_data: false })] }) });
  const final = finalize(output);
  assert.equal(final.chart_data.has_data, false);
  assert.match(final.warnings.join(' '), /Трафик \/ Яндекс Метрика/u);
  assert.doesNotMatch(final.warnings.join(' '), /Google|GSC/u);
});

test('legacy GSC remains default and tracker-only does not select a hidden Metrica source', () => {
  const output = collect({ base: { traffic_provider: undefined, metrica_counter_id: undefined },
    context: { site_property: 'sc-domain:example.test', summary: { current: { clicks: 0, impressions: 2, ctr: 0, position: 3 } },
      period_history: [row({ has_data: true, clicks: 0, impressions: 2, ctr: 0, position: 3 })] } });
  assert.equal(output.report_context_v2.traffic.traffic_provider, undefined);
  assert.equal(output.report_context_v2.gsc.source_provided, true);
  assert.equal(output.report_context_v2.metrica, undefined);
  assert.match(table(output).tableData[1][0], /Клики Google Search Console/u);
  assert.equal(finalize(output).chart_data.metrica_history, undefined);
  assert.equal(finalize(output).chart_data.gsc_history[0].clicks, 0);
  const tracker = collect({ base: { traffic_source_provided: false, tasks_source_provided: true } });
  assert.equal(tracker.report_context_v2.metrica.source_provided, false);
  assert.deepEqual(tracker.report_context_v2.availability.final_report_policy.selected_sources, ['tasks']);
  assert.deepEqual(table(tracker).tableData, []);
});

test('Metrica zero baseline retains absolute delta without inventing relative percent', () => {
  const prev = { ...previous, visits: 0 };
  const output = collect({ context: analysis({ summary: { current, previous: prev,
    change: { visits: 120, visits_percent: null, bounce_rate_pp: 5 } } }) });
  const summary = table(output);
  assert.match(summary.tableData[1].at(-1), /^\+120 \(рост\)$/u);
  assert.equal(summary.tableDeltaTones[4], 'regression');
  assert.match(summary.tableData[4].at(-1), /^\+5,00 п\.п\. \(рост\)$/u);
});

test('malformed metric values are unavailable and unknown traffic providers are rejected', () => {
  const output = collect({ context: analysis({ summary: { current: { ...current, visits: '', users: false,
    pageviews: 'unknown', bounce_rate: 25 }, previous }, period_history: [] }) });
  const normalized = output.report_context_v2.metrica.summary.current;
  for (const field of ['visits', 'users', 'pageviews', 'bounce_rate']) assert.equal(normalized[field], null);
  assert.throws(() => collect({ base: { traffic_provider: 'other' } }), /TRAFFIC_PROVIDER_INVALID/u);
});
