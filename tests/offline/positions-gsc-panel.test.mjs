import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  createCodeGsSandbox,
  createSidebarSandbox,
  parseSidebarHtmlSnapshot
} from '../../tools/offline/apps-script-sandbox.mjs';

const urlPrefix = 'https://Example.TEST/Shop/Page/';
const alternateCase = 'https://Example.TEST/shop/Page/';
const unsupportedPrefix = 'https://Example.TEST/Shop/Page/?x=1';
const domain = 'sc-domain:example.test';
const month = '2026-08';
const dates = ['2026-09-09', '2026-10-08'];
const manualDates = {
  period_from: '2026-10-18', period_to: '2026-11-17',
  comparison_from: '2026-09-18', comparison_to: '2026-10-17'
};
const projectKey = 'tv1:101';
const project = { project_key: projectKey, name: 'Synthetic Topvisor' };
const alternateProjectKey = 'tv2:202';
const alternateProject = { project_key: alternateProjectKey, name: 'Alternate Topvisor' };
const projectCatalogue = { projects: [project, alternateProject] };
const profile = {
  profile_id: 'synthetic-profile',
  profile_name: 'Synthetic profile',
  topvisor_project_key: projectKey,
  gsc_property: alternateCase
};
const reportUrl = 'https://n8n.example.test/webhook/report';
const pollUrl = 'https://n8n.example.test/webhook/status';
const workbook = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_WORKBOOK/edit';
const positions = { report_type: 'positions', project_key: projectKey, period_from: dates[0], period_to: dates[1] };
const traffic = {
  report_type: 'traffic',
  gsc_property: unsupportedPrefix,
  traffic_month: month,
  traffic_comparison_month: '2026-07',
  traffic_months_count: '1'
};

function makePanel({ send, deferCatalogue = false, projectUrl, properties } = {}) {
  const submissions = [];
  const gscDateRequests = [];
  const catalogueRequests = [];
  const catalogue = {
    properties: (properties || [urlPrefix, alternateCase, 'SC-DOMAIN: Example.TEST', unsupportedPrefix])
      .map(siteProperty => ({ siteProperty }))
  };
  const panel = createSidebarSandbox({
    target: 'candidate',
    rpcHandlers: {
      getTopvisorProjects: () => ({ projects: [{ ...project, url: projectUrl }, alternateProject] }),
      getGscProperties: () => catalogue,
      getSeoProjectProfiles: () => ({ profiles: [profile] }),
      getTopvisorPositionDates: key => ({
        projectKey: key, dates, commonDates: dates, periodCheckEnabled: true, commonPeriodReady: true,
        configurations: [{ region_index: 0, available_dates: dates }],
        missingConfigurations: []
      }),
      getReportCalendarMarks: (sourceIdentity, reportType) => ({ sourceIdentity, reportType, periods: [] }),
      getGscAvailableDates: siteProperty => {
        gscDateRequests.push(siteProperty);
        return { siteProperty, dates };
      },
      runSeoReport: formData => {
        submissions.push(JSON.parse(JSON.stringify(formData)));
        return send ? send(formData) : { status: 'success', resultUrl: workbook, warnings: [] };
      }
    }
  });

  if (deferCatalogue) {
    const callPanelServer = panel.context.callPanelServer;
    panel.context.callPanelServer = (method, args, success, failure) => {
      if (method === 'getGscProperties') {
        catalogueRequests.push({ success, failure });
        return;
      }
      callPanelServer(method, args, success, failure);
    };
  }
  panel.dispatchDOMContentLoaded();
  setMode(panel, 'positions');
  panel.getElement('projectKey').value = projectKey;
  panel.call('onProjectChanged');
  selectTopvisorDates(panel);
  return { panel, submissions, gscDateRequests, catalogue, catalogueRequests };
}

function setMode(panel, mode) {
  panel.getElement('reportType').value = mode;
  panel.call('updateForm');
}

function selectTopvisorDates(panel) {
  for (const date of dates) panel.call('selectPositionDate', date);
  assert.equal(panel.getState().positionPreflightState, 'ready');
}

function setOptIn(panel, enabled) {
  panel.getElement('positionsGscEnabled').checked = enabled;
  panel.call('onPositionsGscChanged');
}

function selectGsc(panel, property = urlPrefix, calendarMonth = month) {
  panel.getElement('positionsGscProperty').value = property;
  panel.getElement('positionsGscMonth').value = calendarMonth;
}

