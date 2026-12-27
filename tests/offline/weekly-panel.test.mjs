import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCodeGsSandbox, createSidebarSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const weekly = {
  report_type: 'weekly',
  task_sheet_url: 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER/edit#gid=12',
  period_from: '2026-10-29',
  period_to: '2026-11-04',
  weekly_task_date_basis: 'interval_overlap',
  weekly_plan_from: '2026-11-05',
  weekly_plan_to: '2026-11-11'
};
const reportWebhook = 'https://n8n.example.test/webhook/report';
const statusWebhook = 'https://n8n.example.test/webhook/status';
const docUrl = 'https://docs.google.com/document/d/SYNTHETIC_WEEKLY/edit';
const companionUrl = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_UNEXPECTED_COMPANION/edit';
const profile = {
  profile_id: 'synthetic-profile',
  profile_name: 'Synthetic profile',
  topvisor_project_key: 'tv1:101',
  gsc_property: 'sc-domain:example.test',
  task_sheet_url: weekly.task_sheet_url
};

function createWeeklyPanel(send, discover = () => ({})) {
  const providerDateCalls = [];
  const panel = createSidebarSandbox({
    target: 'candidate',
    rpcHandlers: {
      getTopvisorProjects: () => ({ projects: [{ project_key: profile.topvisor_project_key, name: 'Synthetic project' }] }),
      getGscProperties: () => ({ properties: [{ siteProperty: profile.gsc_property }] }),
      getSeoProjectProfiles: () => ({ profiles: [profile] }),
      getTopvisorPositionDates: () => providerDateCalls.push('positions'),
      getGscAvailableDates: () => providerDateCalls.push('traffic'),
      getReportCalendarMarks: () => providerDateCalls.push('calendar'),
      runSeoReport: send,
      getWeeklyPlanBlocks: discover
    }
  });
  panel.dispatchDOMContentLoaded();
  panel.getElement('reportType').value = 'weekly';
  panel.call('updateForm');
  panel.getElement('profileId').value = profile.profile_id;
  panel.call('onProfileChanged');
  return { panel, providerDateCalls };
}

function fillWeeklyDates(panel) {
  panel.getElement('weeklyFrom').value = weekly.period_from;
  panel.getElement('weeklyTo').value = weekly.period_to;
}

