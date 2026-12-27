import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { createSidebarSandbox, parseSidebarHtmlSnapshot } from '../../tools/offline/apps-script-sandbox.mjs';

const property = 'sc-domain:synthetic.example.test';
const project = 'tv1:101';
const tracker = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_METRICA_TRACKER/edit';
const periods = [{ period_from: '2026-09-01', period_to: '2026-09-30', finished_at: '2026-10-01', result_url: '' }];
const specs = parseSidebarHtmlSnapshot(readFileSync(new URL('../../src/apps-script/Sidebar.html', import.meta.url), 'utf8')).elementSpecs;
function event(panel, id, name = 'onchange') {
  const handler = specs.find(item => item.attrs.id === id)?.attrs[name];
  assert.ok(handler, `${name} on ${id}`);
  vm.runInContext(handler, panel.context);
}
function setup({ profiles = [] } = {}) {
  const submissions = [];
  const calls = [];
  const panel = createSidebarSandbox({ target: 'candidate', rpcHandlers: {
    getTopvisorProjects: () => ({ projects: [] }),
    getGscProperties: () => ({ properties: [{ siteProperty: property }] }),
    getGscAvailableDates: (...args) => { calls.push(['dates', ...args]); return { dates: [] }; },
    getSeoProjectProfiles: () => ({ profiles }),
    getReportCalendarMarks: (...args) => { calls.push(['history', ...args]); return { periods: [] }; },
    runSeoReport(data) {
      submissions.push(JSON.parse(JSON.stringify(data)));
      return { status: 'success', message: 'Synthetic offline result', warnings: [] };
    }
  } });
  panel.dispatchDOMContentLoaded();
  mode(panel, 'traffic');
  return { panel, submissions, calls };
}
function mode(panel, type) {
  panel.getElement('reportType').value = type;
  event(panel, 'reportType');
}
function provider(panel, type) {
  panel.getElement('trafficProvider').value = type;
  event(panel, 'trafficProvider');
}
function counter(panel, id) {
  panel.getElement('metricaCounterId').value = id;
  event(panel, 'metricaCounterId', 'oninput');
}
function metrica(panel, id = '12345678') {
  provider(panel, 'metrica');
  counter(panel, id);
}
function month(panel) {
  panel.call('selectGscMonth', '2026-08');
  panel.call('selectGscMonth', '2026-10');
}
function explicit(panel) {
  panel.getElement('gscPeriodMode').value = 'explicit';
  for (const [id, value] of Object.entries({ gscExplicitFrom: '2026-10-18', gscExplicitTo: '2026-11-17',
    gscExplicitComparisonFrom: '2026-09-18', gscExplicitComparisonTo: '2026-10-17' })) panel.getElement(id).value = value;
  event(panel, 'gscPeriodMode');
  panel.call('copyGscPeriodToHistory', 'comparison');
  panel.call('copyGscPeriodToHistory', 'current');
}
function topvisor(panel) {
  panel.getElement('projectKey').value = project;
  vm.runInContext(`projectCatalog.set('${project}', {name:'Synthetic Topvisor'});
    selectedPositionFrom='2026-06-04'; selectedPositionTo='2026-07-03';
    positionPreflightState='ready'; positionPreflightResult={requiresUserAction:false};`, panel.context);
}
function defer(panel, methods) {
  const requests = [];
  const original = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (methods.includes(method)) requests.push({ method, args: JSON.parse(JSON.stringify(args)), success, failure });
    else original(method, args, success, failure);
  };
  return requests;
}