const sidebarElements = parseSidebarHtmlSnapshot(
  readFileSync(new URL('../../src/apps-script/Sidebar.html', import.meta.url), 'utf8')
).elementSpecs;

function dispatchInlineEvent(panel, id, event) {
  assert.equal(panel.getElement(id).disabled, false);
  const handler = sidebarElements.find(item => item.attrs.id === id)?.attrs[event];
  assert.ok(handler, `Expected ${event} on #${id}`);
  vm.runInContext(handler, panel.context);
}

function selectManualDates(panel, dates = manualDates) {
  panel.getElement('positionsGscFrom').value = dates.period_from;
  panel.getElement('positionsGscTo').value = dates.period_to;
  panel.getElement('positionsGscComparisonFrom').value = dates.comparison_from;
  panel.getElement('positionsGscComparisonTo').value = dates.comparison_to;
}

function captureNewHistorySheet(server) {
  let headers;
  const rows = [];
  const sheet = {
    appendRow: row => { headers = [...row]; },
    setFrozenRows: count => { assert.equal(count, 1); },
    getLastColumn: () => headers.length,
    insertRowsBefore: (row, count) => { assert.deepEqual([row, count], [2, 1]); },
    getRange: (row, column, height, width) => {
      assert.deepEqual([column, height, width], [1, 1, headers.length]);
      if (row === 1) return { getDisplayValues: () => [headers] };
      assert.equal(row, 2);
      return { setValues: ([values]) => rows.push(Object.fromEntries(headers.map((key, i) => [key, values[i]]))) };
    }
  };
  server.context.SpreadsheetApp = {
    flush() {},
    getActiveSpreadsheet: () => ({
      getSheetByName: () => null,
      insertSheet: name => {
        assert.equal(name, 'История отчётов');
        return sheet;
      }
    })
  };
  server.context.LockService = {
    getDocumentLock: () => ({ waitLock() {}, hasLock: () => true, releaseLock() {} })
  };
  return rows;
}

test('Positions opt-in reaches the report webhook with explicit input, preserving polling and History', () => {
  const warning = 'Данные GSC недоступны.';
  let requestId;
  let polls = 0;
  const server = createCodeGsSandbox({
    target: 'candidate',
    scriptProperties: { N8N_SEO_WEBHOOK_URL: reportUrl, N8N_SEO_REPORT_STATUS_URL: pollUrl },
    urlFetchHandler: (url, request) => {
      if (url === reportUrl) {
        assert.equal(request.method, 'post');
        const payload = JSON.parse(request.payload);
        requestId = payload.request_id;
        assert.ok(requestId);
        assert.deepEqual(payload.positions_gsc_request, { site_property: urlPrefix, calendar_month: month });
        assert.equal(payload.project_key, projectKey);
        assert.equal(payload.period_from, dates[0]);
        assert.equal(payload.period_to, dates[1]);
        for (const field of ['gsc_property', 'traffic_month', 'month']) assert.equal(payload[field], null);
        assert.equal(Object.hasOwn(payload, 'positions_gsc_snapshot'), false);
        return { statusCode: 202, body: { status: 'accepted', request_id: requestId } };
      }
      assert.equal(url, pollUrl + '?request_id=' + requestId);
      assert.equal(request.method, 'get');
      assert.equal(request.payload, undefined);
      polls++;
      return polls === 1
        ? { statusCode: 200, body: { job_status: 'running' } }
        : { statusCode: 200, body: {
            job_status: 'done', status: 'success', result_url: workbook, execution_id: '1001', warnings: [warning]
          } };
    }
  });
  const history = captureNewHistorySheet(server);
  const { panel, submissions, gscDateRequests } = makePanel({ send: data => server.call('runSeoReport', data) });
  assert.equal(panel.getElement('positionsGscOptions').classList.contains('hidden'), true);
  setOptIn(panel, true);
  assert.equal(panel.getElement('positionsGscOptions').classList.contains('hidden'), false);
  assert.deepEqual(panel.getElement('positionsGscProperty').options.map(option => option.value),
    ['', urlPrefix, alternateCase, domain, unsupportedPrefix]);
  selectGsc(panel);
  panel.call('submitReport');

  assert.equal(submissions.length, 1);
  assert.equal(polls, 2);
  assert.deepEqual(gscDateRequests, []);
  assert.equal(history.length, 1);
  assert.equal(history[0].execution_id, '1001');
  assert.equal(history[0].report_type, 'positions');
  assert.equal(history[0].project_key, projectKey);
  assert.equal(history[0].period, dates.join(' → '));
  assert.equal(history[0].status, 'success');
  assert.equal(history[0].warnings, 'Данные Google Search Console недоступны.');
  assert.equal(history[0].result_url, workbook);
  assert.match(panel.getElement('status').innerHTML, /Данные Google Search Console недоступны/);
  assert.ok(panel.getElement('status').innerHTML.includes(workbook));
  assert.deepEqual(server.blockedAttempts, []);
  assert.deepEqual(panel.blockedAttempts, []);
});

