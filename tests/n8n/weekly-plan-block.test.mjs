import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import api from '../../src/n8n/weekly-tasks-report.js';
import recognizer from '../../src/tracker/tracker-recognition.js';
import links from '../../src/n8n/tracker-cell-links.js';

const source = { task_sheet_url: 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER/edit#gid=12' };
const request = { ...source, period_from: '2026-11-16', period_to: '2026-11-22', weekly_task_date_basis: 'end_date' };
const header = ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче', 'Ссылка на документ', 'Исполнитель', 'Статус файла'];
const values = [header,
  ['Октябрь 2026'],
  ['Ожидание с прошлого месяца', '', '01.10.2026', 'Ожидаем от клиента'],
  ['Работа из другого блока', '', '01.10.2026', 'В работе'],
  ['Ноябрь - Декабрь'],
  ['Технические задачи'],
  ['Пустые даты и статус'],
  ['Датированная оставшаяся задача', '01.01.2027', '02.01.2027'],
  ['Готово за неделю', '', '18.11.2026', 'Выполнено'],
  ['Готово вне недели', '', '01.11.2026', 'Готово'],
  ['Отменённая задача', '', '', 'Отменено'],
  ['Ожидание внутри плана', '', '', '', '', '', 'Отправлено клиенту'],
  ['В работе внутри плана', '', '', 'В работе'],
  ['Редакционные задачи:'],
  ['Задача со ссылкой', '', '', '', 'https://example.invalid/deliverable'],
  ['Ноябрь - Декабрь'],
  ['Конкурирующая задача без дат'],
];
const response = { values, tracker_gray_cells: ['A6'], tracker_links: {
  A7: [{ start: 0, end: 'Пустые даты и статус'.length, url: 'https://example.invalid/task' }],
} };
function run(extra = {}, sheet = response) {
  const valid = api.validateWeeklyRequest({ ...request, ...extra });
  if (valid.status === 'error') return valid;
  return api.analyzeWeeklyTasks({ ...valid, task_sheet_name: 'П', project_name: 'Synthetic project' }, sheet, recognizer, links);
}
const flat = items => items.flatMap(item => item.children || [item]);

test('discovers independent physical blocks with duplicate headings before any date selection', () => {
  const discovery = run({ ...source, period_from: '', period_to: '', weekly_task_date_basis: '', weekly_plan_discovery: true });
  assert.equal(discovery.status, 'success');
  assert.equal(discovery.weekly_plan_discovery, true);
  assert.deepEqual(discovery.weekly_plan_candidates.blocks.map(({ heading, row }) => ({ heading, row })), [
    { heading: 'Октябрь 2026', row: 2 }, { heading: 'Ноябрь - Декабрь', row: 5 }, { heading: 'Ноябрь - Декабрь', row: 16 },
  ]);
  assert.match(discovery.weekly_plan_candidates.source_token, /^sha256:[0-9a-f]{64}$/);
  assert.ok(!Object.hasOwn(discovery, 'plan'));
});

test('named selection includes blank-status undated rows and renders exactly its task set with parents and links', () => {
  const before = run();
  const { source_token } = before.weekly_plan_candidates;
  const selected = run({ weekly_plan_block: { heading: 'Ноябрь - Декабрь', row: 5, source_token } });
  assert.equal(selected.status, 'success');
  assert.deepEqual(flat(selected.plan).map(row => row.row_number), [7, 8, 15]);
  assert.deepEqual(selected.plan.map(row => row.row_number), [6, 14]);
  assert.deepEqual(flat(selected.completed).map(row => row.row_number), [9]);
  for (const section of ['completed', 'waiting', 'in_progress']) assert.deepEqual(selected[section], before[section]);
  assert.deepEqual(flat(selected.waiting).map(row => row.row_number), [3, 12]);
  assert.deepEqual(flat(selected.in_progress).map(row => row.row_number), [4, 13]);
  assert.equal(selected.unresolved_plan, false);
  assert.equal(selected.plan_period, null);
  const direct = api.analyzeWeeklyTasks({ ...api.validateWeeklyRequest(request), task_sheet_name: 'П',
    weekly_plan_block: { heading: 'Ноябрь - Декабрь', row: 5 } }, response, { ...recognizer,
    inspectPeriodCandidates() { throw new Error('A named selection must not use monthly period classification'); } }, links);
  assert.deepEqual(direct.plan, selected.plan);
  const doc = api.prepareWeeklyDocument(selected);
  const text = doc.requests[0].insertText.text;
  const planText = text.split('Запланировано\n')[1];
  assert.match(planText, /Технические задачи\n    • Пустые даты и статус\n    • Датированная оставшаяся задача/);
  assert.match(planText, /Редакционные задачи:\n    • Задача со ссылкой/);
  for (const excluded of ['Конкурирующая задача без дат', 'Готово за неделю', 'Готово вне недели', 'Отменённая задача', 'Ожидание внутри плана', 'В работе внутри плана']) {
    assert.ok(!planText.includes(excluded), excluded);
  }
  assert.match(planText, /Блок плана: Ноябрь - Декабрь, строка 5/);
  assert.ok(doc.requests.some(entry => entry.updateTextStyle?.textStyle.link.url === 'https://example.invalid/deliverable'));
  const titleStyle = doc.requests.find(entry => entry.updateTextStyle?.textStyle.link.url === 'https://example.invalid/task').updateTextStyle;
  assert.equal(text.slice(titleStyle.range.startIndex - 1, titleStyle.range.endIndex - 1), 'Пустые даты и статус');
});

test('rejects invalid, missing, ambiguous and stale selectors without falling back to dates', () => {
  const candidates = run().weekly_plan_candidates;
  const choice = { heading: 'Ноябрь - Декабрь', row: 5, source_token: candidates.source_token };
  assert.equal(run({ weekly_plan_block: { heading: choice.heading } }).error_code, 'WEEKLY_PLAN_BLOCK_AMBIGUOUS');
  assert.equal(run({ weekly_plan_block: { heading: choice.heading, row: 99 } }).error_code, 'WEEKLY_PLAN_BLOCK_NOT_FOUND');
  for (const invalid of [null, [], {}, { heading: '' }, { heading: choice.heading, row: 0 }, { ...choice, extra: 1 }, { ...choice, source_token: 1 }]) {
    assert.equal(run({ weekly_plan_block: invalid }).error_code, 'WEEKLY_PLAN_BLOCK_INVALID');
  }
  for (const update of [
    { values: [...values, ['Новая строка']] }, { tracker_gray_cells: [] }, { tracker_links: {} },
  ]) {
    const result = run({ weekly_plan_block: choice }, { ...response, ...update });
    assert.equal(result.error_code, 'WEEKLY_PLAN_BLOCK_STALE');
    assert.notEqual(result.weekly_plan_candidates.source_token, candidates.source_token);
    assert.ok(!result.plan);
  }
  const switched = run({ task_sheet_url: 'https://docs.google.com/spreadsheets/d/OTHER_TRACKER/edit#gid=12', weekly_plan_block: choice });
  assert.equal(switched.error_code, 'WEEKLY_PLAN_BLOCK_STALE');
  assert.equal(run({ task_sheet_url: source.task_sheet_url.replace('gid=12', 'gid=13'), weekly_plan_block: choice }).error_code, 'WEEKLY_PLAN_BLOCK_STALE');
  assert.equal(run({ weekly_plan_block: choice, weekly_plan_from: '2026-11-23', weekly_plan_to: '2026-11-30' }).error_code, 'WEEKLY_PLAN_BLOCK_CONFLICT');
  assert.equal(run({ weekly_plan_block_json: JSON.stringify(choice) }).status, 'success');
  assert.equal(run({ weekly_plan_block_json: '{broken' }).error_code, 'WEEKLY_PLAN_BLOCK_INVALID');
});

test('selects the sanitized November-December plan with no task or plan dates workaround', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/tracker-recognition/real-tracker-reporting-cases.json', import.meta.url)));
  const sheet = { values: fixture.cases[0].sheet_input.rows };
  const valid = api.validateWeeklyRequest(request);
  const analyze = extra => api.analyzeWeeklyTasks({ ...valid, task_sheet_name: 'Трекер', ...extra }, sheet, recognizer, links);
  const before = analyze({});
  const catalog = before.weekly_plan_candidates;
  const choice = catalog.blocks.find(block => block.row === 32);
  assert.ok(choice);
  const { task_count, ...selector } = choice;
  const report = analyze({ weekly_plan_block: { ...selector, source_token: catalog.source_token } });
  assert.equal(report.status, 'success');
  assert.deepEqual(flat(report.plan).map(row => row.row_number), Array.from({ length: 17 }, (_, index) => index + 33));
  for (const section of ['completed', 'waiting', 'in_progress']) assert.deepEqual(report[section], before[section]);
  assert.equal(report.unresolved_plan, false);
  const text = api.prepareWeeklyDocument({ ...report, project_name: 'Synthetic project' }).requests[0].insertText.text;
  for (const row of flat(report.plan)) assert.ok(text.includes(row.task));
});