test('weekly submission uses the tracker, the exact cross-month dates and one existing poll and History path', () => {
  let requestId;
  const server = createCodeGsSandbox({
    target: 'candidate',
    scriptProperties: { N8N_SEO_WEBHOOK_URL: reportWebhook, N8N_SEO_REPORT_STATUS_URL: statusWebhook },
    urlFetchHandler: (url, request) => {
      if (url === reportWebhook) {
        const { request_id, ...payload } = JSON.parse(request.payload);
        assert.equal(request.method, 'post');
        assert.ok(request_id);
        requestId = request_id;
        assert.deepEqual(payload, { ...weekly, source: 'google_apps_script' });
        return { statusCode: 202, body: { status: 'accepted', request_id } };
      }
      assert.equal(url, statusWebhook + '?request_id=' + requestId);
      assert.equal(request.method, 'get');
      return { statusCode: 200, body: {
        job_status: 'done', status: 'success', report_type: 'weekly', result_url: docUrl,
        project_name: '=FORMULA_CANARY()',
        warnings: ['У двух задач отсутствуют даты.'],
        storage_folder_url: 'https://drive.google.com/drive/folders/SYNTHETIC_UNUSED',
        module_results: [{ report_type: 'traffic', status: 'success', result_url: companionUrl }]
      } };
    }
  });
  let headers;
  const history = [];
  const sheet = {
    appendRow: row => { headers = [...row]; },
    setFrozenRows() {},
    insertRowsBefore() {},
    getLastColumn: () => headers.length,
    getRange: row => row === 1
      ? { getDisplayValues: () => [headers] }
      : { setValues: ([values]) => history.push(Object.fromEntries(headers.map((key, i) => [key, values[i]]))) }
  };
  server.context.SpreadsheetApp = {
    flush() {},
    getActiveSpreadsheet: () => ({ getSheetByName: () => null, insertSheet: () => sheet })
  };
  server.context.LockService = {
    getDocumentLock: () => ({ waitLock() {}, hasLock: () => true, releaseLock() {} })
  };
  const { panel, providerDateCalls } = createWeeklyPanel(data => server.call('runSeoReport', data));

  assert.equal(panel.getElement('taskSheetUrl').value, weekly.task_sheet_url);
  for (const id of ['projectFields', 'gscPropertyFields', 'periodFields', 'monthFields', 'tasksBlockSelectionFields']) {
    assert.equal(panel.getElement(id).classList.contains('hidden'), true, id);
  }
  assert.equal(panel.getElement('weeklyFields').classList.contains('hidden'), false);
  fillWeeklyDates(panel);
  panel.getElement('weeklyTaskDateBasis').value = weekly.weekly_task_date_basis;
  panel.getElement('weeklyPlanFrom').value = weekly.weekly_plan_from;
  panel.getElement('weeklyPlanTo').value = weekly.weekly_plan_to;
  panel.call('submitReport');

  assert.deepEqual(providerDateCalls, []);
  assert.equal(server.urlFetchCalls.length, 2);
  assert.equal(history.length, 1);
  assert.equal(history[0].project_key, 'weekly:tracker:SYNTHETIC_TRACKER');
  assert.equal(history[0].period, `${weekly.period_from} → ${weekly.period_to}`);
  assert.equal(history[0].result_url, docUrl);
  assert.equal(history[0].project_name, "'=FORMULA_CANARY()");
  const output = panel.getElement('status').innerHTML;
  assert.ok(output.includes(docUrl));
  assert.match(output, /У двух задач отсутствуют даты/);
  assert.ok(!output.includes(companionUrl));
  assert.doesNotMatch(output, /Открыть папку/);
  assert.deepEqual(server.blockedAttempts, []);
  assert.deepEqual(panel.blockedAttempts, []);
});

test('weekly date basis is explicit and a plan needs both later dates', () => {
  const submissions = [];
  const { panel } = createWeeklyPanel(data => {
    submissions.push(JSON.parse(JSON.stringify(data)));
    return { status: 'success', resultUrl: docUrl };
  });
  fillWeeklyDates(panel);
  assert.equal(panel.getElement('weeklyTaskDateBasis').value, '');
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите правило отбора/i);
  panel.getElement('weeklyTaskDateBasis').value = 'end_date';
  panel.getElement('weeklyPlanFrom').value = weekly.period_to;
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /укажите обе корректные даты/i);
  panel.getElement('weeklyPlanTo').value = weekly.weekly_plan_to;
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /после окончания отчётного периода/i);
  assert.equal(submissions.length, 0);

  panel.getElement('weeklyPlanFrom').value = '';
  panel.getElement('weeklyPlanTo').value = '';
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].weekly_task_date_basis, 'end_date');
  assert.ok(!Object.hasOwn(submissions[0], 'month'));
});