test('Positions requires an explicit catalogue resource and an independent valid month', () => {
  const { panel, submissions } = makePanel();
  setOptIn(panel, true);
  assert.equal(panel.getElement('positionsGscMonth').value, '');
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите ресурс.*из списка/i);
  selectGsc(panel, 'https://example.test/Shop/Page/');
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите ресурс.*из списка/i);
  selectGsc(panel, unsupportedPrefix);
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /без логина, параметров и фрагмента/i);
  selectGsc(panel, domain, '');
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите текущий календарный месяц/i);
  selectGsc(panel, domain, '2026-13');
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите текущий календарный месяц/i);
  assert.equal(submissions.length, 0);
  selectGsc(panel, domain);
  panel.call('submitReport');
  assert.deepEqual(submissions[0].positions_gsc_request, { site_property: domain, calendar_month: month });
});

test('Positions search keeps exact scope and case and requires an explicit selection even for a single match', () => {
  const { panel, submissions, gscDateRequests } = makePanel();
  setOptIn(panel, true);
  const search = panel.getElement('positionsGscSearch');
  const select = panel.getElement('positionsGscProperty');
  selectGsc(panel);
  search.value = 'example.test';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  assert.equal(select.value, '');
  assert.deepEqual(select.options.map(option => option.value).slice(1),
    [urlPrefix, alternateCase, domain, unsupportedPrefix]);

  search.value = alternateCase;
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  assert.equal(select.value, '');
  assert.deepEqual(select.options.map(option => option.value), ['', alternateCase]);
  assert.match(select.options[1].textContent, /https:\/\/Example\.TEST\/shop\/Page\//);
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите ресурс.*из списка/i);
  assert.equal(submissions.length, 0);

  select.value = alternateCase;
  panel.call('submitReport');
  assert.deepEqual(submissions[0].positions_gsc_request, {
    site_property: alternateCase, calendar_month: month
  });
  assert.deepEqual(gscDateRequests, []);

  search.value = 'sc-domain:EXAMPLE.TEST';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  assert.equal(select.value, '');
  assert.deepEqual(select.options.map(option => option.value), ['', domain]);
  search.value = 'missing.example.test';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  assert.equal(select.value, '');
  assert.deepEqual(select.options.map(option => option.value), ['']);
  assert.match(panel.getElement('positionsGscCatalogStatus').textContent, /ресурсы.*не найдены/i);
});

test('Positions sends only the active GSC date mode and keeps Topvisor dates independent', () => {
  const { panel, submissions } = makePanel();
  const server = createCodeGsSandbox({ target: 'candidate' });
  setOptIn(panel, true);
  selectGsc(panel);
  const mode = panel.getElement('positionsGscPeriodMode');
  assert.equal(mode.value, 'calendar');
  mode.value = 'explicit';
  dispatchInlineEvent(panel, 'positionsGscPeriodMode', 'onchange');
  assert.equal(panel.getElement('positionsGscCalendarFields').classList.contains('hidden'), true);
  assert.equal(panel.getElement('positionsGscExplicitFields').classList.contains('hidden'), false);
  selectManualDates(panel, { ...manualDates, comparison_to: manualDates.period_from });
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /до начала текущего/);
  assert.equal(submissions.length, 0);

  selectManualDates(panel);
  panel.call('submitReport');
  assert.deepEqual(submissions[0].positions_gsc_request, { site_property: urlPrefix, ...manualDates });
  assert.deepEqual([submissions[0].period_from, submissions[0].period_to], dates);
  assert.equal(server.call('validateFormData_', submissions[0]), true);
  const payload = server.call('buildPayload_', submissions[0]);
  assert.deepEqual(payload.positions_gsc_request, submissions[0].positions_gsc_request);
  assert.deepEqual([payload.period_from, payload.period_to], dates);

  mode.value = 'calendar';
  dispatchInlineEvent(panel, 'positionsGscPeriodMode', 'onchange');
  assert.equal(panel.getElement('positionsGscExplicitFields').classList.contains('hidden'), true);
  panel.call('submitReport');
  assert.deepEqual(submissions[1].positions_gsc_request, { site_property: urlPrefix, calendar_month: month });
  mode.value = 'explicit';
  dispatchInlineEvent(panel, 'positionsGscPeriodMode', 'onchange');
  panel.call('submitReport');
  assert.deepEqual(submissions[2].positions_gsc_request, submissions[0].positions_gsc_request);

  setOptIn(panel, false);
  assert.equal(mode.value, 'calendar');
  assert.equal(panel.getElement('positionsGscFrom').value, '');
  assert.equal(panel.getElement('positionsGscComparisonTo').value, '');
  panel.call('submitReport');
  assert.equal(Object.hasOwn(submissions[3], 'positions_gsc_request'), false);
});

