import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import {
  createCodeGsSandbox, createSidebarSandbox, parseSidebarHtmlSnapshot
} from '../../tools/offline/apps-script-sandbox.mjs';

const property = 'sc-domain:periods.example.test';
const tracker = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER/edit';
const explicitKeys = ['traffic_period_mode', 'traffic_period_from', 'traffic_period_to',
  'traffic_comparison_from', 'traffic_comparison_to', 'traffic_history_periods', 'traffic_reporting_month'];
const current = { from: '2026-09-15', to: '2026-10-14', label: 'Operator current label' };
const comparison = { from: '2026-08-15', to: '2026-09-14', label: 'Operator comparison label' };
function request(overrides = {}) {
  return {
    report_type: 'traffic', gsc_property: property, traffic_period_mode: 'explicit',
    traffic_period_from: current.from, traffic_period_to: current.to,
    traffic_comparison_from: comparison.from, traffic_comparison_to: comparison.to,
    traffic_history_periods: [{ ...comparison }, { ...current }],
    traffic_reporting_month: '2026-11', period_from: current.from, period_to: current.to,
    ...overrides
  };
}
function panel({ initialize = false } = {}) {
  const submitted = [];
  const sandbox = createSidebarSandbox({ target: 'candidate', rpcHandlers: {
    getTopvisorProjects: () => ({ projects: [] }),
    getGscProperties: () => ({ properties: [{ siteProperty: property }] }),
    getGscAvailableDates: () => ({ dates: [] }),
    getSeoProjectProfiles: () => ({ profiles: [] }),
    getReportCalendarMarks: () => ({ periods: [], boundaryDates: [], count: 0 }),
    runSeoReport(data) {
      submitted.push(JSON.parse(JSON.stringify(data)));
      return { status: 'success', message: 'Synthetic complete', warnings: [] };
    }
  } });
  if (initialize) {
    sandbox.dispatchDOMContentLoaded();
    sandbox.getElement('reportType').value = 'traffic';
    dispatchInlineEvent(sandbox, 'reportType', 'onchange');
    sandbox.call('selectGscPropertyFromSearch', property);
    return { sandbox, submitted };
  }
  vm.runInContext(`gscPropertyCatalog.set('${property}', {siteProperty:'${property}'});
    projectCatalog.set('tv1:101', {name:'Synthetic Topvisor'});
    selectedPositionFrom='2026-06-04'; selectedPositionTo='2026-07-03';
    positionPreflightState='ready'; positionPreflightResult={requiresUserAction:false};`, sandbox.context);
  sandbox.getElement('reportType').value = 'traffic';
  sandbox.getElement('gscProperty').value = property;
  return { sandbox, submitted };
}
// Use the same handlers wired to the ordinary form controls in the source HTML.
const sidebarPath = new URL('../../src/apps-script/Sidebar.html', import.meta.url);
const sidebarElements = parseSidebarHtmlSnapshot(readFileSync(sidebarPath, 'utf8')).elementSpecs;
function dispatchInlineEvent(sandbox, id, event = 'onclick') {
  const element = sandbox.getElement(id);
  assert.equal(element.disabled, false, id);
  const handler = sidebarElements.find(item => item.attrs.id === id)?.attrs[event];
  assert.ok(handler, `Expected ${event} on #${id}`);
  vm.runInContext(handler, sandbox.context);
}
function fillExplicit(sandbox, includeHistory = true) {
  sandbox.getElement('gscPeriodMode').value = 'explicit';
  sandbox.getElement('gscExplicitFrom').value = current.from;
  sandbox.getElement('gscExplicitTo').value = current.to;
  sandbox.getElement('gscExplicitComparisonFrom').value = comparison.from;
  sandbox.getElement('gscExplicitComparisonTo').value = comparison.to;
  if (includeHistory) {
    addHistoryRow(sandbox, comparison);
    addHistoryRow(sandbox, current);
  }
  sandbox.call('changeGscPeriodMode');
}
// Read and edit the actual dynamic input nodes made by the Sidebar source.
function historyRows(sandbox) {
  return sandbox.getElement('gscExplicitHistoryRows').children.map(element => {
    const inputs = element.children.filter(child => child.tagName === 'INPUT');
    return { element, from: inputs[0], to: inputs[1], label: inputs[2],
      heading: element.children.find(child => child.tagName === 'LEGEND'),
      remove: element.children.find(child => child.tagName === 'BUTTON') };
  });
}
function addHistoryRow(sandbox, period = {}) {
  sandbox.call('addGscHistoryPeriod');
  const row = historyRows(sandbox).at(-1);
  row.from.value = period.from || '';
  row.to.value = period.to || '';
  row.label.value = period.label || '';
  row.to.oninput();
  return row;
}
function expectCode(fn, errorCode) {
  assert.throws(fn, error => error.errorCode === errorCode,
    `Expected errorCode ${errorCode}`);
}

