import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCodeGsSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const reportWebhook = 'https://n8n.example.test/webhook/report';
const sourceToken = 'sha256:' + 'c'.repeat(64);
const reportUrl = 'https://docs.google.com/document/d/synthetic-report/edit';
const trackerUrl = 'https://docs.google.com/spreadsheets/d/synthetic-tracker/edit?usp=sharing#gid=12';
const trackerReport = {
  report_type: 'tasks',
  task_sheet_url: trackerUrl,
  month: ' 2031-04 '
};
const untrustedResolution = {
  tasks_resolution: { schema_version: '1' },
  tasks_resolution_json: '{"schema_version":"1"}'
};

test('the ordinary report webhook receives the normalized tracker input and only the boolean opt-in', () => {
  const server = createCodeGsSandbox({
    target: 'candidate',
    scriptProperties: { N8N_SEO_WEBHOOK_URL: reportWebhook },
    urlFetchHandler: (url, request) => {
      assert.equal(url, reportWebhook);
      assert.equal(request.method, 'post');
      return { statusCode: 200, body: {
        status: 'success',
        result_url: reportUrl
      } };
    }
  });
  server.context.appendReportHistory_ = () => ({ ok: true });

  const result = server.call('runSeoReport', {
    ...trackerReport,
    ...untrustedResolution,
    tasks_resolution_opt_in: true
  });

  assert.equal(result.status, 'success');
  assert.equal(server.urlFetchCalls.length, 1);
  const request = server.urlFetchCalls[0].parsedPayload;
  assert.equal(request.task_sheet_url, trackerUrl);
  assert.equal(request.month, '2031-04');
  assert.equal(request.tasks_resolution_opt_in, true);
  assert.equal(Object.hasOwn(request, 'tasks_resolution'), false);
  assert.equal(Object.hasOwn(request, 'tasks_resolution_json'), false);
  assert.deepEqual(server.blockedAttempts, []);
});

test('unchecked and non-boolean opt-ins preserve the default tracker payload', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const baseline = server.call('buildPayload_', trackerReport);
  assert.equal(Object.hasOwn(baseline, 'tasks_resolution_opt_in'), false);
  for (const value of [undefined, null, false, 'true', 1, {}]) {
    assert.deepEqual(server.call('buildPayload_', {
      ...trackerReport,
      ...untrustedResolution,
      tasks_resolution_opt_in: value
    }), baseline);
  }
});

test('a checked control applies only to a final report with a tracker and a valid effective month', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const checked = { ...trackerReport, tasks_resolution_opt_in: true };
  const positions = {
    ...checked,
    project_key: 'tv1:42',
    period_from: '2031-04-01',
    period_to: '2031-04-20'
  };
  for (const input of [
    { ...positions, task_sheet_url: ' ' },
    { ...positions, report_type: 'positions' },
    { ...checked, month: '2031-13' },
    { ...checked, month: '' }
  ]) {
    assert.equal(Object.hasOwn(server.call('buildPayload_', input), 'tasks_resolution_opt_in'), false);
  }
  const derived = server.call('buildPayload_', { ...positions, month: '' });
  assert.equal(derived.month, '2031-04');
  assert.equal(derived.tasks_resolution_opt_in, true);
});

test('the ordinary webhook sends only structured selectors for an active tracker', () => {
  const server = createCodeGsSandbox({
    target: 'candidate',
    scriptProperties: { N8N_SEO_WEBHOOK_URL: reportWebhook },
    urlFetchHandler: () => ({ statusCode: 200, body: { status: 'success', result_url: reportUrl } })
  });
  server.context.appendReportHistory_ = () => ({ ok: true });

  const selection = {
    current: [{ heading: ' Отчёт ', row: 12, working_month: 4 }],
    next: [{ working_month: 5 }]
  };
  server.call('runSeoReport', { ...trackerReport, ...untrustedResolution, tasks_block_selection: selection });
  const request = server.urlFetchCalls[0].parsedPayload;
  assert.deepEqual(request.tasks_block_selection, {
    current: [{ heading: 'Отчёт', row: 12, working_month: 4 }],
    next: [{ working_month: 5 }]
  });
  for (const field of [...Object.keys(untrustedResolution), 'tasks_resolution_opt_in']) {
    assert.equal(Object.hasOwn(request, field), false);
  }

  const gscOnly = {
    ...trackerReport,
    task_sheet_url: '',
    gsc_property: 'sc-domain:example.test',
    traffic_month: '2031-05',
    tasks_block_selection: 'stale malformed choice',
    tasks_resolution_opt_in: true
  };
  assert.equal(server.call('validateFormData_', gscOnly), true);
  const inactive = server.call('buildPayload_', gscOnly);
  assert.equal(inactive.month, null);
  assert.equal(Object.hasOwn(inactive, 'tasks_block_selection'), false);
  assert.equal(Object.hasOwn(inactive, 'tasks_resolution_opt_in'), false);
  assert.deepEqual([inactive.period_from, inactive.period_to], ['2031-05-01', '2031-05-31']);
});