test('weekly server validation uses a canonical tracker and forwards only weekly fields', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const { weekly_plan_from, weekly_plan_to, ...weeklyWithoutPlan } = weekly;
  assert.deepEqual(server.call('buildPayload_', {
    ...weeklyWithoutPlan, month: '2026-11', project_key: profile.topvisor_project_key, gsc_property: profile.gsc_property,
    profile_id: profile.profile_id, tasks_resolution_opt_in: true
  }), { ...weeklyWithoutPlan, source: 'google_apps_script' });

  const invalid = [
    [{ task_sheet_url: '' }, 'TASK_SHEET_URL_INVALID'],
    [{ task_sheet_url: 'https://docs.google.com/spreadsheets/' }, 'TASK_SHEET_URL_INVALID'],
    [{ period_from: '2026-10-32' }, 'PERIOD_FORMAT_INVALID'],
    [{ period_from: '2026-11-05' }, 'PERIOD_RANGE_INVALID'],
    [{ weekly_task_date_basis: '' }, 'WEEKLY_DATE_BASIS_REQUIRED'],
    [{ weekly_plan_to: '' }, 'WEEKLY_PLAN_PERIOD_REQUIRED'],
    [{ weekly_plan_from: weekly.period_to }, 'WEEKLY_PLAN_PERIOD_OVERLAP'],
    [{ weekly_plan_to: '2026-11-00' }, 'PERIOD_FORMAT_INVALID']
  ];
  for (const [update, errorCode] of invalid) {
    assert.throws(() => server.call('runSeoReport', { ...weekly, ...update }), { errorCode });
  }
  assert.throws(() => server.call('normalizeN8nReportResponse_', { status: 'success' }, 200, weekly), {
    errorCode: 'N8N_RESULT_URL_MISSING'
  });
  assert.deepEqual(server.urlFetchCalls, []);
});


const weeklyCandidates = {
  source_token: 'sha256:' + 'a'.repeat(64),
  blocks: [
    { heading: 'Ноябрь - Декабрь', row: 5, task_count: 8 },
    { heading: 'Ноябрь - Декабрь', row: 25, task_count: 17 }
  ],
  truncated: false
};

test('Weekly discovery polls read-only without dates, file or History, and normalizes candidates', () => {
  let requestId;
  const server = createCodeGsSandbox({ target: 'candidate',
    scriptProperties: { N8N_SEO_WEBHOOK_URL: reportWebhook, N8N_SEO_REPORT_STATUS_URL: statusWebhook },
    urlFetchHandler: (url, request) => {
      if (url === reportWebhook) {
        const { request_id, ...payload } = JSON.parse(request.payload);
        requestId = request_id;
        assert.deepEqual(payload, { report_type: 'weekly', task_sheet_url: weekly.task_sheet_url,
          weekly_plan_discovery: true, source: 'google_apps_script' });
        return { statusCode: 202, body: { status: 'accepted', request_id } };
      }
      assert.equal(url, statusWebhook + '?request_id=' + requestId);
      return { statusCode: 200, body: { status: 'success', job_status: 'done', report_type: 'weekly',
        weekly_plan_discovery: true, weekly_plan_candidates: weeklyCandidates } };
    }
  });
  let historyCalls = 0;
  server.context.appendReportHistory_ = () => { historyCalls += 1; return { ok: true }; };
  const result = server.call('getWeeklyPlanBlocks', { ...weekly, project_key: profile.topvisor_project_key });
  assert.equal(result.status, 'success');
  assert.equal(result.weeklyPlanDiscovery, true);
  assert.deepEqual(result.weeklyPlanCandidates, weeklyCandidates);
  assert.equal(result.resultUrl, null);
  assert.equal(historyCalls, 0);
  assert.deepEqual(server.blockedAttempts, []);
  assert.throws(() => server.call('normalizeN8nReportResponse_', { status: 'success' }, 200,
    { report_type: 'weekly', weekly_plan_discovery: true }), { errorCode: 'WEEKLY_PLAN_DISCOVERY_INVALID' });
});