test('opt-out and report-mode changes leave default Positions and composite requests intact', () => {
  const { panel, submissions } = makePanel();
  panel.call('submitReport');
  assert.equal(Object.hasOwn(submissions[0], 'positions_gsc_request'), false);
  setOptIn(panel, true);
  selectGsc(panel);
  setOptIn(panel, false);
  assert.equal(panel.getElement('positionsGscProperty').value, '');
  assert.equal(panel.getElement('positionsGscMonth').value, '');
  panel.call('submitReport');
  assert.deepEqual(submissions[1], submissions[0]);
  setOptIn(panel, true);
  selectGsc(panel);
  setMode(panel, 'tasks');
  assert.equal(panel.getElement('positionsGscFields').classList.contains('hidden'), true);
  assert.equal(panel.getElement('gscProperty').value, '');
  selectTopvisorDates(panel);
  panel.call('submitReport');
  assert.equal(submissions[2].report_type, 'tasks');
  assert.equal(submissions[2].project_key, projectKey);
  assert.equal(submissions[2].gsc_property, '');
  assert.equal(Object.hasOwn(submissions[2], 'positions_gsc_request'), false);
  setMode(panel, 'traffic');
  panel.getElement('gscProperty').value = domain;
  panel.call('onGscPropertyChanged');
  panel.call('submitReport');
  assert.equal(submissions[3].report_type, 'traffic');
  assert.equal(submissions[3].gsc_property, domain);
  assert.equal(Object.hasOwn(submissions[3], 'positions_gsc_request'), false);
  setMode(panel, 'positions');
  assert.equal(panel.getElement('positionsGscEnabled').checked, false);
  assert.equal(panel.getElement('positionsGscProperty').value, '');
  assert.equal(panel.getElement('positionsGscMonth').value, '');
  selectTopvisorDates(panel);
  panel.call('submitReport');
  assert.deepEqual(submissions[4], submissions[0]);
});

test('catalogue refresh is fail-closed for the opt-in and respects a concurrent profile change', () => {
  const { panel, submissions, catalogue, catalogueRequests } = makePanel({ deferCatalogue: true });
  setOptIn(panel, true);
  assert.equal(panel.getElement('positionsGscProperty').disabled, true);
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /дождитесь загрузки каталога/i);
  assert.equal(submissions.length, 0);

  panel.call('loadGscProperties');
  catalogueRequests[0].success(catalogue);
  assert.equal(panel.getElement('positionsGscProperty').disabled, true);
  catalogueRequests[1].failure(new Error('Синтетический сбой каталога.'));
  assert.equal(panel.getElement('positionsGscProperty').disabled, true);
  assert.match(panel.getElement('positionsGscCatalogStatus').textContent, /повторите обновление/i);
  panel.call('loadGscProperties');
  catalogueRequests[2].success(catalogue);
  assert.equal(panel.getElement('positionsGscProperty').disabled, false);

  panel.getElement('projectKey').value = alternateProjectKey;
  panel.call('onProjectChanged');
  setOptIn(panel, true);
  selectGsc(panel);
  let finishProjectRefresh;
  const callPanelServer = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (method === 'getTopvisorProjects') {
      finishProjectRefresh = success;
      return;
    }
    callPanelServer(method, args, success, failure);
  };
  panel.call('loadProjects');
  panel.call('loadGscProperties');
  panel.getElement('profileId').value = profile.profile_id;
  panel.call('onProfileChanged');
  catalogueRequests[3].success(catalogue);
  finishProjectRefresh(projectCatalogue);
  assert.equal(panel.getElement('projectKey').value, projectKey);
  assert.equal(panel.getElement('positionsGscEnabled').checked, false);
  assert.equal(panel.getElement('positionsGscProperty').value, '');
  assert.equal(panel.getElement('positionsGscMonth').value, '');
  assert.equal(panel.getElement('gscProperty').value, alternateCase);
  assert.equal(panel.call('isSelectedProfileDirty'), false);
  selectTopvisorDates(panel);
  panel.call('submitReport');
  assert.equal(submissions[0].project_key, projectKey);
  assert.equal(submissions[0].profile_id, profile.profile_id);
  assert.equal(Object.hasOwn(submissions[0], 'positions_gsc_request'), false);
});