test('rejects malformed or conflicting active block selection before fetching the webhook', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  for (const tasks_block_selection of [
    null, { current: [], next: [] }, { current: [{ heading: 'Сентябрь' }] },
    { current: [{ row: 12 }], next: [] }, { current: [{ heading: ' ' }], next: [] },
    { current: [{ working_month: '4' }], next: [] },
    { current: [{ heading: 'Июнь', task_count: 1 }], next: [] },
    { current: [{ heading: 'Июнь' }], next: [], schema_version: '1' }
  ]) {
    assert.throws(() => server.call('runSeoReport', { ...trackerReport, tasks_block_selection }),
      { errorCode: 'TASK_BLOCK_SELECTION_INVALID' });
  }
  assert.throws(() => server.call('runSeoReport', {
    ...trackerReport,
    tasks_block_selection: { current: [{ heading: 'Июнь' }], next: [] },
    tasks_resolution_opt_in: true
  }), { errorCode: 'TASK_BLOCK_SELECTION_INVALID' });
  assert.deepEqual(server.blockedAttempts, []);
});

test('preserves server block candidates from status polling for a partial or controlled-error report', () => {
  const tasks_block_candidates = {
    source_token: sourceToken,
    current: [{ heading: 'Апрель', row: 10, task_count: 1 }, { heading: 'Апрель', row: 31, task_count: 2 }],
    next: [{ heading: 'Май', row: 52, task_count: 3 }]
  };
  for (const status of ['success', 'error']) {
    const server = createCodeGsSandbox({
      target: 'candidate',
      scriptProperties: {
        N8N_SEO_WEBHOOK_URL: reportWebhook,
        N8N_SEO_REPORT_STATUS_URL: 'https://n8n.example.test/webhook/status'
      },
      urlFetchHandler: url => url === reportWebhook
        ? { statusCode: 202, body: { status: 'accepted' } }
        : { statusCode: 200, body: { status, job_status: 'done', result_url: status === 'success' ? reportUrl : null, tasks_block_candidates } }
    });
    server.context.appendReportHistory_ = () => ({ ok: true });
    const result = server.call('runSeoReport', trackerReport);
    assert.equal(result.status, status);
    assert.deepEqual(result.tasksBlockCandidates, tasks_block_candidates);
    assert.deepEqual(server.urlFetchCalls.map(call => call.params.method), ['post', 'get']);
  }
});

test('bounds retry selectors and forwards only an exact source token', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const selection = {
    current: [{ heading: 'Апрель', row: 12 }],
    next: [],
    source_token: sourceToken
  };
  const build = tasks_block_selection => server.call('buildPayload_', { ...trackerReport, tasks_block_selection });
  assert.deepEqual(build(selection).tasks_block_selection, selection);
  for (const changes of [
    { source_token: sourceToken + '\n' },
    { source_token: sourceToken.toUpperCase() },
    { source_token: null },
    { current: [{ heading: 'а'.repeat(241) }] },
    { current: Array(81).fill({ working_month: 3 }) }
  ]) {
    assert.throws(() => build({ ...selection, ...changes }), { errorCode: 'TASK_BLOCK_SELECTION_INVALID' });
  }
  const atLimit = build({
    ...selection,
    current: Array.from({ length: 40 }, (_, index) => ({ working_month: index + 1 })),
    next: Array.from({ length: 40 }, (_, index) => ({ working_month: index + 41 }))
  });
  assert.equal(atLimit.tasks_block_selection.current.length + atLimit.tasks_block_selection.next.length, 80);
});

test('normalizes only bounded chooser metadata with a valid source token to the panel', () => {
  const server = createCodeGsSandbox({ target: 'candidate' });
  const good = { heading: ' Апрель ', row: 10, task_count: 1, working_month: 4, task_text: 'private' };
  const badHeadings = ['http://example.test/private', 'www.example.test', 'а'.repeat(241)];
  const current = [good, ...badHeadings.map(heading => ({ ...good, heading })), { ...good, task_count: 0 }];
  const result = tasks_block_candidates => server.call('normalizeN8nReportResponse_', {
    status: 'success',
    result_url: reportUrl,
    tasks_block_candidates
  }, 200, trackerReport);
  assert.deepEqual(result({ source_token: sourceToken, current, next: [] }).tasksBlockCandidates, {
    source_token: sourceToken,
    current: [{ heading: 'Апрель', row: 10, task_count: 1, working_month: 4 }],
    next: []
  });
  for (const candidates of [
    { current, next: [] },
    { source_token: sourceToken + '\n', current, next: [] },
    { source_token: sourceToken, current: [], next: [good] },
    { source_token: sourceToken, current: Array(41).fill(good), next: [] }
  ]) {
    assert.equal(Object.hasOwn(result(candidates), 'tasksBlockCandidates'), false);
  }
});
