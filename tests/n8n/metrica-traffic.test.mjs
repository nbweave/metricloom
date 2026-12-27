import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { planMetricaRequests, normalizeMetricaTraffic, buildMetricaWorkbook, buildMetricaTrafficResponse } from '../../src/n8n/metrica-traffic.mjs';

const input = { traffic_provider: 'metrica', metrica_counter_id: '12345', traffic_period_mode: 'explicit',
  traffic_period_from: '2026-11-01', traffic_period_to: '2026-11-24',
  traffic_comparison_from: '2026-10-03', traffic_comparison_to: '2026-10-25',
  traffic_reporting_month: '2026-11', traffic_history_periods: [
    { from: '2026-08-01', to: '2026-08-24', label: 'August' },
    { from: '2026-09-01', to: '2026-09-24', label: 'September' },
    { from: '2026-11-01', to: '2026-11-24', label: 'November' }
  ] };
const ids = ['ym:s:visits', 'ym:s:users', 'ym:s:pageviews', 'ym:s:bounceRate', 'ym:s:pageDepth', 'ym:s:avgVisitDurationSeconds'];
const current = [240, 150, 720, 15.125, 3.125, 63.456];
const previous = [230, 140, 460, 25.125, 2.125, 43.456];
function fixture(changes = {}, requestInput = input) {
  const plan = planMetricaRequests(requestInput);
  const responses = plan.requests.map(request => {
    const values = request.roles.includes('current') ? current : previous;
    const body = request.kind === 'summary' ? { totals: [...values], data: [{ metrics: [...values] }] }
      : { total_rows: 2, data: request.kind === 'daily'
        ? [{ dimensions: [{ name: request.period_from }], metrics: [100, 100, 300, 10, 3, 50] },
          { dimensions: [{ name: request.period_to }], metrics: [140, 100, 420, 20, 3, 60] }]
        : [{ dimensions: [{ id: 'yandex', name: 'Яндекс' }], metrics: [100, 100, 300, 10, 3, 50] },
          { dimensions: [{ id: 'google', name: 'Google' }], metrics: [140, 100, 420, 20, 3, 60] }] };
    return { request_id: request.request_id, body: { query: { metrics: ids }, sampled: false, sample_share: 1, ...body }, ...changes[request.request_id] };
  });
  return { plan, responses, traffic: normalizeMetricaTraffic(plan, responses) };
}
const currentId = 'summary:2026-11-01:2026-11-24';
const previousId = 'summary:2026-10-03:2026-10-25';

test('official request IDs, organic filter, explicit attribution and bounded detail are source correct', () => {
  const plan = planMetricaRequests(input);
  assert.equal(plan.requests.length, 8);
  assert.equal(plan.project_key, 'metrica:12345');
  assert.equal(plan.project_name, 'Яндекс Метрика 12345');
  assert.equal(plan.project_url, '');
  assert.deepEqual(plan.context.history_periods.map(row => row.role), ['history', 'history', 'comparison', 'current']);
  for (const request of plan.requests) {
    assert.equal(request.url, 'https://api-metrika.yandex.net/stat/v1/data');
    assert.equal(request.query.metrics, ids.join(','));
    assert.equal(request.query.filters, "ym:s:cross_device_last_significantTrafficSource=='organic'");
    assert.equal(request.query.attribution, 'cross_device_last_significant');
    assert.equal(request.query.accuracy, 'full');
    assert.equal(request.query.lang, 'ru');
    assert.equal(request.query.timezone, undefined);
    assert.equal(request.query.offset, 1);
    assert.equal(request.query.limit, 100000);
    if (request.kind === 'summary') assert.equal(request.query.dimensions, undefined);
    if (request.kind === 'daily') assert.equal(request.query.dimensions, 'ym:s:date');
    if (request.kind === 'engines') {
      assert.equal(request.query.dimensions, 'ym:s:cross_device_last_significantSourceEngine');
      assert.equal(request.query.include_undefined, true);
    }
  }
});

