import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareCompositeStorage, inspectCompositeStorage, prepareCompositeStorageBatch, collectCompositeStorageBatch } from '../../src/n8n/composite-storage.mjs';

const types = ['positions', 'traffic', 'tasks'];
const target = 'common-folder';
const base = (selected = types) => ({
  project_name: 'Alfa', period_from: '2026-07-01', period_to: '2026-07-31',
  traffic_period_mode: 'explicit', traffic_period_from: '2026-09-09', traffic_period_to: '2026-10-08',
  traffic_reporting_month: '2026-10', selected_month: '2026-11',
  storage_project_folder_id: target, storage_month_folder_id: 'month-folder',
  storage_project_folder: 'Alfa', storage_month_folder: 'ТЕСТ — 2026-10',
  ...Object.fromEntries(types.map(type => [`${type}_source_provided`, selected.includes(type)])),
  module_results: types.map(type => ({
    report_type: type, source_provided: selected.includes(type), status: 'success',
    project_name: type === 'traffic' ? 'taxi.invalid' : 'Alfa',
    result_url: `https://docs.google.com/${type === 'tasks' ? 'document' : 'spreadsheets'}/d/${type}-file/edit`,
    [type === 'tasks' ? 'document_id' : 'spreadsheet_id']: `${type}-file`,
    period_from: type === 'traffic' ? '2026-09-09' : '2026-07-01',
    period_to: type === 'traffic' ? '2026-10-08' : '2026-07-31', selected_month: '2026-11',
    storage_project_folder_id: `${type}-old-folder`, warnings: []
  })), warnings: []
});
const response = (file, parents, extra = {}) => ({ statusCode: 200, body: { id: file, parents, trashed: false, ...extra } });

test('storage identity uses only returned artifact ids or trusted Docs links, with no date changes', () => {
  for (const type of types) {
    const input = base();
    let prepared = prepareCompositeStorage(input, type);
    assert.equal(prepared._composite_storage.file_id, `${type}-file`);
    const verified = inspectCompositeStorage(prepared, response(`${type}-file`, [target]), true);
    assert.equal(verified.storage_reconciliation.status, 'verified');
    assert.deepEqual(verified.storage_reconciliation.files[0].verified_parents, [target]);
    assert.equal(verified.module_results.find(module => module.report_type === type).storage_project_folder_id, target);
    for (const field of ['period_from', 'period_to', 'traffic_period_from', 'traffic_period_to', 'traffic_reporting_month', 'selected_month']) {
      assert.equal(verified[field], input[field]);
    }
    assert.deepEqual(verified.module_results.map(module => [module.period_from, module.period_to, module.selected_month]),
      input.module_results.map(module => [module.period_from, module.period_to, module.selected_month]));
    const module = input.module_results.find(module => module.report_type === type);
    delete module.spreadsheet_id;
    delete module.document_id;
    assert.equal(prepareCompositeStorage(input, type)._composite_storage.file_id, `${type}-file`);
    module.result_url = 'https://attacker.invalid/spreadsheets/d/unsafe/edit';
    prepared = prepareCompositeStorage(input, type);
    assert.equal(prepared._composite_storage.file_id, null);
    assert.equal(prepared.storage_reconciliation.status, 'partial');
    assert.equal(prepared.module_results.find(module => module.report_type === type).result_url, module.result_url);
    module.spreadsheet_id = '../unsafe';
    assert.equal(prepareCompositeStorage(input, type)._composite_storage.file_id, null);
    module.spreadsheet_id = 'conflicting-id';
    module.result_url = 'https://docs.google.com/spreadsheets/d/other-id/edit';
    assert.equal(prepareCompositeStorage(input, type)._composite_storage.file_id, null);
    module.result_url = null;
    module.spreadsheet_id = 'one-file';
    module.document_id = 'other-file';
    assert.equal(prepareCompositeStorage(input, type)._composite_storage.file_id, null);
  }
});

test('parent verification rejects error-shaped, malformed, wrong, trashed and incomplete responses without leaking details', () => {
  const prepared = prepareCompositeStorage(base(), 'positions');
  for (const provider of [
    { error: 'PRIVATE_PROVIDER_ERROR' }, { statusCode: 403, body: { error: 'PRIVATE_PROVIDER_ERROR' } },
    response('wrong-file', [target]), response('positions-file', [target], { trashed: true }),
    response('positions-file', ['../bad']), response('positions-file', [target], { parents: undefined }),
    response('positions-file', [target], { parents: null }), response('positions-file', [target], { parents: target }),
    response('positions-file', [target], { trashed: undefined })
  ]) {
    const retry = inspectCompositeStorage(prepared, provider);
    assert.equal(retry._composite_storage.needs_move, false);
    const failed = inspectCompositeStorage(retry, provider, true);
    assert.equal(failed.storage_reconciliation.status, 'partial');
    assert.equal(failed.warnings.length, 1);
    assert.equal(JSON.stringify(failed).includes('PRIVATE_PROVIDER_ERROR'), false);
    assert.equal(failed.module_results[0].result_url, prepared.module_results[0].result_url);
  }
  const move = inspectCompositeStorage(prepared, response('positions-file', ['old-parent', target]));
  assert.equal(move._composite_storage.needs_move, true);
  assert.deepEqual(move._composite_storage.remove_parents, ['old-parent']);
  const fresh = inspectCompositeStorage(move, response('positions-file', ['changed-parent']));
  assert.deepEqual(fresh._composite_storage.remove_parents, ['changed-parent']);
});