test('Metrica standalone uses the ordinary calendar contract and namespaced History without GSC source leakage', () => {
  const { panel, submissions, calls } = setup();
  panel.call('selectGscPropertyFromSearch', property);
  const before = calls.filter(item => item[0] === 'dates').length;
  metrica(panel);
  assert.equal(panel.getElement('gscProperty').value, '');
  assert.equal(panel.getElement('gscPropertySearch').value, '');
  assert.equal(panel.getElement('gscPropertyFields').classList.contains('hidden'), true);
  assert.equal(panel.getElement('metricaCounterFields').classList.contains('hidden'), false);
  assert.equal(panel.getElement('gscAvailabilityLegend').classList.contains('hidden'), true);
  assert.equal(panel.getElement('gscCalendarFields').classList.contains('hidden'), false);
  assert.match(panel.getElement('gscDatesStatus').textContent, /Доступность данных Яндекс Метрики/);
  month(panel);
  // Even a synthetic hidden stale value cannot enter the submitted request.
  panel.getElement('gscProperty').value = property;
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].traffic_provider, 'metrica');
  assert.equal(submissions[0].metrica_counter_id, '12345678');
  assert.equal(submissions[0].gsc_property, '');
  assert.equal(submissions[0].project_key, '');
  assert.equal(submissions[0].traffic_month, '2026-10');
  assert.equal(submissions[0].traffic_comparison_month, '2026-08');
  assert.equal(submissions[0].traffic_months_count, '3');
  assert.equal(submissions[0].period_from, '2026-10-01');
  assert.equal(submissions[0].period_to, '2026-10-31');
  assert.equal(calls.filter(item => item[0] === 'dates').length, before);
  assert.ok(calls.some(item => item[0] === 'history' && item[1] === 'metrica:12345678' && item[2] === 'traffic'));
  assert.equal(Object.hasOwn(submissions[0], 'positions_gsc_request'), false);
});

test('Metrica reuses explicit history, comparison validation and folder month across provider and counter changes', () => {
  const { panel, submissions } = setup();
  panel.call('selectGscPropertyFromSearch', property);
  explicit(panel);
  metrica(panel);
  counter(panel, '23456789');
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  const request = submissions[0];
  assert.equal(request.metrica_counter_id, '23456789');
  assert.equal(request.traffic_period_mode, 'explicit');
  assert.equal(request.traffic_period_from, '2026-10-18');
  assert.equal(request.traffic_period_to, '2026-11-17');
  assert.equal(request.traffic_comparison_from, '2026-09-18');
  assert.equal(request.traffic_comparison_to, '2026-10-17');
  assert.equal(request.traffic_reporting_month, '2026-11');
  assert.deepEqual(request.traffic_history_periods, [{ from: '2026-09-18', to: '2026-10-17' }, { from: '2026-10-18', to: '2026-11-17' }]);
  assert.equal(request.traffic_month, '');
  assert.equal(request.traffic_comparison_month, '');
  assert.equal(request.traffic_months_count, '');
  panel.getElement('gscExplicitComparisonTo').value = '2026-10-18';
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.match(panel.getElement('gscExplicitValidationAlert').textContent, /Общая дата|Общие даты/);
});

test('counter validation rejects blanks, zero, fractions, leading zeros, non-decimal and whitespace before submission or profile save', () => {
  const { panel, submissions, calls } = setup();
  provider(panel, 'metrica');
  for (const id of ['', '0', '-1', '1.5', '01', '1e3', ' 123', '123 ', 'abc', '12/34']) {
    counter(panel, id);
    panel.call('submitReport');
    assert.equal(submissions.length, 0, id);
    assert.match(panel.getElement('status').textContent, /номер счётчика/i, id);
    assert.equal(panel.call('validateProfilePayload', panel.call('buildProfilePayload', '', 'Synthetic')), false, id);
  }
  assert.equal(calls.filter(item => item[0] === 'history' && item[1].startsWith('metrica:')).length, 0);
  assert.throws(() => panel.call('validateReportRequest', { report_type: 'tasks', traffic_provider: 'other', task_sheet_url: tracker, month: '2026-10' }), /источник трафика/);
});