test('calendar history and independent comparison preserve unequal month day counts', () => {
  const plan = planMetricaRequests({ traffic_provider: 'metrica', metrica_counter_id: '1', traffic_month: '2026-03', traffic_comparison_month: '2026-01', traffic_months_count: 2 });
  assert.equal(plan.current_period_days, 31);
  assert.equal(plan.previous_period_days, 31);
  assert.deepEqual(plan.history_periods.map(period => [period.period_from, period.day_count]), [['2026-01-01', 31], ['2026-02-01', 28], ['2026-03-01', 31]]);
  const february = fixture({}, { traffic_provider: 'metrica', metrica_counter_id: '1', traffic_month: '2026-02' }).traffic;
  assert.equal(february.current_period_days, 28);
  assert.equal(february.previous_period_days, 31);
  assert.equal(february.traffic_comparison.adjusted_by_days.previous_visits_adjusted, 230 / 31 * 28);
});

test('period validation enforces bounds, real dates, independent earlier comparison and labels', () => {
  for (const change of [ { metrica_counter_id: '0' }, { metrica_counter_id: 12345 }, { metrica_counter_id: '1e3' },
    { metrica_counter_id: '123&ids=2' }, { traffic_provider: 'gsc' }, { traffic_period_mode: 'unknown' },
    { traffic_period_to: '2026-11-31' }, { traffic_comparison_to: '2026-11-01' },
    { traffic_period_from: '2025-01-01' }, { traffic_reporting_month: '' },
    { traffic_history_periods: [{ from: '2026-08-01', to: '2026-08-24', label: 'bad\nlabel' }] },
    { traffic_history_periods: [{ from: '2026-08-01', to: '2026-09-24' }, { from: '2026-09-01', to: '2026-09-24' }] } ]) {
    assert.throws(() => planMetricaRequests({ ...input, ...change }));
  }
  assert.throws(() => planMetricaRequests({ traffic_provider: 'metrica', metrica_counter_id: '1', traffic_month: '2026-11', traffic_months_count: 121 }));
  const raw = { ...input, traffic_history_periods: undefined, traffic_history_periods_json: JSON.stringify(input.traffic_history_periods) };
  assert.deepEqual(planMetricaRequests(raw).history_periods, planMetricaRequests(input).history_periods);
});

test('authoritative totals preserve unique visitors, rate precision and independent period history', () => {
  const { traffic } = fixture();
  assert.equal(traffic.summary.current.visits, 240);
  assert.equal(traffic.summary.current.users, 150);
  assert.equal(traffic.daily_current.reduce((sum, day) => sum + day.users, 0), 200);
  assert.equal(traffic.search_engines_current.reduce((sum, engine) => sum + engine.users, 0), 200);
  assert.equal(traffic.search_engines_current[0].engine_id, 'yandex');
  assert.equal(traffic.summary.current.bounce_rate, 0.15125);
  assert.equal(traffic.summary.current.page_depth, 3.125);
  assert.equal(traffic.summary.current.avg_visit_duration_seconds, 63.456);
  assert.ok(Math.abs(traffic.summary.change.bounce_rate_pp + 10) < 1e-10);
  assert.equal(traffic.traffic_comparison.adjusted_by_days.previous_visits_adjusted, 240);
  assert.equal(traffic.traffic_comparison.adjusted_by_days.change, 0);
  assert.deepEqual(traffic.period_history.map(row => row.label || row.role), ['August', 'September', 'comparison', 'November']);
  assert.ok(traffic.period_history.every(row => row.has_data));
});

test('query.metrics reordering is honored and normalization divides bounce percentage once', () => {
  const { plan, responses } = fixture();
  const response = responses.find(row => row.request_id === currentId);
  response.body.query.metrics = [...ids].reverse();
  response.body.totals.reverse();
  const traffic = normalizeMetricaTraffic(plan, responses);
  assert.equal(traffic.summary.current.visits, 240);
  assert.equal(traffic.summary.current.bounce_rate, 0.15125);
});

test('normalized planning can run again with independently overlapping comparison and preserves labels', () => {
  const raw = { ...input, traffic_comparison_from: '2026-09-04', traffic_comparison_to: '2026-09-20' };
  const plan = planMetricaRequests(raw);
  const replanned = planMetricaRequests({ ...raw, ...plan.context });
  assert.deepEqual(replanned.context, plan.context);
  const labeled = { ...input, traffic_history_periods: [...input.traffic_history_periods,
    { from: input.traffic_comparison_from, to: input.traffic_comparison_to, label: 'Selected comparison' }] };
  const first = planMetricaRequests(labeled);
  assert.deepEqual(planMetricaRequests(first.context).context, first.context);
  assert.equal(first.history_periods.find(period => period.role === 'comparison').label, 'Selected comparison');
  const maximum = planMetricaRequests({ traffic_provider: 'metrica', metrica_counter_id: '1', traffic_month: '2026-11',
    traffic_months_count: 120, traffic_comparison_month: '2010-11' });
  assert.equal(maximum.history_periods.length, 121);
  assert.deepEqual(planMetricaRequests(maximum.context).context, maximum.context);
});

