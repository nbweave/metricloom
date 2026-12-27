import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCodeGsSandbox, createMockDocumentBody } from '../../tools/offline/apps-script-sandbox.mjs';

const docId = 'SYNTHETIC_METRICA_REPORT';
const metricKeys = ['visits', 'users', 'pageviews', 'bounce_rate', 'page_depth', 'avg_visit_duration_seconds'];
const row = (period, overrides = {}) => ({ period_from: `2026-${period}-01`, period_to: `2026-${period}-28`,
  has_data: true, visits: 120, users: 100, pageviews: 200, bounce_rate: 0.25, page_depth: 1.67,
  avg_visit_duration_seconds: 90, ...overrides });

function chartsSandbox() {
  const built = [], insertedTitles = [], insertedImages = [];
  let closed = 0;
  const body = createMockDocumentBody([
    { type: 'PARAGRAPH', text: 'Сводные показатели' }, { type: 'TABLE' },
    { type: 'PARAGRAPH', text: 'ИИ-анализ' }
  ]);
  body.insertParagraph = (_index, title) => {
    if (title) insertedTitles.push(title);
    return { editAsText: () => ({ setBold() {} }), appendInlineImage: blob => {
      insertedImages.push(blob);
      const image = { setWidth: () => image, setHeight: () => image };
      return image;
    } };
  };
  const sandbox = createCodeGsSandbox({ target: 'candidate', documentApp: {
    documentsById: { [docId]: { getBody: () => body, saveAndClose: () => { closed++; } } }
  } });
  sandbox.context.Charts = {
    ColumnType: { STRING: 'STRING', NUMBER: 'NUMBER' }, Position: { NONE: 'NONE' },
    newDataTable() {
      const table = { columns: [], rows: [] };
      const builder = { addColumn(type, label) { table.columns.push({ type, label }); return builder; },
        addRow(values) { table.rows.push(Array.from(values)); return builder; }, build: () => table };
      return builder;
    },
    newLineChart() {
      const result = { options: {} };
      const builder = { setDataTable(value) { result.table = value; return builder; },
        setTitle(value) { result.title = value; return builder; }, setDimensions: () => builder,
        setLegendPosition: () => builder, setOption(key, value) { result.options[key] = value; return builder; },
        build() { built.push(result); return { getAs: () => ({ syntheticChartTitle: result.title }) }; } };
      return builder;
    }
  };
  const insert = chartData => sandbox.call('appendFinalReportCharts_', {
    resultUrl: `https://docs.google.com/document/d/${docId}/edit`, chartData
  });
  return { sandbox, built, insertedTitles, insertedImages, insert, closed: () => closed };
}

describe('Metrica report chart rendering without cloud services', () => {
  it('inserts six source-labelled charts using Metrica units and the existing summary anchor', () => {
    const harness = chartsSandbox();
    const result = harness.insert({ has_data: true, metrica_history: [row('09'), row('10', {
      visits: 150, users: 110, pageviews: 250, bounce_rate: 0.125, page_depth: 2.27, avg_visit_duration_seconds: 105
    })] });
    assert.deepEqual(result, { ok: true, inserted: 6, skipped: false });
    assert.equal(harness.insertedImages.length, 6);
    assert.equal(harness.closed(), 1);
    assert.ok(harness.insertedTitles.every(title => /Яндекс Метрики/.test(title)));
    assert.ok(harness.built.every(chart => !/Google|Search Console|GSC|Клики|Показы|позици/i.test(chart.title)));
    assert.deepEqual(harness.built.map(chart => chart.table.rows.map(values => values[1])), [
      [120, 150], [100, 110], [200, 250], [25, 12.5], [1.67, 2.27], [90, 105]
    ]);
    assert.equal(harness.built[3].table.columns[1].label, 'Отказы, %');
    assert.equal(harness.built[5].table.columns[1].label, 'Секунд');
    assert.deepEqual(harness.sandbox.blockedAttempts, []);
  });

  it('keeps measured zero as a point, missing/failed metrics as gaps and disables interpolation', () => {
    const harness = chartsSandbox();
    const zero = Object.fromEntries(metricKeys.map(key => [key, 0]));
    harness.insert({ has_data: true, metrica_history: [row('07', zero), row('08', { has_data: false }),
      row('09', { ...zero, visits: null, users: null, pageviews: null, bounce_rate: null,
        page_depth: null, avg_visit_duration_seconds: null }), row('10')] });
    assert.equal(harness.built.length, 6);
    for (const chart of harness.built) {
      assert.deepEqual(chart.table.rows.map(values => values[1]).slice(0, 3), [0, null, null]);
      assert.equal(chart.options.interpolateNulls, false);
      assert.equal(chart.options['vAxis.direction'], undefined);
    }
  });

  it('does not invent trends from unavailable rows, aliases or one measured period', () => {
    for (const history of [[row('10')], [row('09', { has_data: false }), row('10')],
      [row('09', { has_data: undefined }), row('10')],
      [{ period_from: '2026-09-01', has_data: true, clicks: 120, impressions: 200 },
        { period_from: '2026-10-01', has_data: true, clicks: 150, impressions: 250 }]]) {
      const harness = chartsSandbox();
      assert.deepEqual(harness.insert({ has_data: true, metrica_history: history }),
        { ok: true, inserted: 0, skipped: true });
      assert.equal(harness.built.length, 0);
    }
  });

  it('treats malformed values and out-of-range bounce ratios as unavailable', () => {
    const harness = chartsSandbox();
    const invalid = { visits: -1, users: Infinity, pageviews: '', bounce_rate: 25,
      page_depth: '1.67', avg_visit_duration_seconds: NaN };
    harness.insert({ has_data: true, metrica_history: [row('08'), row('09', invalid), row('10')] });
    assert.equal(harness.built.length, 6);
    assert.ok(harness.built.every(chart => chart.table.rows[1][1] === null));
  });

  it('preserves existing GSC chart labels, values, rank axis and Topvisor chart insertion', () => {
    const harness = chartsSandbox();
    let topvisorRows;
    harness.sandbox.context.buildTopvisorChartBlob_ = rows => { topvisorRows = rows; return { syntheticTopvisor: true }; };
    const result = harness.insert({ has_data: true, gsc_history: [
      { period_from: '2026-09-01', period_to: '2026-09-30', clicks: 10, impressions: 100, position: 7 },
      { period_from: '2026-10-01', period_to: '2026-10-31', clicks: 0, impressions: 120, position: 5 }],
    positions_top: { available: true, rows: [{ date: '2026-10-31', top10: 50 }] } });
    assert.equal(result.inserted, 4);
    assert.equal(harness.built.length, 3);
    assert.ok(harness.built.every(chart => /Google Search Console/.test(chart.title)));
    assert.deepEqual(harness.built[0].table.rows.map(values => values[1]), [10, 0]);
    assert.equal(harness.built[2].options['vAxis.direction'], -1);
    assert.equal(harness.insertedTitles[3], 'Динамика позиций Topvisor');
    assert.equal(topvisorRows[0].top10, 50);
  });
});