test('Topvisor project changes through search and dropdown require a fresh Positions opt-in', () => {
  const { panel, submissions } = makePanel();
  const enabled = panel.getElement('positionsGscEnabled');
  const property = panel.getElement('positionsGscProperty');
  const calendar = panel.getElement('positionsGscMonth');

  setOptIn(panel, true);
  selectGsc(panel);
  panel.getElement('projectSearch').value = project.name;
  panel.call('filterProjects');
  panel.call('loadProjects');
  assert.equal(enabled.checked, true);
  assert.equal(property.value, urlPrefix);
  assert.equal(calendar.value, month);

  panel.getElement('projectSearch').value = alternateProject.name;
  panel.call('filterProjects');
  assert.equal(panel.getElement('projectKey').value, alternateProjectKey);
  assert.equal(enabled.checked, false);
  assert.equal(property.value, '');
  assert.equal(calendar.value, '');
  assert.equal(panel.getElement('positionsGscOptions').classList.contains('hidden'), true);
  selectTopvisorDates(panel);
  panel.call('submitReport');
  assert.equal(submissions[0].project_key, alternateProjectKey);
  assert.equal(Object.hasOwn(submissions[0], 'positions_gsc_request'), false);

  setOptIn(panel, true);
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите ресурс.*из списка/i);
  assert.equal(submissions.length, 1);
  selectGsc(panel, domain, '2026-07');
  panel.call('submitReport');
  assert.equal(submissions[1].project_key, alternateProjectKey);
  assert.deepEqual(submissions[1].positions_gsc_request, { site_property: domain, calendar_month: '2026-07' });

  panel.getElement('projectKey').value = projectKey;
  panel.call('onProjectChanged');
  assert.equal(enabled.checked, false);
  assert.equal(property.value, '');
  assert.equal(calendar.value, '');
  selectTopvisorDates(panel);
  panel.call('submitReport');
  assert.equal(submissions[2].project_key, projectKey);
  assert.equal(Object.hasOwn(submissions[2], 'positions_gsc_request'), false);
});

test('server admits only fields for the chosen Positions GSC mode and ignores stale data in other report types', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const stale = {
    positions_gsc_request: {
      site_property: ' SC-DOMAIN: Example.TEST ', calendar_month: month, extra: 'synthetic-extra'
    },
    positions_gsc_snapshot: { site_property: domain, gsc_available: true }
  };
  const defaultPayload = server.call('buildPayload_', positions);
  assert.deepEqual(server.call('buildPayload_', { ...positions, ...stale }), {
    ...defaultPayload, positions_gsc_request: { site_property: domain, calendar_month: month }
  });
  const extended = { site_property: urlPrefix, ...manualDates, extra: 'synthetic-extra' };
  assert.deepEqual(server.call('buildPayload_', { ...positions, positions_gsc_request: extended }), {
    ...defaultPayload, positions_gsc_request: { site_property: urlPrefix, ...manualDates }
  });
  assert.deepEqual(server.call('buildPayload_', { ...positions, positions_gsc_snapshot: stale.positions_gsc_snapshot }),
    defaultPayload);

  for (const form of [traffic, { ...positions, report_type: 'tasks' }]) {
    const formWithStale = { ...form, ...stale, positions_gsc_request: { invalid: true } };
    assert.equal(server.call('validateFormData_', formWithStale), true);
    assert.deepEqual(server.call('buildPayload_', formWithStale), server.call('buildPayload_', form));
  }
  assert.equal(server.call('buildPayload_', traffic).gsc_property, unsupportedPrefix);
});