test('Composite accepts Metrica independently and keeps Topvisor dates and tracker month semantics', () => {
  const { panel, submissions } = setup();
  mode(panel, 'tasks');
  metrica(panel);
  month(panel);
  panel.getElement('taskSheetUrl').value = tracker;
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].report_type, 'tasks');
  assert.equal(submissions[0].period_from, '2026-10-01');
  assert.equal(panel.call('effectiveTaskMonth', submissions[0]), '2026-10');
  assert.equal(panel.call('tasksResolutionContext').month, '2026-10');
  topvisor(panel);
  panel.call('submitReport');
  assert.equal(submissions.length, 2);
  assert.equal(submissions[1].project_key, project);
  assert.equal(submissions[1].metrica_counter_id, '12345678');
  assert.equal(submissions[1].period_from, '2026-06-04');
  assert.equal(submissions[1].period_to, '2026-07-03');
  assert.equal(submissions[1].traffic_month, '2026-10');
  assert.equal(panel.call('effectiveTaskMonth', submissions[1]), '2026-07');
  panel.getElement('projectKey').value = '';
  explicit(panel);
  panel.call('submitReport');
  assert.equal(submissions.length, 2);
  assert.match(panel.getElement('status').textContent, /месяц задач/);
  panel.getElement('month').value = '2026-10';
  panel.call('submitReport');
  assert.equal(submissions.length, 3);
});

test('switching back to GSC clears Metrica identity and preserves the default GSC request shape', () => {
  const { panel, submissions } = setup();
  panel.call('selectGscPropertyFromSearch', property);
  month(panel);
  panel.call('submitReport');
  const expected = submissions[0];
  assert.equal(Object.hasOwn(expected, 'traffic_provider'), false);
  assert.equal(Object.hasOwn(expected, 'metrica_counter_id'), false);
  metrica(panel);
  provider(panel, 'gsc');
  assert.equal(panel.getElement('metricaCounterId').value, '');
  assert.equal(panel.getElement('gscPropertyFields').classList.contains('hidden'), false);
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  panel.call('selectGscPropertyFromSearch', property);
  month(panel);
  panel.call('submitReport');
  assert.deepEqual(submissions[1], expected);
});

test('pending GSC dates, history and catalogue callbacks cannot repaint Metrica or revive a stale suggestion', () => {
  const { panel, submissions } = setup();
  const requests = defer(panel, ['getGscAvailableDates', 'getReportCalendarMarks', 'getGscProperties']);
  panel.getElement('gscPropertySearch').value = 'synthetic';
  panel.call('filterGscProperties');
  const oldSuggestion = panel.getElement('gscPropertySuggestions').children[0];
  assert.ok(oldSuggestion);
  panel.call('selectGscPropertyFromSearch', property);
  panel.call('loadGscProperties');
  metrica(panel);
  const metricaHistory = requests.find(item => item.method === 'getReportCalendarMarks' && item.args[0] === 'metrica:12345678');
  metricaHistory.success({ periods });
  const status = panel.getElement('gscDatesStatus').textContent;
  const history = panel.getElement('gscHistoryStatus').children[0].textContent;
  for (const request of requests.filter(item => item.args[0] === property)) {
    request.success(request.method === 'getGscAvailableDates' ? { dates: ['2026-01-01'] } : { periods: [] });
  }
  requests.find(item => item.method === 'getGscProperties').success({ properties: [{ siteProperty: property }] });
  assert.equal(panel.getElement('gscDatesStatus').textContent, status);
  assert.equal(panel.getElement('gscHistoryStatus').children[0].textContent, history);
  assert.equal(panel.getElement('gscProperty').value, '');
  oldSuggestion.onclick();
  assert.equal(panel.getElement('gscProperty').value, '');
  panel.call('submitReport');
  assert.equal(submissions[0].gsc_property, '');
  provider(panel, 'gsc');
  oldSuggestion.onclick();
  assert.equal(panel.getElement('gscProperty').value, '');
});