describe('Explicit GSC windows: actual server and Sidebar validation', () => {
  const cases = [
    ['mode whitespace', { traffic_period_mode: ' explicit ' }, 'TRAFFIC_PERIOD_MODE_INVALID'],
    ['unknown mode', { traffic_period_mode: 'automatic' }, 'TRAFFIC_PERIOD_MODE_INVALID'],
    ['missing current start', { traffic_period_from: undefined }, 'TRAFFIC_PERIOD_REQUIRED'],
    ['missing current end', { traffic_period_to: '' }, 'TRAFFIC_PERIOD_REQUIRED'],
    ['invalid current date', { traffic_period_from: '2026-02-30' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['non leap 1900', { traffic_period_from: '1900-02-29' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['year below range', { traffic_period_from: '0999-12-31' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['year above range', { traffic_period_to: '10000-01-01' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['date format', { traffic_period_from: '2026-9-15' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['date with spaces', { traffic_period_from: ' 2026-09-15' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['date with timestamp', { traffic_period_from: '2026-09-15T00:00:00Z' }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['date type', { traffic_period_from: 20260915 }, 'TRAFFIC_PERIOD_FORMAT_INVALID'],
    ['current over 366 days', { traffic_period_from: '2024-01-01', traffic_period_to: '2025-01-01' }, 'TRAFFIC_PERIOD_TOO_LONG'],
    ['comparison over 366 days', { traffic_comparison_from: '2024-01-01', traffic_comparison_to: '2025-01-01' }, 'TRAFFIC_COMPARISON_TOO_LONG'],
    ['history over 366 days', { traffic_history_periods: [{ from: '2024-01-01', to: '2025-01-01' }, { ...current }] }, 'TRAFFIC_HISTORY_PERIOD_TOO_LONG'],
    ['current reversed', { traffic_period_from: '2026-10-15' }, 'TRAFFIC_PERIOD_RANGE_INVALID'],
    ['missing comparison start', { traffic_comparison_from: '' }, 'TRAFFIC_COMPARISON_REQUIRED'],
    ['missing comparison end', { traffic_comparison_to: null }, 'TRAFFIC_COMPARISON_REQUIRED'],
    ['comparison invalid', { traffic_comparison_to: '2026-09-31' }, 'TRAFFIC_COMPARISON_FORMAT_INVALID'],
    ['comparison reversed', { traffic_comparison_from: '2026-09-15' }, 'TRAFFIC_COMPARISON_RANGE_INVALID'],
    ['comparison touches current', { traffic_comparison_to: '2026-09-15' }, 'TRAFFIC_COMPARISON_NOT_EARLIER'],
    ['comparison after current', { traffic_comparison_to: '2026-10-31' }, 'TRAFFIC_COMPARISON_NOT_EARLIER'],
    ['history string', { traffic_history_periods: '[]' }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history object', { traffic_history_periods: {} }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history over cap', { traffic_history_periods: Array.from({ length: 121 }, () => ({ ...current })) }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history sparse array', { traffic_history_periods: new Array(1) }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history null item', { traffic_history_periods: [null] }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history array item', { traffic_history_periods: [[]] }, 'TRAFFIC_HISTORY_PERIODS_INVALID'],
    ['history start missing', { traffic_history_periods: [{ to: current.to }] }, 'TRAFFIC_HISTORY_PERIOD_REQUIRED'],
    ['history date invalid', { traffic_history_periods: [{ from: '2026-09-31', to: current.to }] }, 'TRAFFIC_HISTORY_PERIOD_FORMAT_INVALID'],
    ['history reversed', { traffic_history_periods: [{ from: current.to, to: current.from }] }, 'TRAFFIC_HISTORY_PERIOD_RANGE_INVALID'],
    ['history overlap', { traffic_history_periods: [{ from: '2026-09-01', to: current.from }, { ...current }] }, 'TRAFFIC_HISTORY_ORDER_INVALID'],
    ['history later than current', { traffic_history_periods: [{ from: '2026-10-15', to: '2026-10-16' }] }, 'TRAFFIC_HISTORY_ORDER_INVALID'],
    ['history overlapping automatic current', { traffic_history_periods: [{ from: '2026-09-16', to: current.to }] }, 'TRAFFIC_HISTORY_ORDER_INVALID'],
    ['label type', { traffic_history_periods: [{ ...current, label: 3 }] }, 'TRAFFIC_HISTORY_LABEL_INVALID'],
    ['label too long', { traffic_history_periods: [{ ...current, label: 'a'.repeat(121) }] }, 'TRAFFIC_HISTORY_LABEL_INVALID'],
    ['label controls', { traffic_history_periods: [{ ...current, label: 'bad\nlabel' }] }, 'TRAFFIC_HISTORY_LABEL_INVALID'],
    ['invalid label on a duplicate', { traffic_history_periods: [{ ...current }, { ...current, label: 3 }] }, 'TRAFFIC_HISTORY_LABEL_INVALID'],
    ['conflicting labels on duplicates', { traffic_history_periods: [{ ...current }, { ...current, label: 'Conflicting' }] }, 'TRAFFIC_HISTORY_LABEL_CONFLICT'],
    ['reporting month invalid', { traffic_reporting_month: '2026-13' }, 'TRAFFIC_REPORTING_MONTH_INVALID'],
    ['reporting month year below range', { traffic_reporting_month: '0999-12' }, 'TRAFFIC_REPORTING_MONTH_INVALID'],
    ['reporting month type', { traffic_reporting_month: 202611 }, 'TRAFFIC_REPORTING_MONTH_INVALID']
  ];
  for (const [label, overrides, code] of cases) {
    it(`rejects ${label} with a specific error before any cloud access`, () => {
      const server = createCodeGsSandbox({ target: 'candidate' });
      const { sandbox } = panel();
      const data = request(overrides);
      expectCode(() => server.call('validateFormData_', data), code);
      expectCode(() => server.call('buildPayload_', data), code);
      expectCode(() => server.call('runSeoReport', data), code);
      expectCode(() => sandbox.call('validateReportRequest', data), code);
      assert.deepEqual(server.blockedAttempts, []);
      assert.deepEqual(sandbox.blockedAttempts, []);
    });
  }
  it('preserves exact windows, labels and compatibility with an explicit legacy folder month', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    const data = request({ traffic_month: 'stale', traffic_months_count: -5 });
    assert.equal(server.call('validateFormData_', data), true);
    sandbox.call('validateReportRequest', data);
    const payload = server.call('buildPayload_', data);
    for (const key of explicitKeys) assert.deepEqual(payload[key], data[key]);
    assert.equal(payload.period_from, current.from);
    assert.equal(payload.period_to, current.to);
    assert.equal(payload.traffic_month, null);
    assert.equal(payload.traffic_comparison_month, null);
    assert.equal(payload.traffic_months_count, null);
    assert.equal(payload.month, null);
  });
  it('derives the folder month and adds current to absent, empty or unordered history at the request boundary', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    const currentDates = { from: current.from, to: current.to };
    const comparisonDates = { from: comparison.from, to: comparison.to };
    for (const [history, expectedHistory] of [
      [undefined, [currentDates]],
      [null, [currentDates]],
      [[], [currentDates]],
      [[comparison], [comparison, currentDates]],
      [[currentDates, comparisonDates, current, comparison, current], [comparison, current]]
    ]) {
      for (const month of [undefined, null, '']) {
        const data = request({ traffic_reporting_month: month, traffic_history_periods: history });
        const normalized = sandbox.call('validateReportRequest', data);
        const payload = server.call('buildPayload_', data);
        assert.equal(server.call('validateFormData_', data), true);
        assert.deepEqual(normalized.historyPeriods, expectedHistory);
        assert.deepEqual(payload.traffic_history_periods, expectedHistory);
        assert.equal(normalized.reportingMonth, '2026-10');
        assert.equal(payload.traffic_reporting_month, '2026-10');
        assert.equal(payload.traffic_period_from, current.from);
        assert.equal(payload.traffic_period_to, current.to);
        assert.equal(payload.traffic_comparison_from, comparison.from);
        assert.equal(payload.traffic_comparison_to, comparison.to);
      }
    }
  });
  it('counts the automatic current period against the existing normalized history limit', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    const earlier = Array.from({ length: 120 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10);
      return { from: date, to: date };
    });
    const data = request({ traffic_history_periods: earlier });
    expectCode(() => sandbox.call('validateReportRequest', data), 'TRAFFIC_HISTORY_PERIODS_INVALID');
    expectCode(() => server.call('buildPayload_', data), 'TRAFFIC_HISTORY_PERIODS_INVALID');
    const withinLimit = { ...data, traffic_history_periods: earlier.slice(1) };
    assert.equal(sandbox.call('validateReportRequest', withinLimit).historyPeriods.length, 120);
    assert.equal(server.call('buildPayload_', withinLimit).traffic_history_periods.length, 120);
  });
  it('accepts one-day leap windows and independent comparison outside history, including year 1000', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    for (const [from, to, earlier] of [
      ['2000-02-29', '2000-02-29', '2000-02-28'],
      ['1000-01-02', '1000-01-02', '1000-01-01'],
      ['9999-12-31', '9999-12-31', '9999-12-30']
    ]) {
      const data = request({ traffic_period_from: from, traffic_period_to: to,
        period_from: from, period_to: to, traffic_comparison_from: earlier,
        traffic_comparison_to: earlier, traffic_history_periods: [{ from, to, label: '' }],
        traffic_reporting_month: '1000-01' });
      assert.equal(server.call('validateFormData_', data), true);
      sandbox.call('validateReportRequest', data);
      assert.deepEqual(server.call('buildPayload_', data).traffic_history_periods, data.traffic_history_periods);
    }
  });
  it('accepts all explicit window roles at the inclusive UTC limit of 366 days', () => {
    const history = [{ from: '2020-01-01', to: '2020-12-31' },
      { from: '2024-01-01', to: '2024-12-31' }];
    const data = request({ traffic_period_from: '2024-01-01', traffic_period_to: '2024-12-31',
      period_from: '2024-01-01', period_to: '2024-12-31', traffic_comparison_from: '2022-01-01',
      traffic_comparison_to: '2023-01-01', traffic_history_periods: history });
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    assert.equal(server.call('validateFormData_', data), true);
    sandbox.call('validateReportRequest', data);
    const payload = server.call('buildPayload_', data);
    assert.equal(payload.traffic_period_from, '2024-01-01');
    assert.equal(payload.traffic_period_to, '2024-12-31');
    assert.deepEqual(payload.traffic_history_periods, history);
  });
  it('accepts 120 chronological windows with gaps and preserves display-only labels', () => {
    const history = Array.from({ length: 120 }, (_, index) => {
      const year = 1800 + index;
      return { from: `${year}-01-01`, to: `${year}-01-02`, label: 'z'.repeat(120) };
    });
    const last = history.at(-1);
    const data = request({ traffic_period_from: last.from, traffic_period_to: last.to,
      period_from: last.from, period_to: last.to, traffic_comparison_from: '1700-01-01',
      traffic_comparison_to: '1700-01-02', traffic_history_periods: history });
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    assert.equal(server.call('validateFormData_', data), true);
    sandbox.call('validateReportRequest', data);
    assert.deepEqual(server.call('buildPayload_', data).traffic_history_periods, history);
  });
});

describe('Explicit GSC source independence and calendar compatibility', () => {
  it('preserves calendar payload bytes for absent/blank/calendar mode and ignores stale custom fields', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const legacy = { report_type: 'traffic', gsc_property: property, traffic_month: '2026-09',
      traffic_months_count: 3, traffic_comparison_month: '2026-06' };
    const expected = JSON.stringify(server.call('buildPayload_', legacy));
    for (const mode of [undefined, null, '', 'calendar']) {
      const data = { ...request(), ...legacy, traffic_period_mode: mode,
        traffic_history_periods: 'invalid stale JSON', traffic_reporting_month: 'invalid' };
      assert.equal(server.call('validateFormData_', data), true);
      const payload = server.call('buildPayload_', data);
      assert.equal(JSON.stringify(payload), expected);
      for (const key of explicitKeys) assert.equal(Object.hasOwn(payload, key), false);
    }
  });
  it('ignores malformed custom fields when GSC is unselected', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    for (const data of [
      { report_type: 'positions', project_key: 'tv1:101', period_from: '2026-01-01', period_to: '2026-01-02' },
      { report_type: 'tasks', task_sheet_url: tracker, month: '2026-08' }
    ]) {
      const stale = { ...request(), ...data, gsc_property: '', traffic_period_mode: 'bad',
        traffic_history_periods: null };
      assert.equal(server.call('validateFormData_', stale), true);
      const payload = server.call('buildPayload_', stale);
      for (const key of explicitKeys) assert.equal(Object.hasOwn(payload, key), false);
    }
  });
  it('keeps Topvisor general dates, custom GSC dates, and Tracker month independent across four GSC task subsets', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    for (const topvisor of [false, true]) for (const hasTracker of [false, true]) {
      const data = request({ report_type: 'tasks', project_key: topvisor ? 'tv1:101' : '',
        task_sheet_url: hasTracker ? tracker : '', month: hasTracker ? '2026-05' : '',
        period_from: topvisor ? '2026-06-04' : current.from,
        period_to: topvisor ? '2026-07-03' : current.to,
        position_date_overrides: { 'region:1': { date_from: '2026-06-05' } } });
      assert.equal(server.call('validateFormData_', data), true);
      const { sandbox } = panel();
      sandbox.call('validateReportRequest', data);
      const payload = server.call('buildPayload_', data);
      assert.equal(payload.period_from, data.period_from);
      assert.equal(payload.period_to, data.period_to);
      assert.equal(payload.traffic_period_from, current.from);
      assert.equal(payload.traffic_period_to, current.to);
      assert.equal(payload.month, hasTracker ? '2026-05' : null);
      assert.deepEqual(payload.position_date_overrides, topvisor ? data.position_date_overrides : {});
    }
  });
  it('requires a separately entered Tracker month for custom GSC-only, retaining Topvisor fallback', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const { sandbox } = panel();
    const data = request({ report_type: 'tasks', task_sheet_url: tracker,
      traffic_month: '2026-08', month: '' });
    expectCode(() => server.call('validateFormData_', data), 'MONTH_REQUIRED');
    expectCode(() => server.call('buildPayload_', data), 'MONTH_REQUIRED');
    assert.throws(() => sandbox.call('validateReportRequest', data), /месяц задач/);
    data.project_key = 'tv1:101';
    data.period_from = '2026-06-04';
    data.period_to = '2026-07-03';
    assert.equal(server.call('validateFormData_', data), true);
    sandbox.call('validateReportRequest', data);
    assert.equal(server.call('buildPayload_', data).month, '2026-07');
    assert.equal(server.call('buildPayload_', { ...data, month: '2026-02' }).month, '2026-02');
  });
});

describe('Actual panel manual opt-in, switching and History', () => {
  it('identifies the exact shared day for the reported 15 August–15 September conflict without changing inputs', () => {
    const { sandbox, submitted } = panel({ initialize: true });
    fillExplicit(sandbox, false);
    sandbox.getElement('gscExplicitComparisonTo').value = '2026-09-15';
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    const comparisonError = sandbox.getElement('gscExplicitHistoryFeedback').textContent;
    for (const fragment of ['15.08.2026 - 15.09.2026', '15.09.2026 - 14.10.2026', 'Общая дата: 15.09.2026']) {
      assert.ok(comparisonError.includes(fragment), comparisonError);
    }
    sandbox.getElement('gscExplicitComparisonTo').value = comparison.to;
    const earlier = addHistoryRow(sandbox, { from: '2026-08-15', to: '2026-09-15', label: 'Сохранить подпись' });
    const before = sandbox.call('collectExplicitGscPeriods');
    dispatchInlineEvent(sandbox, 'submitButton');
    assert.equal(submitted.length, 0);
    const message = sandbox.getElement('gscExplicitValidationAlert').textContent;
    for (const fragment of ['15.08.2026 - 15.09.2026', '15.09.2026 - 14.10.2026', 'Общая дата: 15.09.2026']) {
      assert.ok(message.includes(fragment), message);
    }
    assert.deepEqual(sandbox.call('collectExplicitGscPeriods'), before);
    assert.equal(earlier.to.value, '2026-09-15');
    earlier.to.value = '2026-09-14';
    earlier.to.oninput();
    dispatchInlineEvent(sandbox, 'submitButton');
    assert.equal(submitted.length, 1, sandbox.getElement('status').textContent);
    assert.deepEqual(submitted[0].traffic_history_periods, [
      { from: '2026-08-15', to: '2026-09-14', label: 'Сохранить подпись' },
      { from: current.from, to: current.to }
    ]);
  });
  it('names the shared interval when copying into history overlaps an existing row', () => {
    const { sandbox } = panel();
    fillExplicit(sandbox, false);
    addHistoryRow(sandbox, { from: '2026-08-01', to: '2026-08-20', label: 'Ранее' });
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    const message = sandbox.getElement('gscExplicitHistoryFeedback').textContent;
    for (const fragment of ['15.08.2026 - 14.09.2026', '01.08.2026 - 20.08.2026',
      'Общие даты: 15.08.2026 - 20.08.2026']) assert.ok(message.includes(fragment), message);
    assert.equal(historyRows(sandbox).length, 1);
  });
  it('reorders complete edited rows while preserving draft positions, field nodes, labels and focus', () => {
    const { sandbox } = panel();
    fillExplicit(sandbox, false);
    const currentRow = addHistoryRow(sandbox, current);
    const draft = addHistoryRow(sandbox, { from: '2026-06-15', label: 'Неоконченное начало' });
    const earlier = addHistoryRow(sandbox, comparison);
    assert.deepEqual(historyRows(sandbox).map(row => row.element), [earlier.element, draft.element, currentRow.element]);
    assert.equal(draft.to.value, '');
    earlier.from.value = '2026-10-15';
    earlier.to.value = '2026-11-14';
    earlier.to.focus();
    earlier.to.oninput();
    assert.deepEqual(historyRows(sandbox).map(row => row.element), [currentRow.element, draft.element, earlier.element]);
    assert.equal(sandbox.context.document.activeElement, earlier.to);
    assert.deepEqual(historyRows(sandbox).map(row => row.label.value), [current.label, 'Неоконченное начало', comparison.label]);
    assert.equal(draft.from.value, '2026-06-15');
    assert.equal(draft.to.value, '');
    assert.equal(historyRows(sandbox)[2].heading.textContent, 'Период 3');
    assert.equal(historyRows(sandbox)[2].remove.textContent, 'Удалить период 3');
    earlier.to.value = '2026-02-30';
    earlier.to.oninput();
    assert.equal(historyRows(sandbox)[2].element, earlier.element);
    assert.equal(earlier.to.value, '2026-02-30');
  });
  it('starts in calendar mode with empty custom inputs; opt-in exposes manual fields and no values are invented', () => {
    const { sandbox } = panel();
    assert.equal(sandbox.getElement('gscPeriodMode').value, 'calendar');
    sandbox.getElement('gscPeriodMode').value = 'explicit';
    sandbox.call('changeGscPeriodMode');
    assert.equal(sandbox.getElement('gscExplicitPeriodFields').classList.contains('hidden'), false);
    assert.equal(sandbox.getElement('gscCalendarModeFields').classList.contains('hidden'), true);
    for (const id of ['gscExplicitFrom', 'gscExplicitTo', 'gscExplicitComparisonFrom',
      'gscExplicitComparisonTo']) {
      assert.equal(sandbox.getElement(id).value, '');
    }
    assert.equal(sidebarElements.some(item => item.attrs.id === 'gscExplicitReportingMonth'), false);
    assert.match(sandbox.getElement('gscExplicitFolderMonth').textContent, /окончания текущего периода/);
    assert.equal(historyRows(sandbox).length, 0);
    assert.equal(sandbox.getElement('periodFrom').value, '');
    assert.equal(sandbox.getElement('periodTo').value, '');
  });
  it('sorts the 18–17 dates after copying current and comparison, then adding an earlier period', () => {
    const { sandbox, submitted } = panel({ initialize: true });
    const novemberCurrent = { from: '2026-10-18', to: '2026-11-17' };
    const novemberComparison = { from: '2026-09-18', to: '2026-10-17' };
    const older = { from: '2026-08-18', to: '2026-09-17', label: 'Август - сентябрь' };
    sandbox.getElement('gscPeriodMode').value = 'explicit';
    dispatchInlineEvent(sandbox, 'gscPeriodMode', 'onchange');
    function setCurrent({ from, to }) {
      sandbox.getElement('gscExplicitFrom').value = from;
      dispatchInlineEvent(sandbox, 'gscExplicitFrom', 'oninput');
      sandbox.getElement('gscExplicitTo').value = to;
      dispatchInlineEvent(sandbox, 'gscExplicitTo', 'oninput');
    }
    function setComparison({ from, to }) {
      sandbox.getElement('gscExplicitComparisonFrom').value = from;
      sandbox.getElement('gscExplicitComparisonTo').value = to;
    }
    function expectSubmitError(pattern) {
      dispatchInlineEvent(sandbox, 'submitButton');
      assert.equal(submitted.length, 0);
      assert.equal(sandbox.getElement('status').className, 'error');
      const message = sandbox.getElement('status').textContent;
      assert.match(message, pattern);
      assert.equal(sandbox.getElement('gscExplicitValidationAlert').textContent, message);
    }

    setCurrent(novemberComparison);
    setComparison(novemberCurrent);
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent,
      /более поздние даты указаны в текущем периоде/);
    assert.equal(historyRows(sandbox).length, 0);
    expectSubmitError(/более поздние даты указаны в текущем периоде/);

    setCurrent(novemberCurrent);
    assert.match(sandbox.getElement('gscExplicitFolderMonth').textContent, /2026-11/);
    setComparison({ from: '', to: '' });
    expectSubmitError(/Укажите обе даты в разделе "Период сравнения"/);
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /Укажите обе даты/);
    assert.equal(historyRows(sandbox).length, 0);

    setComparison(novemberComparison);
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /Добавлена строка для подписи/);
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /Период сравнения скопирован/);

    dispatchInlineEvent(sandbox, 'gscAddHistoryPeriod');
    const earlierRow = historyRows(sandbox).at(-1);
    earlierRow.from.value = older.from;
    earlierRow.to.value = older.to;
    earlierRow.label.value = older.label;
    earlierRow.to.oninput();
    assert.deepEqual(historyRows(sandbox).map(row => row.from.value),
      [older.from, novemberComparison.from, novemberCurrent.from]);
    const comparisonWithLabel = { ...novemberComparison, label: 'Сентябрь - октябрь' };
    const duplicate = addHistoryRow(sandbox, comparisonWithLabel);
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /уже есть в истории/);
    assert.equal(historyRows(sandbox).length, 4);
    assert.equal(sandbox.getElement('gscExplicitValidationAlert').textContent, '');
    dispatchInlineEvent(sandbox, 'submitButton');
    assert.equal(submitted.length, 1, sandbox.getElement('status').textContent);
    const server = createCodeGsSandbox({ target: 'candidate' });
    assert.equal(server.call('validateFormData_', submitted[0]), true);
    const payload = server.call('buildPayload_', submitted[0]);
    const expected = request({
      period_from: novemberCurrent.from, period_to: novemberCurrent.to,
      traffic_period_from: novemberCurrent.from, traffic_period_to: novemberCurrent.to,
      traffic_comparison_from: novemberComparison.from, traffic_comparison_to: novemberComparison.to,
      traffic_history_periods: [older, comparisonWithLabel, novemberCurrent]
    });
    for (const key of [...explicitKeys, 'period_from', 'period_to']) {
      assert.deepEqual(submitted[0][key], expected[key]);
      assert.deepEqual(payload[key], expected[key]);
    }
    const rowsAfterSubmit = historyRows(sandbox);
    assert.equal(rowsAfterSubmit.length, 4);
    assert.equal(rowsAfterSubmit[0].element, earlierRow.element);
    assert.equal(rowsAfterSubmit[2].element, duplicate.element);
    assert.deepEqual(sandbox.blockedAttempts, []);
  });
  it('keeps the current history label attached when the operator corrects the report dates', () => {
    const { sandbox, submitted } = panel({ initialize: true });
    const initialCurrent = { from: '2026-10-18', to: '2026-11-17' };
    const comparison = { from: '2026-09-18', to: '2026-10-17', label: 'Сравнение' };
    const earlier = { from: '2026-08-18', to: '2026-09-17', label: 'Предыдущий период' };
    sandbox.getElement('gscPeriodMode').value = 'explicit';
    dispatchInlineEvent(sandbox, 'gscPeriodMode', 'onchange');
    sandbox.getElement('gscExplicitFrom').value = initialCurrent.from;
    sandbox.getElement('gscExplicitTo').value = initialCurrent.to;
    dispatchInlineEvent(sandbox, 'gscExplicitTo', 'oninput');
    sandbox.getElement('gscExplicitComparisonFrom').value = comparison.from;
    sandbox.getElement('gscExplicitComparisonTo').value = comparison.to;
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    const [comparisonRow, currentRow] = historyRows(sandbox);
    const earlierRow = addHistoryRow(sandbox, earlier);
    currentRow.label.value = 'Текущий период с исправленными датами';
    comparisonRow.label.value = comparison.label;

    sandbox.getElement('gscExplicitTo').value = '2026-11-18';
    dispatchInlineEvent(sandbox, 'gscExplicitTo', 'oninput');
    sandbox.getElement('gscExplicitFrom').value = '2026-10-19';
    dispatchInlineEvent(sandbox, 'gscExplicitFrom', 'oninput');
    const updatedCurrent = {
      from: '2026-10-19', to: '2026-11-18', label: 'Текущий период с исправленными датами'
    };
    assert.deepEqual([currentRow.from.readOnly, currentRow.to.readOnly], [true, true]);
    assert.deepEqual([comparisonRow.from.readOnly, earlierRow.to.readOnly], [false, false]);
    assert.equal(currentRow.from.value, updatedCurrent.from);
    assert.equal(currentRow.to.value, updatedCurrent.to);
    assert.equal(currentRow.label.value, updatedCurrent.label);
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /уже есть в истории/);
    assert.equal(historyRows(sandbox).length, 3);

    dispatchInlineEvent(sandbox, 'submitButton');
    assert.equal(submitted.length, 1, sandbox.getElement('status').textContent);
    assert.deepEqual(submitted[0].traffic_history_periods, [earlier, comparison, updatedCurrent]);
    assert.equal(submitted[0].traffic_period_from, updatedCurrent.from);
    assert.equal(submitted[0].traffic_period_to, updatedCurrent.to);
    const server = createCodeGsSandbox({ target: 'candidate' });
    assert.deepEqual(server.call('buildPayload_', submitted[0]).traffic_history_periods,
      [earlier, comparison, updatedCurrent]);
    assert.equal(historyRows(sandbox)[2].element, currentRow.element);
  });
  it('copies comparison before a current row and leaves overlapping or incomplete user rows intact', () => {
    const { sandbox } = panel();
    sandbox.getElement('gscPeriodMode').value = 'explicit';
    dispatchInlineEvent(sandbox, 'gscPeriodMode', 'onchange');
    sandbox.getElement('gscExplicitFrom').value = current.from;
    sandbox.getElement('gscExplicitTo').value = current.to;
    sandbox.getElement('gscExplicitComparisonFrom').value = comparison.from;
    sandbox.getElement('gscExplicitComparisonTo').value = comparison.to;
    const incomplete = addHistoryRow(sandbox, { from: '2026-06-15', label: 'Черновик' });
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    const copiedCurrent = historyRows(sandbox)[1];
    copiedCurrent.label.value = 'Последний период';
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.deepEqual(sandbox.call('collectExplicitGscPeriods').traffic_history_periods, [
      { from: '2026-06-15', to: '', label: 'Черновик' },
      { from: comparison.from, to: comparison.to },
      { from: current.from, to: current.to, label: 'Последний период' }
    ]);
    assert.equal(historyRows(sandbox)[0].element, incomplete.element);
    assert.equal(historyRows(sandbox)[2].element, copiedCurrent.element);

    sandbox.getElement('gscExplicitComparisonTo').value = current.from;
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /до начала текущего/);
    assert.equal(historyRows(sandbox).length, 3);

    sandbox.getElement('gscExplicitComparisonTo').value = '2026-09-01';
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /пересекаются/);
    assert.equal(historyRows(sandbox).length, 3);

    sandbox.getElement('gscExplicitFrom').value = '2026-06-01';
    sandbox.getElement('gscExplicitTo').value = '2026-06-14';
    dispatchInlineEvent(sandbox, 'gscExplicitTo', 'oninput');
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /уже есть в истории/);
    assert.equal(historyRows(sandbox).length, 3);
  });
  it('submits explicit operator values through actual Sidebar -> server payload for standalone and mixed Tasks', () => {
    for (const topvisor of [false, true]) {
      const { sandbox, submitted } = panel();
      fillExplicit(sandbox);
      if (topvisor) {
        sandbox.getElement('reportType').value = 'tasks';
        sandbox.getElement('projectKey').value = 'tv1:101';
        sandbox.getElement('taskSheetUrl').value = tracker;
        sandbox.getElement('month').value = '2026-03';
      }
      sandbox.call('submitReport');
      assert.equal(submitted.length, 1, sandbox.getElement('status').textContent);
      const server = createCodeGsSandbox({ target: 'candidate' });
      assert.equal(server.call('validateFormData_', submitted[0]), true);
      const payload = server.call('buildPayload_', submitted[0]);
      const expected = request({ traffic_reporting_month: '2026-10' });
      for (const key of explicitKeys) assert.deepEqual(payload[key], expected[key]);
      assert.equal(payload.period_from, topvisor ? '2026-06-04' : current.from);
      assert.equal(payload.period_to, topvisor ? '2026-07-03' : current.to);
      assert.deepEqual(sandbox.blockedAttempts, []);
    }
  });
  it('submits manual Traffic and composite GSC with current-only history when no optional rows are entered', () => {
    for (const reportType of ['traffic', 'tasks']) {
      const { sandbox, submitted } = panel({ initialize: true });
      if (reportType === 'tasks') {
        sandbox.getElement('reportType').value = reportType;
        dispatchInlineEvent(sandbox, 'reportType', 'onchange');
      }
      fillExplicit(sandbox, false);
      assert.equal(historyRows(sandbox).length, 0);
      dispatchInlineEvent(sandbox, 'submitButton');
      assert.equal(submitted.length, 1, sandbox.getElement('status').textContent);
      assert.equal(submitted[0].report_type, reportType);
      assert.deepEqual(submitted[0].traffic_history_periods, [{ from: current.from, to: current.to }]);
      assert.equal(submitted[0].traffic_comparison_from, comparison.from);
      assert.equal(submitted[0].traffic_comparison_to, comparison.to);
      assert.equal(submitted[0].traffic_reporting_month, '2026-10');
    }
  });
  it('adds blank date rows, collects ordinary inputs, removes rows and preserves remaining operator values', () => {
    const { sandbox } = panel();
    fillExplicit(sandbox);
    let rows = historyRows(sandbox);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => [row.from.type, row.to.type, row.label.type]),
      [['date', 'date', 'text'], ['date', 'date', 'text']]);
    assert.equal(rows[0].from.min, '1000-01-01');
    assert.equal(rows[0].to.max, '9999-12-31');
    assert.equal(rows[0].label.maxLength, 120);
    assert.equal(rows[0].heading.textContent, 'Период 1');
    assert.equal(rows[1].heading.textContent, 'Период 2');
    rows[0].remove.onclick();
    rows = historyRows(sandbox);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].from.value, current.from);
    assert.equal(rows[0].heading.textContent, 'Период 1');
    assert.equal(rows[0].remove.textContent, 'Удалить период 1');
    assert.deepEqual(sandbox.call('collectExplicitGscPeriods').traffic_history_periods, [{ ...current }]);
    const blank = addHistoryRow(sandbox);
    assert.equal(blank.from.value, '');
    assert.equal(blank.to.value, '');
    assert.equal(blank.label.value, '');
    blank.remove.onclick();
    rows[0].label.value = '  Display <only>  ';
    assert.deepEqual(sandbox.call('collectExplicitGscPeriods').traffic_history_periods,
      [{ from: current.from, to: current.to, label: '  Display <only>  ' }]);
    rows[0].label.value = '';
    assert.deepEqual(sandbox.call('collectExplicitGscPeriods').traffic_history_periods,
      [{ from: current.from, to: current.to }]);
  });
  it('limits the add control to 120 rows and allows adding again after removing a row', () => {
    const { sandbox } = panel();
    for (let index = 0; index < 120; index++) sandbox.call('addGscHistoryPeriod');
    assert.equal(historyRows(sandbox).length, 120);
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, true);
    sandbox.call('addGscHistoryPeriod');
    assert.equal(historyRows(sandbox).length, 120);
    sandbox.getElement('gscExplicitFrom').value = current.from;
    sandbox.getElement('gscExplicitTo').value = current.to;
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /уже 120 периодов/);
    assert.equal(historyRows(sandbox).length, 120);
    historyRows(sandbox)[0].remove.onclick();
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, false);
    sandbox.call('addGscHistoryPeriod');
    assert.equal(historyRows(sandbox).length, 120);
  });
  it('counts unique valid history with the implicit current period when adding rows', () => {
    const { sandbox } = panel();
    fillExplicit(sandbox, false);
    for (let index = 0; index < 119; index++) {
      const date = `${1800 + index}-01-01`;
      sandbox.call('addGscHistoryPeriod', { from: date, to: date });
    }
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, true);
    sandbox.call('addGscHistoryPeriod');
    assert.equal(historyRows(sandbox).length, 119);
    dispatchInlineEvent(sandbox, 'gscCopyComparisonToHistory');
    assert.match(sandbox.getElement('gscExplicitHistoryFeedback').textContent, /уже 120 периодов/);
    dispatchInlineEvent(sandbox, 'gscCopyCurrentToHistory');
    assert.equal(historyRows(sandbox).length, 120);
    assert.equal(sandbox.call('normalizeExplicitTrafficPeriodsForPanel', sandbox.call('collectExplicitGscPeriods')).historyPeriods.length, 120);

    historyRows(sandbox).at(-1).remove.onclick();
    const rows = historyRows(sandbox);
    rows[1].from.value = rows[0].from.value;
    rows[1].to.value = rows[0].to.value;
    dispatchInlineEvent(sandbox, 'gscExplicitPeriodFields', 'oninput');
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, false);
    rows[1].from.value = '';
    dispatchInlineEvent(sandbox, 'gscExplicitPeriodFields', 'oninput');
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, false);
    rows[1].from.value = '1801-01-01';
    rows[1].to.value = '1801-01-01';
    dispatchInlineEvent(sandbox, 'gscExplicitPeriodFields', 'oninput');
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, true);
    rows[0].remove.onclick();
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, false);
  });
  it('reserves current while dates are incomplete and reports a cap exceeded by editing', () => {
    const { sandbox } = panel();
    for (let index = 0; index < 119; index++) {
      const date = `${1800 + index}-01-01`;
      sandbox.call('addGscHistoryPeriod', { from: date, to: date });
    }
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, true);
    sandbox.call('addGscHistoryPeriod');
    assert.equal(historyRows(sandbox).length, 119);
    sandbox.getElement('gscExplicitFrom').value = '1918-01-01';
    sandbox.getElement('gscExplicitTo').value = '1918-01-01';
    dispatchInlineEvent(sandbox, 'gscExplicitPeriodFields', 'oninput');
    assert.equal(sandbox.getElement('gscAddHistoryPeriod').disabled, false);
    sandbox.call('addGscHistoryPeriod', { from: '1799-01-01', to: '1799-01-01' });
    assert.equal(historyRows(sandbox).length, 120);
    const data = sandbox.call('collectExplicitGscPeriods');
    data.traffic_comparison_from = '1700-01-01';
    data.traffic_comparison_to = '1700-01-01';
    assert.equal(sandbox.call('normalizeExplicitTrafficPeriodsForPanel', data).historyPeriods.length, 120);
    sandbox.getElement('gscExplicitFrom').value = current.from;
    sandbox.getElement('gscExplicitTo').value = current.to;
    dispatchInlineEvent(sandbox, 'gscExplicitPeriodFields', 'oninput');
    assert.match(sandbox.getElement('gscExplicitHistoryCount').textContent, /больше 120 периодов/);
    historyRows(sandbox)[0].remove.onclick();
    assert.doesNotMatch(sandbox.getElement('gscExplicitHistoryCount').textContent, /больше 120 периодов/);
  });
  it('blocks missing or invalid row dates and missing explicit fields before submitting, showing an error', () => {
    const mutations = [
      sandbox => { historyRows(sandbox)[0].from.value = ''; },
      sandbox => { historyRows(sandbox)[0].to.value = ''; },
      sandbox => { historyRows(sandbox)[0].to.value = '2026-09-31'; },
      sandbox => { historyRows(sandbox)[0].to.value = current.from; },
      sandbox => { historyRows(sandbox)[1].to.value = '2026-10-13'; },
      sandbox => addHistoryRow(sandbox, { from: '2026-11-01', to: '2026-11-04' }),
      sandbox => addHistoryRow(sandbox, { ...current, label: 'Conflicting label' }),
      sandbox => { sandbox.getElement('gscExplicitComparisonFrom').value = ''; }
    ];
    for (const mutate of mutations) {
      const { sandbox, submitted } = panel();
      fillExplicit(sandbox);
      mutate(sandbox);
      const rows = historyRows(sandbox);
      const draft = sandbox.call('collectExplicitGscPeriods');
      sandbox.call('submitReport');
      assert.equal(submitted.length, 0);
      assert.equal(sandbox.getElement('status').className, 'error');
      assert.ok(sandbox.getElement('status').textContent.length > 0);
      assert.deepEqual(historyRows(sandbox).map(row => row.element), rows.map(row => row.element));
      assert.deepEqual(sandbox.call('collectExplicitGscPeriods'), draft);
      assert.deepEqual(sandbox.blockedAttempts, []);
    }
  });
  it('does not leak hidden custom inputs after switching to calendar or unselecting GSC', () => {
    const { sandbox, submitted } = panel();
    fillExplicit(sandbox);
    historyRows(sandbox)[0].from.value = 'invalid stale date';
    sandbox.getElement('gscPeriodMode').value = 'calendar';
    sandbox.call('changeGscPeriodMode');
    sandbox.call('setGscRange', '2026-09', '2026-09', false);
    sandbox.call('submitReport');
    assert.equal(submitted.length, 1);
    for (const key of explicitKeys) assert.equal(Object.hasOwn(submitted[0], key), false);
    assert.equal(submitted[0].period_from, '2026-09-01');
    sandbox.getElement('gscPeriodMode').value = 'explicit';
    sandbox.getElement('reportType').value = 'tasks';
    sandbox.getElement('gscProperty').value = '';
    sandbox.getElement('taskSheetUrl').value = tracker;
    sandbox.getElement('month').value = '2026-02';
    sandbox.call('submitReport');
    assert.equal(submitted.length, 2);
    for (const key of explicitKeys) assert.equal(Object.hasOwn(submitted[1], key), false);
    assert.equal(submitted[1].period_from, '');
  });
  it('requires exact custom current for History status and only marks fully covered calendar months', () => {
    const { sandbox } = panel();
    fillExplicit(sandbox);
    sandbox.context.__history = [{ period_from: current.from, period_to: current.to }];
    vm.runInContext('gscReportedPeriods = __history', sandbox.context);
    sandbox.call('updateCalendarStatus', 'traffic');
    assert.match(sandbox.getElement('gscDatesStatus').textContent, /точно этот период/);
    sandbox.getElement('gscExplicitTo').value = '2026-10-13';
    sandbox.call('changeGscExplicitPeriod');
    assert.doesNotMatch(sandbox.getElement('gscDatesStatus').textContent, /точно этот период/);
    sandbox.call('renderGscCalendar');
    assert.doesNotMatch(sandbox.getElement('gscMonthGrid').innerHTML, /gsc-month[^\"]* reported/);
    sandbox.context.__history.push({ period_from: '2026-09-01', period_to: '2026-09-30' });
    sandbox.call('renderGscCalendar');
    assert.match(sandbox.getElement('gscMonthGrid').innerHTML, /gsc-month[^\"]* reported/);
  });
  it('preserves supplied explicit error Traffic bounds in mixed History for returned and structured-error results', () => {
    for (const structuredError of [false, true]) {
      const server = createCodeGsSandbox({ target: 'candidate' });
      const writes = [];
      const result = { status: 'error', reportType: 'tasks',
        moduleResults: [{ report_type: 'traffic', status: 'error', error_code: 'SYNTHETIC_FAILURE',
          period_from: current.from, period_to: current.to },
          { report_type: 'positions', status: 'success', period_from: '2026-06-04', period_to: '2026-07-03' }] };
      server.context.sendReportToN8n_ = () => {
        if (structuredError) {
          const error = new Error('Synthetic structured backend error');
          error.n8nResult = result;
          throw error;
        }
        return result;
      };
      server.context.appendReportHistory_ = item => { writes.push(item); return { ok: true }; };
      server.call('runSeoReport', request({ report_type: 'tasks', project_key: 'tv1:101',
        period_from: '2026-06-04', period_to: '2026-07-03' }));
      const traffic = writes.find(item => item.payload.report_type === 'traffic');
      const positions = writes.find(item => item.payload.report_type === 'positions');
      const parent = writes.find(item => item.payload.report_type === 'tasks');
      assert.equal(traffic.result.status, 'error');
      assert.equal(traffic.result.periodFrom, current.from);
      assert.equal(traffic.result.periodTo, current.to);
      assert.equal(traffic.result.errorCode, 'SYNTHETIC_FAILURE');
      assert.equal(positions.result.periodFrom, '2026-06-04');
      assert.equal(positions.result.periodTo, '2026-07-03');
      assert.equal(parent.payload.period_from, '2026-06-04');
      assert.equal(parent.payload.period_to, '2026-07-03');
      assert.deepEqual(server.blockedAttempts, []);
    }
  });
  it('keeps composite Traffic child History on custom GSC dates when child result omits its dates', () => {
    const server = createCodeGsSandbox({ target: 'candidate' });
    const writes = [];
    server.context.sendReportToN8n_ = () => ({ status: 'success', reportType: 'tasks',
      moduleResults: [{ report_type: 'traffic', status: 'success' },
        { report_type: 'positions', status: 'success' }] });
    server.context.appendReportHistory_ = item => { writes.push(item); return { ok: true }; };
    server.call('runSeoReport', request({ report_type: 'tasks', project_key: 'tv1:101',
      period_from: '2026-06-04', period_to: '2026-07-03' }));
    const traffic = writes.find(item => item.payload.report_type === 'traffic');
    const positions = writes.find(item => item.payload.report_type === 'positions');
    const parent = writes.find(item => item.payload.report_type === 'tasks');
    assert.equal(traffic.result.periodFrom, current.from);
    assert.equal(traffic.result.periodTo, current.to);
    assert.equal(traffic.payload.period_from, current.from);
    assert.equal(positions.result.periodFrom, '2026-06-04');
    assert.equal(positions.result.periodTo, '2026-07-03');
    assert.equal(parent.payload.period_from, '2026-06-04');
    assert.deepEqual(server.blockedAttempts, []);
  });
});