test('manual Positions checks strict ISO dates, ordering and mode exclusivity before the report webhook', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const request = { site_property: urlPrefix, ...manualDates };
  const invalidRequests = [
    [{ calendar_month: month }, 'POSITIONS_GSC_REQUEST_INVALID'],
    [{ calendar_month: '' }, 'POSITIONS_GSC_REQUEST_INVALID'],
    [{ period_from: undefined }, 'POSITIONS_GSC_PERIOD_REQUIRED'],
    [{ comparison_to: '' }, 'POSITIONS_GSC_COMPARISON_REQUIRED'],
    [{ period_from: '2026-02-29' }, 'POSITIONS_GSC_PERIOD_FORMAT_INVALID'],
    [{ period_from: '2026-10-18T00:00:00Z' }, 'POSITIONS_GSC_PERIOD_FORMAT_INVALID'],
    [{ period_from: '0000-01-01' }, 'POSITIONS_GSC_PERIOD_FORMAT_INVALID'],
    [{ comparison_from: ' 2026-09-18' }, 'POSITIONS_GSC_COMPARISON_FORMAT_INVALID'],
    [{ period_to: '2026-10-17' }, 'POSITIONS_GSC_PERIOD_RANGE_INVALID'],
    [{ comparison_to: '2026-09-17' }, 'POSITIONS_GSC_COMPARISON_RANGE_INVALID'],
    [{ comparison_to: manualDates.period_from }, 'POSITIONS_GSC_COMPARISON_NOT_EARLIER'],
    [{ comparison_from: '2026-11-18', comparison_to: '2026-12-17' }, 'POSITIONS_GSC_COMPARISON_NOT_EARLIER']
  ];
  for (const [override, errorCode] of invalidRequests) {
    const input = { ...positions, positions_gsc_request: { ...request, ...override } };
    assert.throws(() => server.call('runSeoReport', input), { errorCode });
    assert.throws(() => server.call('buildPayload_', input), { errorCode });
  }
  const older = {
    site_property: urlPrefix,
    period_from: '0004-02-29', period_to: '0004-02-29',
    comparison_from: '0001-01-01', comparison_to: '0001-01-01'
  };
  assert.deepEqual(server.call('buildPayload_', { ...positions, positions_gsc_request: older })
    .positions_gsc_request, older);
  assert.deepEqual(server.urlFetchCalls, []);
  assert.deepEqual(server.blockedAttempts, []);
});

test('server rejects an invalid explicit opt-in before a report webhook can run', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const request = { site_property: urlPrefix, calendar_month: month };
  const invalidForms = [
    [null, 'POSITIONS_GSC_REQUEST_INVALID'],
    [[], 'POSITIONS_GSC_REQUEST_INVALID'],
    [{ calendar_month: month }, 'GSC_PROPERTY_REQUIRED'],
    ...[
      unsupportedPrefix, 'https://example.test/#fragment', 'https://user@example.test/',
      'https://example.test/a b', 'https://example.test/back\\slash', 'sc-domain:a@b.test'
    ].map(site_property => [{ ...request, site_property }, 'GSC_PROPERTY_INVALID']),
    ...[undefined, 202608, '2026-13', '2026-08-01', '0999-12']
      .map(calendar_month => [{ ...request, calendar_month }, 'MONTH_INVALID'])
  ];
  for (const [positions_gsc_request, errorCode] of invalidForms) {
    const input = { ...positions, positions_gsc_request };
    assert.throws(() => server.call('runSeoReport', input), { errorCode });
    assert.throws(() => server.call('buildPayload_', input), { errorCode });
  }
  assert.deepEqual(server.urlFetchCalls, []);
  assert.deepEqual(server.blockedAttempts, []);
});