test('measured zero is available, zero baseline keeps absolute delta and null relative changes', () => {
  const zero = { body: { query: { metrics: ids }, totals: [0, 0, 0, 0, 0, 0], data: [] } };
  const { traffic } = fixture({ [previousId]: zero });
  assert.equal(traffic.summary.previous.has_data, true);
  assert.equal(traffic.summary.previous.users, 0);
  assert.equal(traffic.summary.change.users, 150);
  assert.equal(traffic.summary.change.users_percent, null);
  assert.equal(traffic.traffic_comparison.adjusted_by_days.change_percent, null);
  const emptyCurrent = fixture({ [currentId]: zero }).traffic;
  assert.equal(emptyCurrent.status, 'success');
  assert.equal(emptyCurrent.summary.current.visits, 0);
});

test('empty, missing, malformed, unauthorized and failed windows never become measured zeros', () => {
  const empty = fixture({ [currentId]: { body: { totals: [], data: [] } } }).traffic;
  assert.equal(empty.status, 'empty');
  assert.equal(empty.summary.current.has_data, false);
  assert.equal(empty.summary.current.visits, null);
  for (const failure of [{ body: {} }, { body: { totals: [1, null, 2, 3, 4, 5] } },
    { body: { totals: [1, 2, 3, 101, 4, 5] } }, { statusCode: 401, body: { errors: [{ error_type: 'unauthorized' }] } },
    { statusCode: 302, body: { query: { metrics: ids }, totals: current } },
    { error: { message: 'failure' } }]) {
    const { traffic } = fixture({ [currentId]: failure });
    assert.equal(traffic.status, 'error');
    assert.equal(traffic.summary.current.users, null);
    assert.equal(traffic.summary.change.visits, null);
    assert.ok(traffic.warnings.length > 0);
  }
  const { plan, responses } = fixture();
  const missing = normalizeMetricaTraffic(plan, responses.filter(row => row.request_id !== currentId));
  assert.equal(missing.status, 'error');
  assert.equal(missing.summary.current.visits, null);
});

test('conflicting duplicate summary responses are unavailable and never silently replace totals', () => {
  const { plan, responses } = fixture();
  const traffic = normalizeMetricaTraffic(plan, [...responses, { request_id: currentId,
    body: { query: { metrics: ids }, totals: [999, 900, 2000, 50, 2, 120] } }]);
  assert.equal(traffic.summary.current.has_data, false);
  assert.equal(traffic.summary.current.visits, null);
  assert.equal(traffic.status, 'error');
});

test('previous failure leaves successful current data intact and comparison blank', () => {
  const { traffic } = fixture({ [previousId]: { statusCode: 503, body: { errors: [{ error_type: 'backend_error' }] } } });
  assert.equal(traffic.status, 'success');
  assert.equal(traffic.summary.current.visits, 240);
  assert.equal(traffic.summary.previous.visits, null);
  assert.equal(traffic.summary.change.visits, null);
  assert.equal(traffic.traffic_comparison.adjusted_by_days.change, null);
  const workbook = buildMetricaWorkbook(traffic);
  assert.equal(workbook.write_body.data[0].values[7][2], '');
  assert.equal(workbook.write_body.data[0].values[7][3], '');
});

test('sampling, privacy, lag and incomplete bounded details remain visible without corrupting totals', () => {
  const { plan, responses } = fixture();
  Object.assign(responses.find(row => row.request_id === currentId).body, { sampled: true, sample_share: 0.25, sample_size: 1000, sample_space: 4000, data_lag: 20, contains_sensitive_data: true });
  const detail = responses.find(row => row.request_id.startsWith('engines:2026-11'));
  Object.assign(detail.body, { total_rows: 20, total_rows_rounded: true });
  const traffic = normalizeMetricaTraffic(plan, responses);
  assert.equal(traffic.summary.current.users, 150);
  assert.match(traffic.warnings.join(' '), /семплированные/);
  assert.match(traffic.warnings.join(' '), /неполная детализация/);
  assert.match(traffic.warnings.join(' '), /чувствительных/);
  assert.match(traffic.warnings.join(' '), /задержке/);
  assert.equal(traffic.source_metadata.requests.find(row => row.request_id === currentId).sample_share, 0.25);
  const coverage = traffic.source_metadata.coverage.find(row => row.request_id === detail.request_id);
  assert.equal(coverage.detail_complete, false);
  assert.equal(coverage.returned_rows, 2);
  assert.equal(coverage.total_rows, 20);
});

