import test from 'node:test';
import assert from 'node:assert/strict';
import adapter from '../../src/n8n/tasks-adapter.js';
import recognizer from '../../src/tracker/tracker-recognition.js';

const observedHeader = [
  'Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче',
  'Ссылка на документ', 'Исполнитель', 'Статус файла', 'Дата согласования файла',
  'Реализация (задачи связанные с реализацией)', 'Дата реализации',
];

const legacyHeader = [
  'Задача', 'Ссылка', 'Статус по задаче', 'Статус проверки', 'Статус сдачи',
  'Дата сдачи', 'Исполнитель', 'Дата выполнения', 'Комментарий',
];

const heading = (ordinal, month, suffix = '') => [`План работ на ${ordinal} месяц (${month})${suffix}`];
const substream = (name, reference = '') => [`План работ по ${name}: ${reference}`.trim()];
const link = (slug) => `https://example.invalid/${slug}`;
const completed = (name, slug, start = '', end = '', file = '') =>
  [name, start, end, 'Выполнено', link(slug), '', file];

function run(rows, month = '2026-05', header = observedHeader) {
  const response = { range: 'П!A:J', values: [header, ...rows] };
  const context = { task_sheet_name: 'П', task_format: 'plan', requested_month: month };
  const { tasks_item: item, sidecar } = adapter.adaptTasksSheetRead({ context, response }, recognizer);
  return { item, sidecar, values: response.values };
}

function sourceRows(rows) {
  return rows.map(row => [row.source_order, row.link]);
}

test('selects a leading unnumbered stream and an ordinal stream with row and link provenance', () => {
  const { item, sidecar, values } = run([
    heading(3, 'апрель 2026'),
    completed('Предыдущая задача', 'previous'),
    substream('Local'),
    completed('Повторяющееся название', 'local', '05.05.26', '06.05.26'),
    heading(4, 'май 2026'),
    ['Группа работ:'],
    completed('Работа группы', 'main', '29.04.2026', '05.05.2026', 'Ожидает согласования'),
    ['Запланированный перенос', '10.05.2026', '01.06.2026', 'Переносится', link('carry')],
    substream('SERM', '4 месяц'),
    completed('Повторяющееся название', 'serm'),
    heading(5, 'июнь 2026'),
    ['Следующая работа', '', '', 'В работе', link('future')],
  ]);
  assert.equal(item.status, 'success');
  assert.deepEqual(item.counts, { completed: 3, waiting_client: 1, next_plan: 1 });
  assert.deepEqual(item.tasks_context_v2.period, {
    selected_month: '2026-05',
    current_from: '2026-05-01',
    current_to: '2026-05-31',
    next_from: '2026-06-01',
    next_to: '2026-06-30',
  });
  assert.equal(item.completed[0].link, link('local'));
  assert.equal(item.completed[1].children[0].link, link('main'));
  assert.equal(item.completed[2].link, link('serm'));
  assert.equal(item.completed[2].parent_task, null);
  assert.equal(item.waiting_client[0].children[0].link, link('main'));
  assert.deepEqual(sourceRows(item.tasks_context_v2.current_tasks), [
    [5, link('local')], [7, ''], [8, link('main')], [9, link('carry')], [11, link('serm')],
  ]);
  assert.deepEqual(sourceRows(item.next_plan), [[13, link('future')]]);
  assert.deepEqual(sidecar.automatic_plan_selection.current.cross_period_task_row_numbers, [8, 9]);
  assert.equal(item.tasks_context_v2.current_tasks[0].dates.start, '05.05.26');
  assert.equal(item.tasks_context_v2.current_tasks[3].statuses.task, 'Переносится');
  assert.deepEqual(sidecar.mapped_row_coordinates.current.map(row => row.link_coordinate), [
    'E5', 'E7', 'E8', 'E9', 'E11',
  ]);
  for (const row of sidecar.mapped_row_coordinates.current) {
    assert.deepEqual(sidecar.raw_ledger.rows[row.row_number - 1].raw_cells, values[row.row_number - 1]);
  }
  assert.ok(item.warnings.some(warning => warning.includes('учтены связанные разделы')));
});