test('an omitted parents field can be moved but only an explicit target readback verifies it', () => {
  const prepared = prepareCompositeStorage(base(['tasks']), 'tasks');
  const parentless = { statusCode: 200, body: { id: 'tasks-file', trashed: false } };
  const planned = inspectCompositeStorage(prepared, parentless);
  assert.equal(planned._composite_storage.needs_move, true);
  assert.equal(planned._composite_storage.verified, false);
  assert.deepEqual(planned._composite_storage.remove_parents, []);
  const failed = inspectCompositeStorage(planned, parentless, true);
  assert.equal(failed.storage_reconciliation.status, 'partial');
  assert.equal(failed.storage_reconciliation.files[0].verified_parents, null);
  assert.equal(failed.warnings.length, 1);
  assert.equal(failed.module_results[2].result_url, prepared.module_results[2].result_url);
  const verified = inspectCompositeStorage(planned, response('tasks-file', [target]), true);
  assert.equal(verified.storage_reconciliation.status, 'verified');
  assert.deepEqual(verified.storage_reconciliation.files[0].verified_parents, [target]);
  assert.deepEqual(verified.warnings, []);
});

test('partial children retain available generated artifacts, while unselected and absent children cause no writes', () => {
  const input = base(['positions']);
  for (const type of ['traffic', 'tasks']) assert.equal(prepareCompositeStorage(input, type)._composite_storage.file_id, null);
  input.module_results[0].status = 'empty';
  assert.equal(prepareCompositeStorage(input, 'positions')._composite_storage.file_id, 'positions-file');
  input.module_results[0].status = 'error';
  assert.equal(prepareCompositeStorage(input, 'positions')._composite_storage.file_id, 'positions-file');
  input.module_results[0].result_url = null;
  delete input.module_results[0].spreadsheet_id;
  const missing = prepareCompositeStorage(input, 'positions');
  assert.equal(missing._composite_storage.file_id, null);
  assert.deepEqual(missing.warnings, []);
});

test('folder selection ignores source labels, warns for success without an artifact and rejects an invalid target', () => {
  const input = base();
  delete input.project_name;
  delete input.storage_project_folder;
  for (const module of input.module_results) delete module.project_name;
  const prepared = prepareCompositeStorage(input, 'positions');
  assert.equal(prepared._composite_storage.file_id, 'positions-file');
  const verified = inspectCompositeStorage(prepared, response('positions-file', [target]), true);
  assert.equal(verified.storage_reconciliation.status, 'verified');
  input.module_results[0].result_url = null;
  delete input.module_results[0].spreadsheet_id;
  const missing = prepareCompositeStorage(input, 'positions');
  assert.equal(missing.storage_reconciliation.status, 'partial');
  assert.equal(missing.warnings.length, 1);
  for (const target of [null, '', '../bad', 'folder?query=private']) {
    const invalid = base();
    invalid.storage_project_folder_id = target;
    assert.throws(() => prepareCompositeStorage(invalid, 'positions'), /COMPOSITE_STORAGE_TARGET_INVALID/);
  }
  const idOnly = base(['positions']);
  idOnly.module_results[0].result_url = null;
  const failed = inspectCompositeStorage(prepareCompositeStorage(idOnly, 'positions'), { error: 'private-detail' }, true);
  assert.match(failed.warnings[0], /если она доступна/);
});

test('collector validates every expected artifact and aggregates mixed per-file outcomes once', () => {
  const input = base();
  const prepared = prepareCompositeStorageBatch(input);
  const mixed = prepared.map((item, index) => inspectCompositeStorage(item,
    response(`${types[index]}-file`, index === 1 ? ['wrong-folder'] : [target]), true));
  const result = collectCompositeStorageBatch(mixed);
  assert.equal(result.storage_reconciliation.status, 'partial');
  assert.equal(result.storage_reconciliation.files.length, 3);
  assert.deepEqual(result.module_results.map(module => module.storage_project_folder_id), [target, 'traffic-old-folder', target]);
  assert.equal(result.warnings.length, 1);
  const dropped = collectCompositeStorageBatch([mixed[0], mixed[2]]);
  assert.equal(dropped.storage_reconciliation.status, 'partial');
  assert.equal(dropped.storage_reconciliation.files.length, 3);
  assert.equal(dropped.warnings.length, 1);
  assert.equal(dropped.module_results[1].result_url, input.module_results[1].result_url);
});