test('multiple detail pages can be combined with completeness measured against collected rows', () => {
  const { plan, responses } = fixture();
  const page = responses.find(row => row.request_id.startsWith('engines:2026-11'));
  const second = structuredClone(page);
  page.body.data = page.body.data.slice(0, 1);
  second.body.data = second.body.data.slice(1);
  const traffic = normalizeMetricaTraffic(plan, [...responses, second]);
  assert.equal(traffic.search_engines_current.length, 2);
  assert.ok(!traffic.warnings.some(warning => /неполная детализация/.test(warning)));
  assert.equal(traffic.source_metadata.coverage.find(row => row.request_id === page.request_id).detail_complete, true);
});

test('replayed detail pages deduplicate dimensions and do not conceal missing rows or an earlier page error', () => {
  const { plan, responses } = fixture();
  const page = responses.find(row => row.request_id.startsWith('daily:2026-11'));
  page.body.total_rows = 3;
  const traffic = normalizeMetricaTraffic(plan, [...responses,
    { request_id: page.request_id, statusCode: 503, body: { message: 'Backend error' } }, structuredClone(page)]);
  assert.equal(traffic.daily_current.length, 2);
  assert.equal(new Set(traffic.daily_current.map(row => row.date)).size, 2);
  assert.ok(traffic.warnings.some(warning => warning.includes(page.request_id) && /ошибка API/.test(warning)));
  assert.ok(traffic.warnings.some(warning => warning.includes(page.request_id) && /неполная/.test(warning)));
  assert.equal(traffic.source_metadata.coverage.find(row => row.request_id === page.request_id).detail_complete, false);
});

test('alternative bytime daily shape preserves buckets while using independent totals', () => {
  const { plan, responses } = fixture();
  const page = responses.find(row => row.request_id.startsWith('daily:2026-11'));
  page.body = { query: { metrics: ids }, time_intervals: [['2026-11-01', '2026-11-01'], ['2026-11-24', '2026-11-24']],
    data: [{ metrics: [[100, 140], [100, 100], [300, 420], [10, 20], [3, 3], [50, 60]] }] };
  const traffic = normalizeMetricaTraffic(plan, responses);
  assert.equal(traffic.daily[1].date, '2026-11-24');
  assert.equal(traffic.daily[1].bounce_rate, 0.2);
  assert.equal(traffic.summary.current.users, 150);
});

test('workbook writes exact raw values with source-specific tabs, metric formats and directional tones', () => {
  const { traffic } = fixture();
  const workbook = buildMetricaWorkbook(traffic);
  assert.equal(workbook.write_body.valueInputOption, 'RAW');
  assert.deepEqual(workbook.sheet_specs.map(spec => spec.title), ['Итоги', 'История трафика', 'По дням', 'Поисковые системы', 'Пояснение по отчету']);
  const rows = workbook.write_body.data[0].values;
  assert.deepEqual(rows[7].slice(0, 4), ['Визиты', 240, 230, 10]);
  assert.equal(rows[10][1], 0.15125);
  assert.equal(rows[11][1], 3.125);
  assert.equal(rows[12][1], 63.456);
  assert.match(workbook.write_body.data[1].values[0][1], /August/);
  const numberFormats = workbook.format_body.requests.filter(row => row.repeatCell?.cell.userEnteredFormat.numberFormat).map(row => row.repeatCell);
  assert.ok(numberFormats.some(row => row.range.sheetId === 0 && row.range.startRowIndex === 10 && row.range.startColumnIndex === 1 && row.cell.userEnteredFormat.numberFormat.type === 'PERCENT'));
  assert.ok(numberFormats.some(row => row.range.sheetId === 0 && row.range.startRowIndex === 10 && row.range.startColumnIndex === 3 && /п.п./.test(row.cell.userEnteredFormat.numberFormat.pattern)));
  const conditional = workbook.format_body.requests.filter(row => row.addConditionalFormatRule).map(row => row.addConditionalFormatRule.rule);
  const bouncePositive = conditional.find(row => row.ranges[0].startRowIndex === 10 && row.booleanRule.condition.type === 'NUMBER_GREATER');
  const bounceNegative = conditional.find(row => row.ranges[0].startRowIndex === 10 && row.booleanRule.condition.type === 'NUMBER_LESS');
  assert.ok(bouncePositive.booleanRule.format.textFormat.foregroundColor.red > bouncePositive.booleanRule.format.textFormat.foregroundColor.green);
  assert.ok(bounceNegative.booleanRule.format.textFormat.foregroundColor.green > bounceNegative.booleanRule.format.textFormat.foregroundColor.red);
  assert.ok(bouncePositive.booleanRule.format.backgroundColor.red > bouncePositive.booleanRule.format.backgroundColor.green);
  assert.ok(bounceNegative.booleanRule.format.backgroundColor.green > bounceNegative.booleanRule.format.backgroundColor.red);
  assert.ok(conditional.every(row => row.booleanRule.condition.type !== 'NUMBER_EQ'));
  assert.ok(!JSON.stringify(workbook).match(/clicks|impressions|ctr|average_rank|GSC|Google Search Console/));
});