test('excludes numbered streams with competing ordinal anchors and ambiguous unnumbered streams', () => {
  const { item, sidecar } = run([
    heading(4, 'май 2026'),
    completed('Майская задача', 'may'),
    substream('Local', '4 месяц'),
    completed('Чужой поток', 'conflicting', '05.05.2025', '06.05.2025', 'Ожидает согласования'),
    substream('Неразмеченный поток'),
    completed('Без подтверждения', 'undated'),
    heading(4, 'май 2025'),
    completed('Старая задача', 'old'),
  ]);
  assert.equal(item.status, 'success');
  assert.deepEqual(sourceRows(item.completed), [[3, link('may')]]);
  assert.deepEqual(item.waiting_client, []);
  assert.deepEqual(sourceRows(item.tasks_context_v2.current_tasks), [[3, link('may')]]);
  assert.deepEqual(sidecar.automatic_plan_selection.current.unresolved_blocks, [
    { banner_row_number: 4, reason_code: 'SUBSTREAM_ORDINAL_NOT_UNIQUE' },
    { banner_row_number: 6, reason_code: 'SUBSTREAM_GROUP_UNRESOLVED' },
  ]);
  assert.ok(item.warnings.some(warning => warning.includes('Эти разделы пропущены')));
});

test('keeps the current plan when a numbered stream mixes a different year into the ordinal anchor', () => {
  const { item, sidecar } = run([
    heading(4, 'май 2026'),
    completed('Майская задача', 'may'),
    substream('Local', '4 месяц'),
    completed('Работа подгруппы', 'dated', '06.05.26', '07.05.26'),
    completed('Чужой поток', 'wrong-year', '05.05.25', '06.05.25'),
  ]);
  assert.deepEqual(sourceRows(item.completed), [[3, link('may')]]);
  assert.deepEqual(sidecar.automatic_plan_selection.current.unresolved_blocks, [
    { banner_row_number: 4, reason_code: 'SUBSTREAM_DATES_CONFLICT_WITH_ORDINAL' },
  ]);
});

test('quarantines shorthand ordinal substream rows until the next recognized boundary', () => {
  const { item, sidecar } = run([
    heading(4, 'май 2026'),
    completed('Майская задача', 'may'),
    ['Local: 4 месяц'],
    completed('Неподтверждённая задача', 'concealed', '05.05.2025', '06.05.2025'),
    heading(5, 'июнь 2026'),
    ['Июньская задача', '', '', 'В работе', link('june')],
  ]);
  assert.deepEqual(sourceRows(item.completed), [[3, link('may')]]);
  assert.deepEqual(sourceRows(item.next_plan), [[7, link('june')]]);
  assert.deepEqual(sidecar.automatic_plan_selection.current.unresolved_row_numbers, [4, 5]);
});

test('quarantines a known shorthand stream without turning other colon rows into boundaries', () => {
  const { item, sidecar } = run([
    heading(4, 'май 2026'),
    ['Группа работ:'],
    completed('Майская задача', 'may'),
    ['Local:'],
    completed('Старая задача', 'old', '05.05.2025', '06.05.2025'),
  ]);
  assert.equal(item.completed[0].task, 'Группа работ:');
  assert.deepEqual(sourceRows(item.completed[0].children), [[4, link('may')]]);
  assert.deepEqual(sidecar.automatic_plan_selection.current.unresolved_row_numbers, [5, 6]);
});

test('only joins directly grouped same-ordinal supplements and reports detached candidates', () => {
  const { item, sidecar } = run([
    heading(4, 'май 2026', ' (дополнительный)'),
    completed('Включённое дополнение', 'grouped'),
    heading(4, 'май 2026'),
    completed('Майская задача', 'main'),
    heading(6, 'июль 2026'),
    completed('Дальнейший месяц', 'july'),
    heading(4, 'май 2026', ' (дополнительный)'),
    completed('Отдельное дополнение', 'detached'),
  ]);
  assert.deepEqual(sourceRows(item.completed), [[3, link('grouped')], [5, link('main')]]);
  assert.deepEqual(item.next_plan, []);
  assert.equal(item.tasks_context_v2.period.next_selection.status, 'not_found');
  assert.deepEqual(sidecar.automatic_plan_selection.current.unresolved_blocks, [
    { banner_row_number: 8, reason_code: 'SUPPLEMENT_GROUP_UNRESOLVED' },
  ]);
});

