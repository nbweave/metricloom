import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSidebarSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const projectKey = 'tv1:101';
const otherProjectKey = 'tv2:202';
const from = '2026-09-01';
const to = '2026-09-16';
const fallback = '2026-09-17';
const configurations = [
  {
    configuration_id: 'region:2', region_index: 2, lang: 'ru', device: 0,
    searcher_name: 'Google', region_name: 'Москва', available_dates: [from, to]
  },
  {
    configuration_id: 'region:5', region_index: 5, lang: 'ru', device: 1,
    searcher_name: 'Google', region_name: 'Москва', available_dates: [from, to, fallback]
  },
  {
    configuration_id: 'region:9', region_index: 9, lang: 'en', device: 2,
    searcher_name: 'Google', region_name: 'Москва', available_dates: [from, fallback]
  }
];
const otherConfiguration = {
  configuration_id: 'region:22', region_index: 22, lang: 'en', device: 2,
  searcher_name: 'Bing', region_name: 'London', available_dates: [from, to]
};

const copy = value => JSON.parse(JSON.stringify(value));

function dateResponse(key, requestedFrom, requestedTo, scope) {
  const catalogue = key === projectKey ? configurations : [otherConfiguration];
  const selected = scope ? catalogue.filter(item => scope.includes(item.configuration_id)) : catalogue;
  const dates = [...new Set(selected.flatMap(item => item.available_dates))].sort();
  const commonDates = dates.filter(date => selected.every(item => item.available_dates.includes(date)));
  const missingConfigurations = requestedFrom && requestedTo ? selected.map(item => ({
    ...item,
    missing_from: !item.available_dates.includes(requestedFrom),
    missing_to: !item.available_dates.includes(requestedTo)
  })).filter(item => item.missing_from || item.missing_to) : [];
  return {
    dates, commonDates, configurations: selected, missingConfigurations,
    periodCheckEnabled: Boolean(requestedFrom && requestedTo),
    requiresUserAction: missingConfigurations.length > 0
  };
}

function historyResponse(_key, _type, scope) {
  return {
    periods: scope ? [] : [{ period_from: from, period_to: to }]
  };
}

function makePanel(reportType = 'positions') {
  const datesRequests = [];
  const historyRequests = [];
  const submissions = [];
  const panel = createSidebarSandbox({
    target: 'candidate',
    rpcHandlers: {
      getTopvisorProjects: () => ({
        projects: [projectKey, otherProjectKey].map(project_key => ({ project_key, name: project_key }))
      }),
      getGscProperties: () => ({ properties: [] }),
      getSeoProjectProfiles: () => ({ profiles: [] }),
      getTopvisorPositionDates: (...args) => {
        datesRequests.push(copy(args));
        return dateResponse(...args);
      },
      getReportCalendarMarks: (...args) => {
        historyRequests.push(copy(args));
        return historyResponse(...args);
      },
      runSeoReport: data => {
        submissions.push(copy(data));
        return { status: 'success', resultUrl: 'https://docs.google.com/spreadsheets/d/SYNTHETIC/edit' };
      }
    }
  });
  panel.dispatchDOMContentLoaded();
  panel.getElement('reportType').value = reportType;
  panel.call('updateForm');
  chooseProject(panel, projectKey);
  return { panel, datesRequests, historyRequests, submissions };
}

function chooseProject(panel, key) {
  panel.getElement('projectKey').value = key;
  panel.call('onProjectChanged');
}

function setChecked(panel, id, checked) {
  const row = panel.getElement('positionConfigurationsList').children
    .find(item => item.children[0].value === id);
  assert.ok(row, id);
  row.children[0].checked = checked;
  row.children[0].onchange();
}

function selectPeriod(panel) {
  panel.call('selectPositionDate', from);
  panel.call('selectPositionDate', to);
  assert.equal(panel.getState().positionPreflightState, 'ready');
}