test('Weekly discovers duplicate headings before report creation and forwards only the selected source-bound block', () => {
  const submissions = [];
  const discoveries = [];
  const { panel } = createWeeklyPanel(data => {
    submissions.push(JSON.parse(JSON.stringify(data)));
    return { status: 'success', resultUrl: docUrl, weeklyPlanCandidates: weeklyCandidates };
  }, data => {
    discoveries.push(JSON.parse(JSON.stringify(data)));
    return { status: 'success', weeklyPlanDiscovery: true, weeklyPlanCandidates: weeklyCandidates };
  });
  panel.getElement('weeklyPlanMode').value = 'block';
  panel.call('renderWeeklyPlanMode');
  assert.equal(panel.getElement('weeklyPlanDateFields').classList.contains('hidden'), true);
  panel.call('loadWeeklyPlanBlocks');
  assert.deepEqual(discoveries, [{ task_sheet_url: weekly.task_sheet_url }]);
  assert.deepEqual(submissions, []);
  const options = panel.getElement('weeklyPlanBlock').options;
  assert.equal(options.length, 3);
  assert.match(options[1].textContent, /строка 5/);
  assert.match(options[2].textContent, /строка 25/);
  fillWeeklyDates(panel);
  panel.getElement('weeklyTaskDateBasis').value = 'end_date';
  panel.getElement('weeklyPlanFrom').value = 'invalid ignored date';
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /выберите блок плана/);
  panel.getElement('weeklyPlanBlock').value = '25';
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].weekly_plan_block, { heading: 'Ноябрь - Декабрь', row: 25, source_token: weeklyCandidates.source_token });
  assert.equal(submissions[0].weekly_plan_from, '');
  const server = createCodeGsSandbox({ target: 'candidate' });
  assert.deepEqual(server.call('buildPayload_', submissions[0]).weekly_plan_block, submissions[0].weekly_plan_block);
  assert.ok(!Object.hasOwn(server.call('buildPayload_', submissions[0]), 'weekly_plan_from'));
});

test('Weekly discards late discovery and selected blocks when the tracker or tab changes', () => {
  const { panel } = createWeeklyPanel(() => ({ status: 'success', resultUrl: docUrl }));
  const pending = [];
  const baseCall = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (method === 'getWeeklyPlanBlocks') { pending.push({ args, success, failure }); return; }
    baseCall(method, args, success, failure);
  };
  panel.getElement('weeklyPlanMode').value = 'block';
  panel.call('loadWeeklyPlanBlocks');
  assert.equal(panel.getElement('weeklyPlanRefresh').disabled, true);
  panel.getElement('taskSheetUrl').value = weekly.task_sheet_url.replace('gid=12', 'gid=13');
  panel.call('markProfileDirty');
  pending[0].success({ status: 'success', weeklyPlanDiscovery: true, weeklyPlanCandidates: weeklyCandidates });
  assert.equal(panel.getElement('weeklyPlanRefresh').disabled, false);
  assert.equal(panel.getElement('weeklyPlanBlock').options.length, 1);
  assert.equal(panel.getElement('weeklyPlanMode').value, 'dates');
  panel.getElement('weeklyPlanMode').value = 'block';
  panel.call('loadWeeklyPlanBlocks');
  pending[1].success({ status: 'success', weeklyPlanDiscovery: true, weeklyPlanCandidates: weeklyCandidates });
  panel.getElement('weeklyPlanBlock').value = '25';
  panel.getElement('taskSheetUrl').value = weekly.task_sheet_url.replace('SYNTHETIC_TRACKER', 'OTHER_TRACKER');
  panel.call('markProfileDirty');
  assert.equal(panel.getElement('weeklyPlanBlock').value, '');
  assert.equal(panel.getElement('weeklyPlanBlock').disabled, true);
});

