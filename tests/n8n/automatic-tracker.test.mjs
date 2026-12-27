import test from 'node:test';
import assert from 'node:assert/strict';
import adapter from '../../src/n8n/tasks-adapter.js';
import recognizer from '../../src/tracker/tracker-recognition.js';

// Synthetic examples of the reporting-tab structures retained in the local replay.
const header = ['Месяц работы', 'Задача', 'Дата начала', 'Дата окончания',
  'Ссылка на документ', 'Статус по задаче', 'Статус файла', 'Дата согласования файла',
  'Реализация (задачи связанные с реализацией)', 'Дата реализации'];

function task(ordinal, title, from = '', to = '') {
  return [ordinal ? `${ordinal} месяц` : '', title, from, to,
    'https://example.com/task', 'Выполнено'];
}

function run(requestedMonth, rows, sheetHeader = header) {
  return adapter.adaptTasksSheetRead({
    context: { requested_month: requestedMonth, task_sheet_name: 'Трекер', task_format: 'tracker' },
    response: { values: [sheetHeader, ...rows] },
  }, recognizer);
}

test('one consecutive working ordinal identifies the next block behind duplicate month headings', () => {
  const { tasks_item: item, sidecar } = run('2031-05', [
    ['Июнь'], task(6, 'Поздняя задача', '19.06.31', '20.06.31'),
    ['6 месяц'],
    ['Июнь'], task(5, 'Следующая задача', '03.06.31', '04.06.31'),
    ['Май'], task(4, 'Переходящая задача', '30.04.31', '02.05.31'),
    task(4, 'Дата с полным годом', '05.05.2031', '06.05.2031'),
  ]);

  assert.deepEqual(item.counts, { completed: 2, waiting_client: 0, next_plan: 1 });
  assert.deepEqual(item.completed.map(row => row.source_order), [8, 9]);
  assert.equal(item.completed[0].start_date, '30.04.31');
  assert.equal(item.completed[0].end_date, '02.05.31');
  assert.equal(item.completed[0].link, 'https://example.com/task');
  assert.deepEqual(item.next_plan.map(row => row.source_order), [6]);
  assert.deepEqual(sidecar.automatic_tracker_selection.ignored_empty_ordinal_banner_rows, [4]);
  assert.equal(sidecar.partition.blocks.find(block => block.banner_row_number === 4).is_empty_stub_block, true);
  assert.deepEqual(sidecar.automatic_tracker_selection.next.candidate_banner_rows, [2, 5]);
  assert.equal(sidecar.automatic_tracker_selection.next.via_ordinal, true);
  assert.deepEqual(sidecar.automatic_tracker_selection.resolved_short_dates.current, [
    { row_number: 8, column: 'C', iso_date: '2031-04-30' },
    { row_number: 8, column: 'D', iso_date: '2031-05-02' },
  ]);
});

test('two digit years require an unambiguous source year with the same suffix', () => {
  const shortBlock = [['Май'], task(2, 'Короткий год', '05.05.31', '06.05.31')];
  for (const witnesses of [[], [
    ['Январь'], task(1, 'Старый год', '06.01.1931', '07.01.1931'),
    ['Декабрь'], task(9, 'Новый год', '06.12.2031', '07.12.2031'),
  ]]) {
    const { tasks_item: item, sidecar } = run('2031-05', [...witnesses, ...shortBlock]);
    assert.equal(item.error_code, 'TASK_PERIOD_AMBIGUOUS');
    assert.equal(sidecar.compatibility_decision.reason_code, 'TRACKER_SHORT_YEAR_NEEDS_SOURCE_EVIDENCE');
    assert.match(item.message, /Укажите год полностью/);
  }
});