test('History callbacks are bound to the counter revision including changing away and back to the same counter', () => {
  const { panel } = setup();
  const requests = defer(panel, ['getReportCalendarMarks']);
  metrica(panel, '123');
  counter(panel, '456');
  counter(panel, '123');
  assert.deepEqual(requests.map(item => item.args), [['metrica:123', 'traffic'], ['metrica:456', 'traffic'], ['metrica:123', 'traffic']]);
  requests[0].success({ periods });
  requests[1].success({ periods });
  assert.match(panel.getElement('gscHistoryStatus').children[0].textContent, /: 0\./);
  requests[2].success({ periods });
  assert.match(panel.getElement('gscHistoryStatus').children[0].textContent, /: 1\./);
  counter(panel, '');
  assert.equal(panel.getElement('gscMonthCalendar').classList.contains('hidden'), true);
  assert.equal(panel.getElement('gscHistoryStatus').textContent, '');
  assert.match(panel.getElement('gscDatesStatus').textContent, /номер счётчика/);
});

test('profile application, dirty state and save payload preserve Metrica while legacy profiles still default to GSC', () => {
  const metricaProfile = { profile_id: 'synthetic-metrica', profile_name: 'Synthetic Metrica', traffic_provider: 'metrica',
    metrica_counter_id: '12345678', gsc_property: property, task_sheet_url: '' };
  const legacy = { profile_id: 'synthetic-gsc', profile_name: 'Synthetic GSC', gsc_property: property };
  const { panel, submissions } = setup({ profiles: [metricaProfile, legacy] });
  const pending = defer(panel, ['getGscProperties']);
  panel.call('loadGscProperties');
  panel.getElement('profileId').value = metricaProfile.profile_id;
  event(panel, 'profileId');
  pending[0].success({ properties: [{ siteProperty: property }] });
  assert.equal(panel.getElement('trafficProvider').value, 'metrica');
  assert.equal(panel.getElement('metricaCounterId').value, '12345678');
  assert.equal(panel.getElement('gscProperty').value, '');
  assert.equal(panel.call('isSelectedProfileDirty'), false);
  const payload = panel.call('buildProfilePayload', metricaProfile.profile_id, metricaProfile.profile_name);
  assert.equal(payload.traffic_provider, 'metrica');
  assert.equal(payload.metrica_counter_id, '12345678');
  assert.equal(payload.gsc_property, '');
  assert.equal(panel.call('validateProfilePayload', payload), true);
  panel.call('submitReport');
  assert.equal(submissions[0].profile_id, metricaProfile.profile_id);
  counter(panel, '87654321');
  assert.equal(panel.call('isSelectedProfileDirty'), true);
  panel.getElement('profileId').value = legacy.profile_id;
  event(panel, 'profileId');
  assert.equal(panel.getElement('trafficProvider').value, 'gsc');
  assert.equal(panel.getElement('metricaCounterId').value, '');
  assert.equal(panel.getElement('gscProperty').value, property);
  assert.equal(panel.call('isSelectedProfileDirty'), false);
  const legacyPayload = panel.call('buildProfilePayload', legacy.profile_id, legacy.profile_name);
  assert.equal(Object.hasOwn(legacyPayload, 'traffic_provider'), false);
  assert.equal(Object.hasOwn(legacyPayload, 'metrica_counter_id'), false);
});

test('Positions retains its independent optional GSC request and ignores the Traffic provider and counter', () => {
  const { panel, submissions } = setup();
  metrica(panel);
  mode(panel, 'positions');
  topvisor(panel);
  panel.getElement('positionsGscEnabled').checked = true;
  event(panel, 'positionsGscEnabled');
  panel.getElement('positionsGscProperty').value = property;
  panel.getElement('positionsGscMonth').value = '2026-09';
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.equal(panel.getElement('trafficProviderFields').classList.contains('hidden'), true);
  assert.equal(Object.hasOwn(submissions[0], 'traffic_provider'), false);
  assert.equal(Object.hasOwn(submissions[0], 'metrica_counter_id'), false);
  assert.equal(submissions[0].gsc_property, '');
  assert.deepEqual(submissions[0].positions_gsc_request, { site_property: property, calendar_month: '2026-09' });
});


