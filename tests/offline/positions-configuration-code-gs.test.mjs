import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCodeGsSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const project = 'tv2:123';
const from = '2026-06-02';
const to = '2026-06-26';
const selected = ['region:0', 'region:2'];
const form = { report_type: 'positions', project_key: project, period_from: from, period_to: to };
const plain = value => JSON.parse(JSON.stringify(value));

function sandbox() {
  return createCodeGsSandbox({ target: 'candidate' });
}

test('Apps Script forwards exact IDs only when the request uses Topvisor', () => {
  const server = sandbox();
  assert.ok(!Object.hasOwn(server.call('buildPayload_', form), 'position_configuration_ids'));
  for (const report_type of ['positions', 'tasks']) {
    const payload = server.call('buildPayload_', {
      ...form, report_type, position_configuration_ids: [...selected].reverse()
    });
    assert.deepEqual(plain(payload.position_configuration_ids), selected);
    assert.equal(payload.period_from, from);
    assert.equal(payload.period_to, to);
  }
  const stale = server.call('buildPayload_', {
    ...form, report_type: 'tasks', project_key: '',
    task_sheet_url: 'https://docs.google.com/spreadsheets/d/SYNTHETIC_ONLY/edit',
    month: '2026-06', position_configuration_ids: '__proto__'
  });
  assert.ok(!Object.hasOwn(stale, 'position_configuration_ids'));
});

test('Apps Script transports selection for both calendar and preflight and verifies returned membership', () => {
  const server = sandbox();
  const bodies = [];
  const configuration = region_index => ({
    configuration_id: 'region:' + region_index,
    region_index,
    lang: 'en',
    device: 2,
    available_dates: [from, to]
  });
  let response = {
    ok: true, project_key: project,
    dates: [from, to], common_dates: [from, to],
    configurations: [configuration(2), configuration(0)],
    period_check_enabled: true
  };
  server.context.getRequiredProperty_ = () => 'https://offline.test/positions-dates';
  server.context.UrlFetchApp = {
    fetch(_url, options) {
      bodies.push(JSON.parse(options.payload));
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(response) };
    }
  };
  const calendar = server.call('getTopvisorPositionDates', project, '', '', selected);
  assert.deepEqual(plain(calendar.commonDates), [from, to]);
  const preflight = server.call('getTopvisorPositionDates', project, from, to, selected);
  assert.equal(preflight.periodCheckEnabled, true);
  server.call('getTopvisorPositionDates', project, '', '');
  assert.deepEqual(bodies, [
    { project_key: project, position_configuration_ids: selected },
    { project_key: project, period_from: from, period_to: to, position_configuration_ids: selected },
    { project_key: project }
  ]);
  response = { ...response, configurations: [...response.configurations, configuration(3)] };
  assert.throws(() => server.call('getTopvisorPositionDates', project, from, to, selected), {
    errorCode: 'POSITION_CONFIGURATION_SCOPE_MISMATCH'
  });
  response = { ...response, ok: false, error_code: 'POSITION_CONFIGURATION_NOT_FOUND' };
  assert.throws(() => server.call('getTopvisorPositionDates', project, from, to, selected), {
    errorCode: 'POSITION_CONFIGURATION_NOT_FOUND'
  });
});

test('Apps Script rejects malformed configuration IDs before a fetch or report run', () => {
  const server = sandbox();
  const invalidLists = [null, [], 'region:0', {}, [null], ['region:01'], ['region:-1'],
    ['region:9007199254740992'], ['region:1 ', 'region:2'], ['__proto__'], ['region:2', 'region:2']];
  for (const ids of invalidLists) {
    const error = { errorCode: 'POSITION_CONFIGURATION_IDS_INVALID' };
    assert.throws(() => server.call('getTopvisorPositionDates', project, from, to, ids), error);
    assert.throws(() => server.call('runSeoReport', { ...form, position_configuration_ids: ids }), error);
  }
});

test('Positions calendar history matches exact scopes and preserves legacy all-configurations rows', () => {
  const server = sandbox();
  const headings = ['report_type', 'project_key', 'period', 'status', 'result_url'];
  const legacy = ['positions', project, from + ' → ' + to, 'success', 'all'];
  const row = (period, result, ids, status = 'success', key = project) =>
    ['positions', key, period, status, result, ids];
  let values = [headings, legacy];
  server.context.SpreadsheetApp = {
    getActiveSpreadsheet: () => ({
      getSheetByName: () => ({
        getLastRow: () => values.length,
        getDataRange: () => ({ getDisplayValues: () => values })
      })
    })
  };
  const resultUrls = ids => plain(server.call('getReportCalendarMarks', project, 'positions', ids).periods)
    .map(item => item.result_url);
  assert.deepEqual(resultUrls(), ['all']);
  assert.deepEqual(resultUrls(selected), []);
  values = [
    [...headings, 'position_configuration_ids'],
    row(from, 'subset', JSON.stringify(selected)),
    row('2026-06-04', 'different', JSON.stringify(['region:0'])),
    row('2026-06-11', 'failed', JSON.stringify(selected), 'error'),
    row('2026-06-20', 'other project', JSON.stringify(selected), 'success', 'tv1:123'),
    row('2026-06-21', 'malformed', 'null'),
    legacy
  ];
  assert.deepEqual(resultUrls([...selected].reverse()), ['subset']);
  assert.deepEqual(resultUrls(['region:0']), ['different']);
  assert.deepEqual(resultUrls(), ['all']);
});

test('Positions history appends selection metadata after existing columns without changing project identity', () => {
  const server = sandbox();
  const headers = [
    'started_at', 'finished_at', 'execution_id', 'report_type', 'project_key', 'period', 'status',
    'message', 'warnings', 'error_code', 'result_url', 'sec', 'project_name', ''
  ];
  const rows = [headers, ['manual note in a different row']];
  const sheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => headers.length,
    getMaxColumns: () => 26,
    setFrozenRows() {},
    insertRowsBefore(row) { rows.splice(row - 1, 0, []); },
    getRange(row, column, _height, width) {
      return {
        getDisplayValues: () => [rows[row - 1].slice(column - 1, column - 1 + width)],
        setValue(value) { rows[row - 1][column - 1] = value; },
        setValues(values) { rows[row - 1] = values[0]; }
      };
    }
  };
  server.context.SpreadsheetApp = {
    getActiveSpreadsheet: () => ({ getSheetByName: () => sheet }),
    flush() {}
  };
  server.context.LockService = {
    getDocumentLock: () => ({ waitLock() {}, hasLock: () => true, releaseLock() {} })
  };
  const result = { status: 'success', resultUrl: 'synthetic report' };
  const write = position_configuration_ids => server.call('appendReportHistory_', {
    startedAt: new Date('2026-06-26T00:00:00Z'), result,
    payload: { ...form, position_configuration_ids }, error: null
  });
  assert.equal(write(selected).ok, true);
  assert.equal(headers[14], 'position_configuration_ids');
  assert.equal(rows[1][4], project);
  assert.equal(rows[1][14], JSON.stringify(selected));
  assert.equal(write().ok, true);
  assert.equal(rows[1][14], '');
  assert.equal(rows[2][14], JSON.stringify(selected));
  assert.equal(rows[3][0], 'manual note in a different row');
});