test('actual created sheet IDs map every native format request and preserve write ranges', () => {
  const { traffic } = fixture();
  const initial = buildMetricaWorkbook(traffic);
  const sheets = initial.create_body.sheets.map((sheet, index) => ({ properties: { title: sheet.properties.title, sheetId: 20 + index } }));
  const formatted = buildMetricaWorkbook(traffic, { spreadsheetId: 'synthetic', sheets });
  assert.equal(formatted.spreadsheet_id, 'synthetic');
  assert.deepEqual(formatted.write_body, initial.write_body);
  for (const request of formatted.format_body.requests) {
    const id = request.repeatCell?.range?.sheetId ?? request.updateSheetProperties?.properties?.sheetId ?? request.updateDimensionProperties?.range?.sheetId ?? request.addConditionalFormatRule?.rule.ranges[0].sheetId;
    assert.ok(id >= 20 && id <= 24);
  }
});

test('counter metadata provides only known site/timezone and response preserves generic storage plus correct AI context', () => {
  const { plan, responses } = fixture();
  const traffic = normalizeMetricaTraffic(plan, responses, { counter: { name: 'Known project', site2: { site: 'https://example.invalid' }, time_zone_name: 'Europe/Moscow' } });
  assert.equal(traffic.project_name, 'Known project');
  assert.equal(traffic.project_url, 'https://example.invalid');
  assert.equal(traffic.source_metadata.counter_timezone, 'Europe/Moscow');
  assert.ok(!traffic.warnings.some(warning => /часовой пояс счётчика не подтверждён/.test(warning)));
  assert.ok(fixture().traffic.warnings.some(warning => /часовой пояс счётчика не подтверждён/.test(warning)));
  const result = buildMetricaTrafficResponse(traffic, { spreadsheet_id: 'synthetic' }, { storage: { month_folder_name: '2026-11', project_folder_id: 'project' }, run_module_ai: true, module_ai_status: 'created', warnings: ['runtime warning'] });
  assert.equal(result.storage_month_folder, '2026-11');
  assert.equal(result.storage_project_folder_id, 'project');
  assert.equal(result.module_ai_status, 'created');
  assert.equal(result.result_url, result.report_url);
  assert.equal(result.source_provided, true);
  assert.equal(result.analysis_context.traffic_provider, 'metrica');
  assert.equal(result.analysis_context.summary.current.users, 150);
  assert.equal(result.analysis_context.period_history.length, 4);
  assert.equal(result.analysis_context.daily.length, 2);
  assert.ok(!JSON.stringify(result).match(/site_property|clicks|impressions|gsc_mode|ctr|GSC/));
  assert.throws(() => buildMetricaTrafficResponse(traffic), /spreadsheet_id/);
});

test('module is independently bundleable for n8n Code runtime without imports or network', () => {
  const source = readFileSync(new URL('../../src/n8n/metrica-traffic.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
  const result = runInNewContext(source + '\nplanMetricaRequests(input);', { input }, { timeout: 1000 });
  assert.equal(result.traffic_provider, 'metrica');
  assert.equal(result.requests[0].query.attribution, 'cross_device_last_significant');
});