test('Composite result links name the selected Traffic provider from the submitted request', () => {
  const { panel } = setup();
  const result = { moduleResults: [{ report_type: 'traffic', result_url: 'https://reports.example.test/synthetic' }] };
  assert.match(panel.call('renderFinalReportLinks', result, 'metrica'), /Трафик \/ Яндекс Метрика/);
  assert.doesNotMatch(panel.call('renderFinalReportLinks', result, 'metrica'), /GSC/);
  assert.match(panel.call('renderFinalReportLinks', result), /Трафик \/ GSC/);
});


test('Composite profiles save Topvisor and tracker subsets with an unselected Metrica source', () => {
  for (const sources of ['topvisor', 'tracker', 'both']) {
    const { panel } = setup();
    mode(panel, 'tasks');
    if (sources !== 'tracker') topvisor(panel);
    if (sources !== 'topvisor') panel.getElement('taskSheetUrl').value = tracker;
    provider(panel, 'metrica');
    panel.getElement('gscProperty').value = property;
    const payload = panel.call('buildProfilePayload', '', 'Synthetic subset');
    assert.equal(payload.topvisor_project_key, sources === 'tracker' ? '' : project);
    assert.equal(payload.task_sheet_url, sources === 'topvisor' ? '' : tracker);
    assert.equal(payload.gsc_property, '');
    assert.equal(Object.hasOwn(payload, 'traffic_provider'), false);
    assert.equal(Object.hasOwn(payload, 'metrica_counter_id'), false);
    assert.equal(panel.call('validateProfilePayload', payload), true);
    const current = panel.call('currentProfileSources');
    assert.equal(Object.hasOwn(current, 'traffic_provider'), false);
    assert.equal(Object.hasOwn(current, 'metrica_counter_id'), false);
    const requests = defer(panel, ['createSeoProjectProfile', 'updateSeoProjectProfile']);
    panel.getElement('profileName').value = 'Synthetic subset';
    panel.call('saveNewProfile');
    assert.equal(requests.length, 1, sources);
    assert.deepEqual(requests[0].args[0], payload);
    vm.runInContext(`profileCatalog.set('synthetic-subset', ${JSON.stringify({ ...payload, profile_id: 'synthetic-subset' })});`, panel.context);
    panel.getElement('profileId').value = 'synthetic-subset';
    assert.equal(panel.call('isSelectedProfileDirty'), false);
    panel.call('updateSelectedProfile');
    assert.equal(requests.length, 2, sources);
    assert.equal(requests[1].args[0].profile_id, 'synthetic-subset');
    assert.equal(Object.hasOwn(requests[1].args[0], 'traffic_provider'), false);
    assert.equal(Object.hasOwn(requests[1].args[0], 'metrica_counter_id'), false);
    for (const id of ['0', '  ', '1.5', '123 ']) {
      counter(panel, id);
      const invalid = panel.call('buildProfilePayload', '', 'Synthetic subset');
      assert.equal(invalid.traffic_provider, 'metrica');
      assert.equal(panel.call('validateProfilePayload', invalid), false, sources + ': ' + id);
    }
    counter(panel, '12345678');
    const selected = panel.call('buildProfilePayload', '', 'Synthetic subset');
    assert.equal(selected.traffic_provider, 'metrica');
    assert.equal(selected.metrica_counter_id, '12345678');
    assert.equal(panel.call('validateProfilePayload', selected), true);
    counter(panel, '');
    mode(panel, 'traffic');
    const standalone = panel.call('buildProfilePayload', '', 'Synthetic subset');
    assert.equal(standalone.traffic_provider, 'metrica');
    assert.equal(panel.call('validateProfilePayload', standalone), false);
  }
});