test('Positions typeahead shows clickable scope identities and ignores stale project/catalogue buttons', () => {
  const { panel } = makePanel();
  setOptIn(panel, true);
  panel.getElement('positionsGscSearch').value = 'example.test';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  const box = panel.getElement('positionsGscSuggestions');
  assert.equal(box.classList.contains('hidden'), false);
  assert.equal(box.children.length, 4);
  assert.match(box.children[0].textContent, /https:\/\/Example\.TEST\/Shop\/Page\//);
  box.children[1].onclick();
  assert.equal(panel.getElement('positionsGscProperty').value, alternateCase);
  assert.equal(panel.getElement('positionsGscSearch').value, alternateCase);
  assert.equal(box.classList.contains('hidden'), true);

  panel.getElement('positionsGscSearch').value = 'example';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  const staleProjectButton = box.children[0];
  panel.getElement('projectKey').value = alternateProjectKey;
  panel.call('onProjectChanged');
  setOptIn(panel, true);
  staleProjectButton.onclick();
  assert.equal(panel.getElement('positionsGscProperty').value, '');
  panel.getElement('projectKey').value = projectKey;
  panel.call('onProjectChanged');
  setOptIn(panel, true);
  staleProjectButton.onclick();
  assert.equal(panel.getElement('positionsGscProperty').value, '');
  panel.getElement('positionsGscSearch').value = 'example';
  dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
  const staleCatalogueButton = box.children[0];
  panel.call('loadGscProperties');
  staleCatalogueButton.onclick();
  assert.equal(panel.getElement('positionsGscProperty').value, '');
});

test('Positions infers a sole exact site scope but keeps competing domain, protocol and path choices explicit', () => {
  for (const scenario of [
    { url: urlPrefix, properties: [urlPrefix, alternateCase], expected: urlPrefix },
    { url: 'example.test', properties: [domain], expected: domain },
    { url: urlPrefix, properties: [urlPrefix, domain], expected: '' },
    { url: 'example.test', properties: ['https://example.test/', 'http://example.test/'], expected: '' },
    { url: 'https://Example.TEST/shop/Page/', properties: [urlPrefix], expected: '' },
    { url: 'https://Example.TEST/Shop/PageExtra/', properties: [urlPrefix], expected: '' },
    { url: 'https://other.example.test/', properties: [domain], expected: domain },
    { url: 'https://notexample.test/', properties: [domain], expected: '' },
    { url: 'https://example.test.evil.test/', properties: [domain], expected: '' },
    { url: 'https://www.example.test/', properties: [domain, 'https://www.example.test/'], expected: '' },
    { url: urlPrefix, properties: ['https://Example.TEST/Shop'], expected: 'https://Example.TEST/Shop' },
    { url: 'https://user@example.test/', properties: [domain], expected: '' }
  ]) {
    const { panel } = makePanel({ projectUrl: scenario.url, properties: scenario.properties });
    setOptIn(panel, true);
    assert.equal(panel.getElement('positionsGscProperty').value, scenario.expected, scenario.url);
  }
});

test('Positions inference after catalogue load uses the active project and preserves a manual choice on refresh', () => {
  const { panel, catalogue, catalogueRequests } = makePanel({
    deferCatalogue: true, projectUrl: urlPrefix, properties: [urlPrefix]
  });
  setOptIn(panel, true);
  catalogueRequests[0].success(catalogue);
  assert.equal(panel.getElement('positionsGscProperty').value, urlPrefix);
  panel.call('loadGscProperties');
  catalogueRequests[1].success({ properties: [{ siteProperty: domain }, { siteProperty: urlPrefix }] });
  assert.equal(panel.getElement('positionsGscProperty').value, urlPrefix);
  panel.call('loadGscProperties');
  panel.getElement('projectKey').value = alternateProjectKey;
  panel.call('onProjectChanged');
  setOptIn(panel, true);
  catalogueRequests[2].success(catalogue);
  assert.equal(panel.getElement('positionsGscProperty').value, '');
});

test('Positions explicit single period is sent through Apps Script without stale comparison or changed Topvisor dates', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const { panel, submissions } = makePanel();
  setOptIn(panel, true);
  selectGsc(panel);
  panel.getElement('positionsGscPeriodMode').value = 'explicit';
  dispatchInlineEvent(panel, 'positionsGscPeriodMode', 'onchange');
  panel.call('copyPositionsGscCurrentDates');
  assert.deepEqual([panel.getElement('positionsGscFrom').value, panel.getElement('positionsGscTo').value], dates);
  selectManualDates(panel);
  panel.getElement('positionsGscCompareEnabled').checked = false;
  dispatchInlineEvent(panel, 'positionsGscCompareEnabled', 'onchange');
  assert.equal(panel.getElement('positionsGscComparisonFields').classList.contains('hidden'), true);
  assert.equal(panel.getElement('positionsGscCurrentOnlyHelp').classList.contains('hidden'), false);
  assert.equal(panel.getElement('positionsGscComparisonFrom').disabled, true);
  panel.call('submitReport');
  const expected = { site_property: urlPrefix, period_from: manualDates.period_from, period_to: manualDates.period_to };
  assert.deepEqual(submissions[0].positions_gsc_request, expected);
  assert.deepEqual(server.call('buildPayload_', submissions[0]).positions_gsc_request, expected);
  assert.deepEqual([submissions[0].period_from, submissions[0].period_to], dates);
  panel.getElement('positionsGscCompareEnabled').checked = true;
  dispatchInlineEvent(panel, 'positionsGscCompareEnabled', 'onchange');
  panel.call('submitReport');
  assert.deepEqual(submissions[1].positions_gsc_request, { site_property: urlPrefix, ...manualDates });
  selectManualDates(panel, { ...manualDates, comparison_from: '', comparison_to: '' });
  panel.call('submitReport');
  assert.deepEqual(server.call('buildPayload_', submissions[2]).positions_gsc_request, expected);
  selectManualDates(panel, { ...manualDates, comparison_from: '', comparison_to: manualDates.comparison_to });
  panel.call('submitReport');
  assert.equal(submissions.length, 3);
  assert.match(panel.getElement('status').textContent, /обе даты/i);
});