test('all configurations remain the default, with available language and device labels', () => {
  const { panel, datesRequests, historyRequests, submissions } = makePanel();
  assert.equal(panel.getElement('positionConfigurationFields').classList.contains('hidden'), false);
  assert.equal(panel.getElement('positionConfigurationsAll').checked, true);
  const rows = panel.getElement('positionConfigurationsList').children;
  assert.ok(rows.every(row => row.children[0].checked));
  assert.deepEqual(rows.map(row => row.children[1].textContent), [
    'Google / Москва / Язык RU / ПК',
    'Google / Москва / Язык RU / Планшет',
    'Google / Москва / Язык EN / Мобильное устройство'
  ]);
  selectPeriod(panel);
  assert.deepEqual(datesRequests, [[projectKey, '', ''], [projectKey, from, from], [projectKey, from, to]]);
  assert.deepEqual(historyRequests, [[projectKey, 'positions']]);
  assert.match(panel.getElement('positionDateSelection').textContent, /уже формировался/);
  panel.call('setPositionOverride', 9, 'date_to', fallback);
  panel.call('submitReport');
  assert.equal(Object.hasOwn(submissions[0], 'position_configuration_ids'), false);
  assert.deepEqual(submissions[0].position_date_overrides, { 'region:9': { date_to: fallback } });
  assert.deepEqual(panel.blockedAttempts, []);
});

test('one or several checked configurations scope calendar, history, preflight and report', () => {
  const { panel, datesRequests, historyRequests, submissions } = makePanel();
  selectPeriod(panel);
  panel.call('setPositionOverride', 9, 'date_to', fallback);
  const initialRequests = datesRequests.length;
  setChecked(panel, 'region:9', false);
  assert.equal(panel.getElement('positionConfigurationsAll').indeterminate, true);
  assert.equal(panel.getElement('positionConfigurationsList').children.length, 3);
  assert.deepEqual(datesRequests.slice(initialRequests), [
    [projectKey, from, to, ['region:2', 'region:5']]
  ]);
  assert.deepEqual(historyRequests.at(-1), [projectKey, 'positions', ['region:2', 'region:5']]);
  assert.match(panel.getElement('positionDatesStatus').textContent, /Конфигураций Topvisor: 2\./);
  assert.match(panel.getElement('positionDatesStatus').textContent, /Дат, общих для всех конфигураций: 2\./);
  assert.doesNotMatch(panel.getElement('positionDateSelection').textContent, /уже формировался/);
  assert.deepEqual(panel.getState().positionDateOverrides, {});
  assert.equal(panel.getState().positionPreflightResult.requiresUserAction, false);
  panel.call('submitReport');
  assert.deepEqual(submissions[0].position_configuration_ids, ['region:2', 'region:5']);
  assert.deepEqual(submissions[0].position_date_overrides, {});
  assert.deepEqual([submissions[0].period_from, submissions[0].period_to], [from, to]);

  setChecked(panel, 'region:5', false);
  assert.deepEqual(datesRequests.at(-1), [projectKey, from, to, ['region:2']]);
  assert.match(panel.getElement('positionDatesStatus').textContent, /Дат хотя бы в одной конфигурации: 2\./);
  panel.call('submitReport');
  assert.deepEqual(submissions[1].position_configuration_ids, ['region:2']);

  const datesCount = datesRequests.length;
  const historyCount = historyRequests.length;
  setChecked(panel, 'region:2', false);
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите хотя бы одну конфигурацию/i);
  assert.equal(submissions.length, 2);
  assert.equal(datesRequests.length, datesCount);
  assert.equal(historyRequests.length, historyCount);

  panel.call('onAllPositionConfigurationsChanged', true);
  assert.equal(panel.getElement('positionConfigurationsAll').checked, true);
  assert.equal(panel.getElement('positionConfigurationsAll').indeterminate, false);
  assert.deepEqual(datesRequests.at(-1), [projectKey, from, to]);
  assert.deepEqual(historyRequests.at(-1), [projectKey, 'positions']);
  assert.equal(panel.getState().positionPreflightResult.requiresUserAction, true);
});