test('rejects duplicate current references and exposes duplicate next references without their tasks', () => {
  const rows = [
    heading(4, 'май 2026'),
    completed('Работа мая', 'may'),
    heading(5, 'июнь 2026'),
    completed('Конкурирующая июньская работа', 'next-one'),
    heading(13, 'июнь 2026'),
    completed('Другая июньская работа', 'next-two'),
  ];
  const current = run(rows);
  assert.equal(current.item.status, 'success');
  assert.deepEqual(sourceRows(current.item.completed), [[3, link('may')]]);
  assert.deepEqual(current.item.next_plan, []);
  assert.equal(current.item.next_period_from, null);
  assert.deepEqual(current.item.tasks_context_v2.period.next_selection, {
    status: 'unresolved',
    reason_code: 'NAMED_PLAN_PERIOD_NOT_UNIQUE',
    candidate_banner_rows: [4, 6],
  });
  const duplicate = run(rows, '2026-06');
  assert.equal(duplicate.item.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.equal(duplicate.item.tasks_context_v2, undefined);
  assert.deepEqual(duplicate.sidecar.automatic_plan_selection.current.candidate_banner_rows, [4, 6]);
});

test('keeps legacy Plan column roles and uses the named month calendar bounds', () => {
  const { item, sidecar } = run([
    heading(4, 'февраль 2028'),
    ['Готовая задача', link('legacy'), 'Готово', 'Проверено', 'Отправлено клиенту'],
    heading(5, 'март 2028'),
    ['Будущая задача', link('legacy-next'), 'В работе'],
  ], '2028-02', legacyHeader);
  assert.equal(item.status, 'success');
  assert.deepEqual(item.counts, { completed: 1, waiting_client: 1, next_plan: 1 });
  assert.equal(item.task_period_to, '2028-02-29');
  assert.deepEqual(sourceRows(item.completed), [[3, link('legacy')]]);
  assert.equal(item.waiting_client[0].waiting_reasons[0].source_field, 'delivery_status');
  assert.deepEqual(sourceRows(item.next_plan), [[5, link('legacy-next')]]);
  assert.equal(sidecar.mapped_row_coordinates.current[0].link_coordinate, 'B3');
});

for (const [name, may, june, expectedBasis] of [
  ['named then dated', heading(4, 'май 2026'), heading(5, '01.06.2026 - 30.06.2026'),
    ['explicit_named_month', 'explicit_full_calendar_range']],
  ['dated then named', heading(4, '01.05.2026 - 31.05.2026'), heading(5, 'июнь 2026'),
    ['explicit_full_calendar_range', 'explicit_named_month']],
]) {
  test(`admits an exact full-calendar mixture in either sheet order (${name})`, () => {
    const current = completed('Текущая задача', 'may', '05.05.2026', '06.05.2026');
    const future = ['Следующая задача', '02.06.2026', '05.06.2026', 'В работе', link('june')];
    for (const [rows, currentRow, nextRow] of [
      [[may, current, june, future], 3, 5],
      [[june, future, may, current], 5, 3],
    ]) {
      const { item, sidecar } = run(rows);
      assert.equal(item.status, 'success');
      assert.equal(item.task_period_from, '2026-05-01');
      assert.equal(item.next_period_from, '2026-06-01');
      assert.equal(item.next_period_to, '2026-06-30');
      assert.deepEqual(sourceRows(item.completed), [[currentRow, link('may')]]);
      assert.deepEqual(sourceRows(item.next_plan), [[nextRow, link('june')]]);
      assert.deepEqual(['current', 'next'].map(period =>
        sidecar.automatic_plan_selection[period].selected_blocks[0].selection_basis), expectedBasis);
    }
  });
}

test('keeps an irregular date range out of the automatic calendar next period', () => {
  const { item } = run([
    heading(4, 'май 2026'),
    completed('Майская задача', 'may'),
    heading(5, '10.06.2026 - 09.07.2026'),
    ['Задача рабочего периода', '10.06.2026', '09.07.2026', 'В работе', link('irregular')],
  ]);
  assert.deepEqual(sourceRows(item.completed), [[3, link('may')]]);
  assert.deepEqual(item.next_plan, []);
  assert.equal(item.tasks_context_v2.period.next_selection.status, 'unresolved');
  assert.equal(item.next_period_from, null);
  assert.equal(item.next_period_to, null);
});
