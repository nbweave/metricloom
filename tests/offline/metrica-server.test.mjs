import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCodeGsSandbox } from '../../tools/offline/apps-script-sandbox.mjs';

const tracker = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER/edit';
const gsc = 'sc-domain:synthetic.example.test';
const create = options => createCodeGsSandbox({ target: 'candidate', ...options });
const request = overrides => ({ report_type: 'traffic', traffic_provider: 'metrica',
  metrica_counter_id: '123456', traffic_month: '2026-10', traffic_months_count: '3', ...overrides });
const explicit = { traffic_period_mode: 'explicit', traffic_period_from: '2026-09-15',
  traffic_period_to: '2026-10-14', traffic_comparison_from: '2026-08-15',
  traffic_comparison_to: '2026-09-14', traffic_history_periods: [
    { from: '2026-08-15', to: '2026-09-14', label: 'Comparison' }], traffic_reporting_month: '2026-11' };
function expectCode(fn, code) {
  assert.throws(fn, error => error.errorCode === code && !/GSC/.test(error.message));
}

describe('Metrica Apps Script offline server contract', () => {
  it('builds calendar and explicit Traffic requests with Metrica identity and clean inactive inputs', () => {
    for (const periods of [{}, explicit]) {
      const sandbox = create();
      const form = request({ ...periods, gsc_property: 'malformed stale GSC value',
        project_key: 'tv1:999', task_sheet_url: tracker, month: '2026-02',
        token: 'SYNTHETIC_SECRET', metrica_token: 'SYNTHETIC_SECRET' });
      assert.equal(sandbox.call('validateFormData_', form), true);
      const payload = sandbox.call('buildPayload_', form);
      assert.equal(payload.traffic_provider, 'metrica');
      assert.equal(payload.metrica_counter_id, '123456');
      assert.equal(payload.gsc_property, null);
      assert.equal(payload.project_key, null);
      assert.equal(payload.task_sheet_url, null);
      assert.equal(payload.month, null);
      assert.equal(payload.period_from, periods.traffic_period_from || '2026-10-01');
      assert.equal(payload.period_to, periods.traffic_period_to || '2026-10-31');
      if (periods.traffic_period_mode) {
        assert.equal(payload.traffic_reporting_month, '2026-11');
        assert.deepEqual(payload.traffic_history_periods, [...explicit.traffic_history_periods,
          { from: '2026-09-15', to: '2026-10-14' }]);
        assert.equal(payload.traffic_month, null);
      } else {
        assert.equal(payload.traffic_comparison_month, '2026-09');
        assert.equal(payload.traffic_months_count, 3);
      }
      assert.ok(!JSON.stringify(payload).includes('SYNTHETIC_SECRET'));
      assert.deepEqual(sandbox.blockedAttempts, []);
    }
  });

  it('keeps Topvisor, tracker and Metrica windows independent for Composite', () => {
    const sandbox = create();
    for (const topvisor of [false, true]) {
      const form = request({ ...explicit, report_type: 'tasks', project_key: topvisor ? 'tv1:101' : '',
        period_from: '2026-05-01', period_to: '2026-05-20', task_sheet_url: tracker, month: '2026-03' });
      assert.equal(sandbox.call('validateFormData_', form), true);
      const payload = sandbox.call('buildPayload_', form);
      assert.equal(payload.period_to, topvisor ? '2026-05-20' : '2026-10-14');
      assert.equal(payload.traffic_period_to, '2026-10-14');
      assert.equal(payload.month, '2026-03');
      assert.equal(payload.task_sheet_url, tracker);
      assert.equal(payload.metrica_counter_id, '123456');
    }
    expectCode(() => sandbox.call('validateFormData_', request({ ...explicit, report_type: 'tasks',
      task_sheet_url: tracker })), 'MONTH_REQUIRED');
    const absent = request({ report_type: 'tasks', metrica_counter_id: '', project_key: 'tv1:101',
      period_from: '2026-05-01', period_to: '2026-05-20', gsc_property: gsc,
      traffic_period_mode: 'invalid stale mode' });
    assert.equal(sandbox.call('validateFormData_', absent), true);
    const payload = sandbox.call('buildPayload_', absent);
    assert.equal(payload.gsc_property, null);
    assert.equal(payload.traffic_month, null);
    assert.equal(Object.hasOwn(payload, 'metrica_counter_id'), false);
  });

  it('rejects unsupported providers and non-string or non-positive counters before transport', () => {
    const sandbox = create();
    for (const report_type of ['traffic', 'tasks']) {
      for (const traffic_provider of ['METRICA', ' metrica ', 'other', 42]) {
        expectCode(() => sandbox.call('validateFormData_', request({ report_type, traffic_provider })), 'TRAFFIC_PROVIDER_INVALID');
      }
      for (const metrica_counter_id of ['0', '-1', '01', '1.5', '1e3', ' 123', '123 ', 'abc', 123, {}, []]) {
        expectCode(() => sandbox.call('validateFormData_', request({ report_type, metrica_counter_id })), 'METRICA_COUNTER_ID_INVALID');
      }
    }
    for (const metrica_counter_id of ['', null, undefined]) {
      expectCode(() => sandbox.call('validateFormData_', request({ metrica_counter_id })), 'METRICA_COUNTER_ID_REQUIRED');
    }
    for (const bad of [{ traffic_months_count: 121 }, { traffic_comparison_month: '2026-10' },
      { ...explicit, traffic_period_from: '2026-02-30' },
      { ...explicit, traffic_comparison_to: '2026-09-15' },
      { ...explicit, traffic_history_periods: [{ from: '2026-09-01', to: '2026-10-01' }] }]) {
      assert.throws(() => sandbox.call('validateFormData_', request(bad)), error =>
        error.errorCode.startsWith('TRAFFIC_') && /Яндекс Метрики/.test(error.message) && !/GSC/.test(error.message));
    }
    assert.deepEqual(sandbox.urlFetchCalls, []);
    assert.deepEqual(sandbox.blockedAttempts, []);
  });

  it('separates History and calendar marks for counters, GSC properties and final reports', () => {
    const rows = [['report_type', 'project_key', 'period', 'status'],
      ['traffic', 'metrica:123456', '2026-10-01 -> 2026-10-31', 'success'],
      ['traffic', 'metrica:987654', '2026-09-01 -> 2026-09-30', 'success'],
      ['traffic', `gsc:${gsc}`, '2026-08-01 -> 2026-08-31', 'success'],
      ['traffic', 'metrica:123456', '2026-07-01 -> 2026-07-31', 'error']];
    const sandbox = create({ historySheetRows: rows });
    const payload = sandbox.call('buildPayload_', request({ gsc_property: gsc }));
    assert.equal(sandbox.call('reportHistoryKeyFromPayload_', payload), 'metrica:123456');
    assert.equal(sandbox.call('reportHistoryKeyFromPayload_', { ...payload, report_type: 'tasks' }), 'final:metrica:123456');
    assert.equal(sandbox.call('reportHistoryKeyFromPayload_', { ...payload, report_type: 'tasks', project_key: 'tv1:101' }), 'final:tv1:101');
    const marks = sandbox.call('getReportCalendarMarks', 'metrica:123456', 'traffic');
    assert.equal(marks.sourceIdentity, 'metrica:123456');
    assert.equal(marks.count, 1);
    assert.deepEqual(marks.boundaryDates, ['2026-10-01', '2026-10-31']);
    expectCode(() => sandbox.call('getReportCalendarMarks', 'metrica:0', 'traffic'), 'METRICA_COUNTER_ID_INVALID');
  });

  it('writes Metrica child History with its own dates on success and structured errors', () => {
    for (const periods of [{}, explicit]) for (const fails of [false, true]) {
      const sandbox = create();
      const writes = [];
      const result = { status: fails ? 'error' : 'success', reportType: 'tasks', moduleResults: [
        { report_type: 'traffic', status: fails ? 'error' : 'success' },
        { report_type: 'positions', status: 'success' }] };
      sandbox.context.sendReportToN8n_ = () => {
        if (fails) { const error = new Error('Synthetic error'); error.n8nResult = result; throw error; }
        return result;
      };
      sandbox.context.appendReportHistory_ = item => { writes.push(item); return { ok: true }; };
      sandbox.call('runSeoReport', request({ ...periods, report_type: 'tasks', project_key: 'tv1:101',
        period_from: '2026-05-01', period_to: '2026-05-20' }));
      const traffic = writes.find(item => item.payload.report_type === 'traffic');
      const positions = writes.find(item => item.payload.report_type === 'positions');
      assert.equal(traffic.result.periodFrom, periods.traffic_period_from || '2026-10-01');
      assert.equal(traffic.result.periodTo, periods.traffic_period_to || '2026-10-31');
      assert.equal(traffic.result.projectName, 'Яндекс Метрика 123456');
      assert.equal(sandbox.call('reportHistoryKeyFromPayload_', traffic.payload), 'metrica:123456');
      assert.equal(positions.result.periodTo, '2026-05-20');
      assert.equal(Object.hasOwn(positions.payload, 'metrica_counter_id'), false);
      assert.deepEqual(sandbox.blockedAttempts, []);
    }
  });

  it('forwards optional safe profile fields and preserves the absent legacy shape', () => {
    const sent = [];
    const sandbox = create({ scriptProperties: { N8N_SEO_PROJECT_PROFILES_URL: 'https://synthetic.example.test/profiles' },
      urlFetchHandler: (_url, params) => { sent.push(JSON.parse(params.payload)); return { statusCode: 200, body: { ok: true, profile: {} } }; } });
    sandbox.call('requestSeoProjectProfile_', 'create', { profile_name: 'Synthetic', gsc_property: gsc });
    assert.equal(sent[0].gsc_property, gsc);
    assert.equal(Object.hasOwn(sent[0], 'traffic_provider'), false);
    sandbox.call('requestSeoProjectProfile_', 'update', { traffic_provider: 'metrica', metrica_counter_id: '123456',
      gsc_property: 'invalid stale', token: 'SYNTHETIC_SECRET', metrica_token: 'SYNTHETIC_SECRET' });
    assert.equal(sent[1].traffic_provider, 'metrica');
    assert.equal(sent[1].metrica_counter_id, '123456');
    assert.equal(sent[1].gsc_property, '');
    sandbox.call('requestSeoProjectProfile_', 'update', { traffic_provider: 'gsc', metrica_counter_id: 'invalid stale', gsc_property: gsc });
    assert.equal(sent[2].metrica_counter_id, '');
    assert.equal(sent[2].gsc_property, gsc);
    assert.ok(!JSON.stringify(sent).includes('SYNTHETIC_SECRET'));
  });

  it('preserves omitted-provider GSC payloads, Positions GSC opt-in and Weekly behavior', () => {
    const sandbox = create();
    const legacy = { report_type: 'traffic', gsc_property: gsc, traffic_month: '2026-10' };
    const payload = sandbox.call('buildPayload_', legacy);
    assert.equal(payload.gsc_property, gsc);
    assert.equal(Object.hasOwn(payload, 'traffic_provider'), false);
    assert.equal(Object.hasOwn(payload, 'metrica_counter_id'), false);
    assert.equal(sandbox.call('reportHistoryKeyFromPayload_', payload), `gsc:${gsc}`);
    const positions = sandbox.call('buildPayload_', { report_type: 'positions', project_key: 'tv1:101',
      period_from: '2026-10-01', period_to: '2026-10-31', traffic_provider: 'invalid stale', metrica_counter_id: 'bad' });
    assert.equal(Object.hasOwn(positions, 'traffic_provider'), false);
    const weekly = sandbox.call('buildPayload_', { report_type: 'weekly', task_sheet_url: tracker,
      weekly_task_date_basis: 'end_date', period_from: '2026-10-01', period_to: '2026-10-07', traffic_provider: 'metrica', metrica_counter_id: '123456' });
    assert.equal(Object.hasOwn(weekly, 'traffic_provider'), false);
  });
});