test('a paired heading selects the consecutive next ordinal while overlapping current candidates stay ambiguous', () => {
  const rows = [
    ['Февраль - Март'], task(1, 'Задача на границе', '27.02.2034', '03.03.2034'),
    ['Март - Апрель'], task(2, 'Следующая недатированная задача'),
    ['2 месяц'],
  ];
  const february = run('2034-02', rows);
  assert.equal(february.tasks_item.completed[0].source_order, 3);
  assert.equal(february.tasks_item.next_plan[0].source_order, 5);
  assert.equal(february.sidecar.automatic_tracker_selection.next.via_ordinal, true);
  assert.equal(february.tasks_item.task_period_from, null);
  assert.equal(february.tasks_item.next_period_to, null);

  const march = run('2034-03', rows);
  assert.equal(march.tasks_item.error_code, 'TASK_PERIOD_AMBIGUOUS');
  assert.deepEqual(march.sidecar.automatic_tracker_selection.current.candidate_banner_rows, [2, 4]);
});

test('a duplicate next ordinal leaves usable current tasks and explicitly unresolved plan coverage', () => {
  const { tasks_item: item, sidecar } = run('2031-05', [
    ['Май'], task(3, 'Текущая задача', '06.05.2031', '07.05.2031'),
    ['Июнь'], task(4, 'Первый вариант', '08.06.2031', '09.06.2031'),
    ['Июнь'], task(4, 'Второй вариант', '09.06.2031', '10.06.2031'),
  ]);
  assert.equal(item.tasks_ready, true);
  assert.equal(item.completed.length, 1);
  assert.equal(sidecar.outcome_kind, 'classified_partial');
  assert.equal(sidecar.automatic_tracker_selection.next.status, 'unresolved');
  assert.deepEqual(sidecar.automatic_tracker_selection.next.candidate_banner_rows, [4, 6]);
  assert.ok(item.warnings.some(warning => warning.includes('выберите нужный блок')));
});

test('an ordinal-only next heading with contradictory dates is withheld', () => {
  for (const contradictoryDate of ['08.06.2030', '08.07.2031']) {
    const { tasks_item: item, sidecar } = run('2031-05', [
      ['Май'], task(3, 'Текущая задача', '06.05.2031', '07.05.2031'),
      ['4 месяц'], task(4, 'Задача в другом периоде', contradictoryDate, contradictoryDate),
    ]);
    assert.equal(item.tasks_ready, true);
    assert.equal(item.completed.length, 1);
    assert.deepEqual(item.next_plan, []);
    assert.equal(sidecar.automatic_tracker_selection.next.reason_code, 'TRACKER_NEXT_ORDINAL_DATE_CONFLICT');
  }
});

test('a dateless successor in repeated annual ordinal cycles remains unresolved', () => {
  const { tasks_item: item, sidecar } = run('2031-05', [
    ['Май'], task(3, 'Текущий год', '06.05.2031', '07.05.2031'),
    ['Июнь'], task(4, 'Задача без даты'),
    ['Май'], task(3, 'Другой год', '06.05.2032', '07.05.2032'),
    ['Июнь'], task(4, 'Другой год', '08.06.2032', '09.06.2032'),
  ]);
  assert.equal(item.tasks_ready, true);
  assert.equal(item.completed.length, 1);
  assert.deepEqual(item.next_plan, []);
  assert.equal(sidecar.automatic_tracker_selection.next.reason_code, 'TRACKER_NEXT_YEAR_NEEDS_SOURCE_EVIDENCE');
});

test('a paired December-January block keeps rows across the year boundary', () => {
  const { tasks_item: item, sidecar } = run('2031-12', [
    ['Декабрь - Январь'], task(3, 'Переходящая задача', '28.12.2031', '03.01.2032'),
    ['Январь - Февраль'], task(4, 'Следующая задача', '12.01.32', '17.01.32'),
  ]);
  assert.deepEqual(item.counts, { completed: 1, waiting_client: 0, next_plan: 1 });
  assert.equal(item.completed[0].start_date, '28.12.2031');
  assert.equal(item.completed[0].end_date, '03.01.2032');
  assert.equal(sidecar.automatic_tracker_selection.next.marker_row_number, 4);
  assert.equal(sidecar.automatic_tracker_selection.resolved_short_dates.next[0].iso_date, '2032-01-12');
});