test('composite reports include the selected Topvisor scope and a new project starts with all selected', () => {
  const { panel, datesRequests, historyRequests, submissions } = makePanel('tasks');
  selectPeriod(panel);
  setChecked(panel, 'region:9', false);
  panel.call('submitReport');
  assert.equal(submissions[0].report_type, 'tasks');
  assert.deepEqual(submissions[0].position_configuration_ids, ['region:2', 'region:5']);
  assert.deepEqual(historyRequests, []);

  chooseProject(panel, otherProjectKey);
  assert.deepEqual(datesRequests.at(-1), [otherProjectKey, '', '']);
  assert.equal(panel.getState().selectedPositionFrom, '');
  assert.equal(panel.getElement('positionConfigurationsAll').checked, true);
  assert.deepEqual(panel.getElement('positionConfigurationsList').children.map(row => row.children[0].value),
    ['region:22']);
  selectPeriod(panel);
  panel.call('submitReport');
  assert.equal(submissions[1].project_key, otherProjectKey);
  assert.equal(Object.hasOwn(submissions[1], 'position_configuration_ids'), false);
});

test('late responses cannot restore old dates or history, and a mismatched preflight blocks submission', () => {
  const { panel, submissions } = makePanel();
  selectPeriod(panel);
  const pending = [];
  const originalCall = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (['getTopvisorPositionDates', 'getReportCalendarMarks'].includes(method)) {
      pending.push({
        args: copy(args),
        finish(result) {
          try {
            success(result);
          } catch (error) {
            failure(error);
          }
        }
      });
      return;
    }
    originalCall(method, args, success, failure);
  };

  setChecked(panel, 'region:9', false);
  setChecked(panel, 'region:5', false);
  assert.equal(pending.length, 4);
  const [oldHistory, oldAvailability, currentHistory, currentAvailability] = pending;
  currentHistory.finish(historyResponse(...currentHistory.args));
  currentAvailability.finish(dateResponse(projectKey, from, to, ['region:5']));
  oldHistory.finish(historyResponse(projectKey, 'positions'));
  oldAvailability.finish(dateResponse(...oldAvailability.args));

  assert.equal(panel.getState().positionPreflightState, 'error');
  assert.match(panel.getState().positionPreflightError, /другого набора конфигураций/);
  assert.doesNotMatch(panel.getElement('positionDatesStatus').textContent, /Конфигураций Topvisor: 2\./);
  assert.doesNotMatch(panel.getElement('positionDateSelection').textContent, /уже формировался/);
  panel.call('submitReport');
  assert.equal(submissions.length, 0);
});

test('changing the dates while the scoped calendar loads uses only the latest period check', () => {
  const { panel, submissions } = makePanel();
  selectPeriod(panel);
  const pending = [];
  const originalCall = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (method === 'getTopvisorPositionDates') {
      pending.push({ args: copy(args), finish: () => success(dateResponse(...args)) });
      return;
    }
    originalCall(method, args, success, failure);
  };
  setChecked(panel, 'region:9', false);
  panel.call('selectPositionDate', fallback);
  assert.deepEqual(pending.map(item => item.args), [
    [projectKey, from, to, ['region:2', 'region:5']],
    [projectKey, fallback, fallback, ['region:2', 'region:5']]
  ]);
  pending[1].finish();
  assert.equal(panel.getState().positionPreflightResult.requiresUserAction, true);
  pending[0].finish();
  assert.equal(panel.getState().positionPreflightResult.requiresUserAction, true);
  assert.match(panel.getElement('positionDatesStatus').textContent, /Конфигураций Topvisor: 2\./);
  panel.call('submitReport');
  assert.deepEqual(submissions, []);
});