test('Apps Script accepts omitted/blank comparison together and rejects a partial comparison', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const current = { site_property: domain, period_from: '2026-09-27', period_to: '2026-10-27' };
  for (const request of [current, { ...current, comparison_from: '', comparison_to: '' }]) {
    const form = { ...positions, positions_gsc_request: request };
    assert.equal(server.call('validateFormData_', form), true);
    assert.deepEqual(server.call('buildPayload_', form).positions_gsc_request, current);
  }
  for (const comparison of [{ comparison_from: '2026-08-27' }, { comparison_to: '2026-09-26' }]) {
    assert.throws(() => server.call('buildPayload_', { ...positions, positions_gsc_request: { ...current, ...comparison } }),
      { errorCode: 'POSITIONS_GSC_COMPARISON_REQUIRED' });
  }
});


test('Positions retries inference after deferred Topvisor metadata without replacing operator choices', () => {
  for (const mode of ['automatic', 'manual', 'search', 'opt-out', 'project-change']) {
    const { panel } = makePanel({ projectUrl: urlPrefix, properties: [urlPrefix, alternateCase] });
    const requests = [];
    const callPanelServer = panel.context.callPanelServer;
    panel.context.callPanelServer = (method, args, success, failure) => {
      if (method === 'getTopvisorProjects') {
        requests.push({ success, failure });
        return;
      }
      callPanelServer(method, args, success, failure);
    };
    panel.call('loadProjects');
    setOptIn(panel, true);
    assert.equal(panel.getElement('positionsGscProperty').value, '', mode);
    if (mode === 'manual') panel.call('selectPositionsGscPropertyFromSearch', alternateCase);
    if (mode === 'search') {
      panel.getElement('positionsGscSearch').value = 'example';
      dispatchInlineEvent(panel, 'positionsGscSearch', 'oninput');
    }
    if (mode === 'opt-out') setOptIn(panel, false);
    if (mode === 'project-change') {
      panel.getElement('projectKey').value = alternateProjectKey;
      panel.call('onProjectChanged');
      setOptIn(panel, true);
    }
    // Only the latest catalogue may resolve a pending inference.
    panel.call('loadProjects');
    requests[0].success({ projects: [{ ...project, url: urlPrefix }, alternateProject] });
    assert.equal(panel.getElement('positionsGscProperty').value, mode === 'manual' ? alternateCase : '', mode);
    requests[1].success({ projects: [{ ...project, url: urlPrefix }, alternateProject] });
    assert.equal(panel.getElement('positionsGscProperty').value,
      mode === 'automatic' ? urlPrefix : mode === 'manual' ? alternateCase : '', mode);
    if (mode === 'search') assert.equal(panel.getElement('positionsGscSearch').value, 'example');
    if (mode === 'opt-out') assert.equal(panel.getElement('positionsGscEnabled').checked, false);
    if (mode === 'project-change') assert.equal(panel.getElement('projectKey').value, alternateProjectKey);
  }
});