test('a unique dated next month survives ordinal resets, gaps and intervening blocks for another year', () => {
  const cases = [
    ['2031-12', [
      ['Декабрь'], task(12, 'Текущая задача', '29.12.2031', '30.12.2031'),
      ['Январь'], task(1, 'Следующая задача', '02.01.2032', '03.01.2032'),
    ]],
    ['2031-06', [
      ['Июнь'], task(2, 'Текущая задача', '03.06.2031', '04.06.2031'),
      ['Июль'], task(4, 'Следующая задача', '06.07.2031', '07.07.2031'),
    ]],
    ['2031-06', [
      ['Июнь'], task(2, 'Текущая задача', '03.06.2031', '04.06.2031'),
      ['Июнь'], task(2, 'Другой год', '03.06.2032', '04.06.2032'),
      ['Июль'], task(3, 'Следующая задача', '06.07.2031', '07.07.2031'),
    ]],
  ];
  for (const [month, rows] of cases) {
    const { tasks_item: item, sidecar } = run(month, rows);
    assert.equal(item.tasks_ready, true);
    assert.deepEqual(item.completed.map(row => row.task), ['Текущая задача']);
    assert.deepEqual(item.next_plan.map(row => row.task), ['Следующая задача']);
    assert.equal(sidecar.automatic_tracker_selection.next.via_ordinal, false);
  }
});

test('automatic Tracker admits completed monthly deliverables in both link/status column orders', () => {
  const monthReport = 'Ежемесячный отчёт за апрель';
  const noLinkReport = 'Ежемесячный отчет с показателями';
  const weeklyReport = 'Еженедельный отчёт по проекту';
  const plannedReport = 'Ежемесячный отчёт в работе';
  const nextReport = 'Ежемесячный отчёт за май';
  const reportLink = 'https://example.com/monthly';

  for (const statusFirst of [false, true]) {
    const sheetHeader = header.slice();
    if (statusFirst) [sheetHeader[4], sheetHeader[5]] = [sheetHeader[5], sheetHeader[4]];
    const row = (ordinal, title, date, status, link = '', fileStatus = '') => {
      const linkAndStatus = statusFirst ? [status, link] : [link, status];
      return [ordinal ? `${ordinal} месяц` : '', title, date, date, ...linkAndStatus, fileStatus];
    };
    const rows = [
      ['Апрель'],
      row(4, 'Доставленные материалы:', '', ''),
      row(4, monthReport, '14.04.2031', 'Готово', reportLink, 'Ожидает согласование'),
      row(4, noLinkReport, '15.04.2031', 'Выполнено'),
      row(4, weeklyReport, '17.04.2031', 'Выполнено'),
      row(4, plannedReport, '20.04.2031', 'В работе'),
      ['Май'],
      row(5, nextReport, '03.05.2031', 'Запланировано'),
      row(5, 'Проверка результатов', '04.05.2031', 'Запланировано'),
    ];
    const { tasks_item: item, sidecar } = run('2031-04', rows, sheetHeader);
    assert.deepEqual(item.counts, { completed: 2, waiting_client: 0, next_plan: 1 });
    assert.deepEqual(item.completed[0].children.map(task => [task.task, task.link]), [
      [monthReport, reportLink], [noLinkReport, ''],
    ]);
    assert.deepEqual(item.next_plan.map(task => task.task), ['Проверка результатов']);
    assert.equal(item.metrics.excluded_meta_rows_current, 2);
    assert.equal(sidecar.monthly_report_classification.basis, 'historical_report_examples');

    const legacyRows = rows.map(entry => entry.length < 2 ? entry : ['', ...entry.slice(1)]);
    const legacy = run('2031-04', legacyRows, sheetHeader);
    assert.equal(legacy.sidecar.compatibility_decision.lane, 'characterized_legacy_tracker');
    assert.equal(legacy.tasks_item.counts.completed, 0);
    assert.equal(legacy.tasks_item.metrics.excluded_meta_rows_current, 4);
  }
});