test('Weekly refreshes stale choices and offers validated manual recovery when discovery fails', () => {
  const refreshed = { ...weeklyCandidates, source_token: 'sha256:' + 'b'.repeat(64) };
  const submissions = [];
  const { panel } = createWeeklyPanel(data => {
    submissions.push(JSON.parse(JSON.stringify(data)));
    return { status: 'error', message: 'Трекер изменился.', errorCode: 'WEEKLY_PLAN_BLOCK_STALE', weeklyPlanCandidates: refreshed };
  }, () => ({ status: 'success', weeklyPlanDiscovery: true, weeklyPlanCandidates: weeklyCandidates }));
  fillWeeklyDates(panel);
  panel.getElement('weeklyTaskDateBasis').value = 'end_date';
  panel.getElement('weeklyPlanMode').value = 'block';
  panel.call('loadWeeklyPlanBlocks');
  panel.getElement('weeklyPlanBlock').value = '25';
  panel.call('submitReport');
  assert.equal(panel.getElement('weeklyPlanBlock').value, '');
  assert.match(panel.getElement('weeklyPlanBlockStatus').textContent, /Трекер изменился/);
  panel.call('submitReport');
  assert.equal(submissions.length, 1);
  panel.getElement('weeklyPlanMode').value = 'manual';
  panel.getElement('weeklyPlanHeading').value = 'Ноябрь - Декабрь';
  panel.getElement('weeklyPlanRow').value = '0';
  panel.call('submitReport');
  assert.match(panel.getElement('status').textContent, /номер строки/);
  panel.getElement('weeklyPlanRow').value = '25';
  panel.call('submitReport');
  assert.deepEqual(submissions[1].weekly_plan_block, { heading: 'Ноябрь - Декабрь', row: 25 });
  const server = createCodeGsSandbox({ target: 'candidate' });
  for (const invalid of [null, {}, { heading: 'x', row: 0 }, { heading: 'x', source_token: '' }]) {
    assert.throws(() => server.call('buildPayload_', { ...weekly, weekly_plan_from: '', weekly_plan_to: '', weekly_plan_block: invalid }),
      { errorCode: 'WEEKLY_PLAN_BLOCK_INVALID' });
  }
  assert.throws(() => server.call('buildPayload_', { ...weekly, weekly_plan_block: { heading: 'x' } }),
    { errorCode: 'WEEKLY_PLAN_BLOCK_CONFLICT' });
});


test('Weekly report callbacks cannot overwrite a newer catalog after an A-B-A source switch or refresh', () => {
  let catalog = weeklyCandidates;
  const { panel } = createWeeklyPanel(() => ({}), () => ({ status: 'success', weeklyPlanDiscovery: true, weeklyPlanCandidates: catalog }));
  const pending = [];
  const baseCall = panel.context.callPanelServer;
  panel.context.callPanelServer = (method, args, success, failure) => {
    if (method === 'runSeoReport') { pending.push({ args, success, failure }); return; }
    baseCall(method, args, success, failure);
  };
  fillWeeklyDates(panel);
  panel.getElement('weeklyTaskDateBasis').value = 'end_date';
  const choose = () => {
    panel.getElement('weeklyPlanMode').value = 'block';
    panel.call('loadWeeklyPlanBlocks');
    panel.getElement('weeklyPlanBlock').value = '25';
  };
  choose();
  panel.call('submitReport');
  panel.getElement('taskSheetUrl').value = weekly.task_sheet_url.replace('SYNTHETIC_TRACKER', 'OTHER_TRACKER');
  panel.call('markProfileDirty');
  panel.getElement('taskSheetUrl').value = weekly.task_sheet_url;
  panel.call('markProfileDirty');
  catalog = { ...weeklyCandidates, source_token: 'sha256:' + 'b'.repeat(64) };
  choose();
  pending[0].success({ status: 'success', resultUrl: docUrl, weeklyPlanCandidates: weeklyCandidates });
  assert.equal(panel.getElement('weeklyPlanBlock').value, '25');
  assert.equal(panel.call('collectWeeklyPlanBlock').source_token, catalog.source_token);

  panel.call('submitReport');
  const prior = catalog;
  catalog = { ...weeklyCandidates, source_token: 'sha256:' + 'c'.repeat(64) };
  choose();
  pending[1].success({ status: 'success', resultUrl: docUrl, weeklyPlanCandidates: prior });
  assert.equal(panel.getElement('weeklyPlanBlock').value, '25');
  assert.equal(panel.call('collectWeeklyPlanBlock').source_token, catalog.source_token);
});
