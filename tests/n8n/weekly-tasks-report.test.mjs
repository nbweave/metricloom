import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import links from '../../src/n8n/tracker-cell-links.js';
import weeklyReport from '../../src/n8n/weekly-tasks-report.js';
import recognizer from '../../src/tracker/tracker-recognition.js';

const weekly = {
  ...weeklyReport,
  selectWeeklyTracker: (request, metadata) => weeklyReport.selectWeeklyTracker(request, metadata, links),
  analyzeWeeklyTasks: (request, response, tracker) => weeklyReport.analyzeWeeklyTasks(request, response, tracker, links),
};
const trackerUrl = 'https://docs.google.com/spreadsheets/d/tracker-fixture/edit';
const request = {
  task_sheet_url: trackerUrl,
  period_from: '2026-09-28', period_to: '2026-10-04',
  weekly_task_date_basis: 'end_date',
  weekly_plan_from: '2026-10-05', weekly_plan_to: '2026-10-11',
};
const planHeader = ['Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче', 'Ссылка на документ', 'Исполнитель', 'Статус файла'];
const trackerHeader = ['Рабочий месяц', 'Задача', 'Дата начала', 'Дата окончания', 'Ссылка на документ', 'Статус по задаче', 'Статус файла'];
const metadata = {
  properties: { title: 'Трекер задач - Проект' },
  sheets: [
    { properties: { title: 'П', sheetId: 0 } },
    { properties: { title: 'Трекер', sheetId: 2 } },
    { properties: { title: 'Вкладка вне отчётности', sheetId: 3 } },
  ],
};

test('requires explicit basis, valid date windows and a supported tracker tab', () => {
  const select = (url, overrides = {}) => weekly.validateWeeklyRequest({ ...request, task_sheet_url: url, ...overrides });

  assert.equal(select(trackerUrl, { weekly_task_date_basis: '' }).error_code, 'WEEKLY_DATE_BASIS_REQUIRED');
  assert.equal(select(trackerUrl, { weekly_task_date_basis: 'constructor' }).error_code, 'WEEKLY_DATE_BASIS_REQUIRED');
  assert.equal(select(trackerUrl, { period_from: '2026-09-31' }).error_code, 'WEEKLY_PERIOD_INVALID');
  assert.equal(select(trackerUrl, { period_from: '2026-10-05' }).error_code, 'WEEKLY_PERIOD_INVALID');
  assert.equal(select(trackerUrl, { weekly_plan_from: '2026-10-04' }).error_code, 'WEEKLY_PLAN_PERIOD_INVALID');
  assert.equal(select(trackerUrl, { weekly_plan_from: null }).error_code, 'WEEKLY_PLAN_PERIOD_INVALID');
  assert.equal(select('https://docs.google.com.example.invalid/spreadsheets/d/mock').error_code, 'WEEKLY_TASK_SHEET_INVALID');
  assert.equal(select(`${trackerUrl}?gid=0#gid=2`).error_code, 'WEEKLY_TASK_TAB_INVALID');

  assert.equal(weekly.selectWeeklyTracker(select(trackerUrl), metadata).error_code, 'WEEKLY_TASK_TAB_AMBIGUOUS');
  assert.equal(weekly.selectWeeklyTracker(select(`${trackerUrl}#gid=3`), metadata).error_code, 'WEEKLY_TASK_TAB_UNSUPPORTED');
  const selected = weekly.selectWeeklyTracker(select(`${trackerUrl}?gid=0#gid=0`), metadata);
  assert.equal(selected.task_sheet_name, 'П');
  const requestUrl = new URL(selected.task_values_url);
  assert.equal(requestUrl.origin + requestUrl.pathname, 'https://sheets.googleapis.com/v4/spreadsheets/tracker-fixture');
  assert.deepEqual(requestUrl.searchParams.getAll('ranges'), ["'П'!A:J"]);
  assert.match(requestUrl.searchParams.get('fields'), /formattedValue.*hyperlink.*textFormatRuns.*chipRuns/);
  assert.equal(selected.project_name, 'Проект');
});

test('selects inclusive dates across months and marks unusable dates and statuses explicitly', () => {
  const inputs = [
    planHeader,
    ['Статус на левой границе', '25.09.2026', '28.09.2026', 'Готово'],
    ['Пересекает всю неделю', '26.09.2026', '08.10.2026', 'Выполнено'],
    ['Статус на правой границе', '01.10.2026', '04.10.2026', 'Выполнено', 'https://example.invalid/item'],
    ['Ожидается согласование файла', '', '04.10.2026', '', '', '', 'Ожидает согласования'],
    ['Следующий план', '05.10.2026', '11.10.2026', 'Запланировано'],
    ['Уже выполнено в будущем окне', '05.10.2026', '10.10.2026', 'Выполнено'],
    ['Нет года', '', '03.10', 'Выполнено'],
    ['Нет статуса', '02.10.2026', '03.10.2026'],
    ['Перенос без дат', '', '', 'Переносится'],
    ['Задача с обратными датами', '06.10.2026', '02.10.2026', 'Выполнено'],
    ['Еженедельный отчёт за неделю', '01.10.2026', '03.10.2026', 'Выполнено'],
    ['Группа:'],
    ['Только название'],
  ];
  const run = basis => weekly.analyzeWeeklyTasks({
    ...weekly.validateWeeklyRequest(request), project_name: 'Проект', task_sheet_name: 'П', weekly_task_date_basis: basis,
  }, { values: inputs }, recognizer);
  const items = (result, section) => result[section].map(row => row.task);
  const byEnd = run('end_date');
  assert.equal(byEnd.status, 'success');
  assert.deepEqual(items(byEnd, 'completed'), ['Статус на левой границе', 'Статус на правой границе']);
  assert.deepEqual(items(byEnd, 'waiting'), ['Ожидается согласование файла']);
  assert.deepEqual(items(byEnd, 'plan'), ['Следующий план']);
  assert.deepEqual(byEnd.warnings.map(warning => Number(/(\d+)\.$/.exec(warning)[1])), [3, 1, 1]);

  const byOverlap = run('interval_overlap');
  assert.deepEqual(items(byOverlap, 'completed'), ['Статус на левой границе', 'Пересекает всю неделю', 'Статус на правой границе']);
  assert.deepEqual(items(byOverlap, 'waiting'), ['Ожидается согласование файла']);
  assert.deepEqual(items(byOverlap, 'plan'), ['Следующий план']);
  assert.match(byOverlap.warnings[0], /3\.$/);

  const doc = weekly.prepareWeeklyDocument(byEnd);
  const text = doc.requests[0].insertText.text;
  assert.equal(doc.title, 'Еженедельный SEO-отчёт Проект (28.09.2026 - 04.10.2026)');
  assert.match(text, /на момент чтения трекера/);
  const headings = doc.requests.filter(row => row.updateParagraphStyle?.paragraphStyle.namedStyleType === 'HEADING_1')
    .map(({ updateParagraphStyle: { range } }) => text.slice(range.startIndex - 1, range.endIndex - 1));
  assert.deepEqual(headings, ['Выполненные работы', 'Ожидаем от клиента', 'В работе', 'Запланировано']);
  assert.doesNotMatch(text, /сводн|трафик|позици|динамик|ИИ-анализ/iu);
  const style = doc.requests.find(row => row.updateTextStyle).updateTextStyle;
  assert.equal(style.textStyle.link.url, 'https://example.invalid/item');
  assert.equal(text.slice(style.range.startIndex - 1, style.range.endIndex - 1), 'https://example.invalid/item');
});

test('uses confirmed tracker columns, preserves warning-only output, and guards malformed reads', () => {
  const selected = weekly.selectWeeklyTracker(weekly.validateWeeklyRequest({
    ...request, task_sheet_url: `${trackerUrl}#gid=2`, weekly_plan_from: '', weekly_plan_to: '',
  }), metadata);
  const run = value => weekly.analyzeWeeklyTasks(selected, value, {
    ...recognizer,
    partitionTrackerSheet(sheet) {
      assert.equal(sheet.source_sheet, 'Трекер');
      return recognizer.partitionTrackerSheet(sheet);
    },
  });
  const trackerResult = run({ values: [trackerHeader,
    ['3 месяц', 'Задача из другой схемы', '', '04.10.2026', 'https://example.invalid/ready', 'Выполнено'],
  ] });
  assert.deepEqual(trackerResult.completed.map(({ task, reference }) => ({ task, reference })), [
    { task: 'Задача из другой схемы', reference: 'https://example.invalid/ready' },
  ]);
  const warningOnly = run({ values: [trackerHeader, ['3 месяц', 'Без даты', '', '', '', 'Выполнено']] });
  assert.equal(warningOnly.status, 'empty');
  assert.equal(warningOnly.warnings.length, 1);
  assert.equal(run({ range: 'Трекер!A1:K2' }).status, 'empty');
  assert.equal(run({ error: { message: 'private-details-canary' } }).error_code, 'WEEKLY_TASK_READ_ERROR');
  assert.equal(run({}).error_code, 'WEEKLY_TASK_READ_ERROR');
  assert.equal(run({ sheets: [{ properties: { title: 'П' } }] }).error_code, 'WEEKLY_TASK_READ_ERROR');
  assert.equal(run({ values: [['3 месяц', 'Нет схемы', '', '01.10.2026']] }).error_code, 'WEEKLY_TASK_SCHEMA_AMBIGUOUS');

  const shiftedExample = JSON.parse(readFileSync(new URL('../../fixtures/tracker-recognition/real-tracker-reporting-cases.json', import.meta.url), 'utf8')).cases[0].sheet_input;
  const observed = run({ values: shiftedExample.rows });
  assert.ok(['success', 'empty'].includes(observed.status));
  assert.ok(observed.warnings.length > 0);
});

function shortDateReport(bounds, rows) {
  const validated = weekly.validateWeeklyRequest({
    ...request, weekly_plan_from: '', weekly_plan_to: '', ...bounds,
  });
  assert.equal(validated.status, 'processing');
  return weekly.analyzeWeeklyTasks({ ...validated, task_sheet_name: 'Трекер' }, { values: [trackerHeader, ...rows] }, recognizer);
}

test('resolves the observed June short-date row using another block’s full year', () => {
  const dates = { period_from: '2026-06-08', period_to: '2026-06-14' };
  const input = [
    ['Июнь'],
    ['5 месяц', 'Короткие даты в июньском окне', '08.06.26', '12.06.26', '', 'Выполнено'],
    ['5 месяц', 'Несуществующая дата', '08.06.26', '31.06.26', '', 'Выполнено'],
  ];
  const unanchored = shortDateReport(dates, input);
  assert.equal(unanchored.status, 'empty');
  assert.match(unanchored.warnings[0], /2\.$/);

  const anchored = shortDateReport(dates, [
    ...input, ['Август'], ['7 месяц', 'Полный год в трекере', '02.08.2026', '04.08.2026', '', 'Выполнено'],
  ]);
  assert.deepEqual(anchored.completed.map(item => item.task), ['Короткие даты в июньском окне']);
  assert.match(anchored.warnings[0], /1\.$/);
});

test('an impossible explicit range cannot anchor an otherwise ambiguous short year', () => {
  const dates = { period_from: '2126-06-08', period_to: '2126-06-14' };
  const inputs = [
    'План работ на 5 месяц (31.02.2126 - 28.02.2126)',
    '31.02.2126 - 28.02.2126',
  ];
  for (const heading of inputs) {
    const result = shortDateReport(dates, [
      [heading], ['Июнь'],
      ['5 месяц', 'Короткая дата без подтверждённого года', '08.06.26', '12.06.26', '', 'Выполнено'],
    ]);
    assert.equal(result.status, 'empty');
    assert.deepEqual(result.completed, []);
    assert.match(result.warnings[0], /1\.$/);
  }
});

test('rejects inconsistent heading dates as local and sheet-wide short-year evidence', () => {
  const dates = { period_from: '2026-06-08', period_to: '2026-06-14' };
  const range = '(01.06.2026 - 30.06.2026)';
  const local = ['5 месяц', 'Задача в блоке с некорректным заголовком', '08.06.26', '12.06.26', '', 'Готово'];
  const other = ['6 месяц', 'Задача в соседнем блоке без полного года', '08.06.26', '12.06.26', '', 'Готово'];
  for (const heading of [`Июнь 2025 ${range}`, `Июнь 0999 ${range}`]) {
    const result = shortDateReport(dates, [[heading], local, ['Июнь'], other]);
    assert.equal(result.status, 'empty', heading);
    assert.deepEqual(result.completed, []);
    assert.deepEqual(result.warnings, [
      'Не удалось отнести строки к выбранному периоду по датам. Количество таких строк 2.',
    ]);
  }

  const validHeading = shortDateReport(dates, [[`Июнь 2026 ${range}`], local]);
  assert.deepEqual(validHeading.completed.map(item => item.row_number), [3]);
  assert.deepEqual(validHeading.warnings, []);

  const fullDate = shortDateReport({ ...dates, weekly_task_date_basis: 'interval_overlap' }, [
    [`Июнь 2025 ${range}`],
    ['5 месяц', 'Своя дата с полным годом', '08.06.26', '12.06.2026', '', 'Готово'],
    local,
  ]);
  assert.deepEqual(fullDate.completed.map(item => item.row_number), [3, 4]);
  assert.deepEqual(fullDate.warnings, []);
});

test('uses both evidenced years at a December and January boundary', () => {
  const result = shortDateReport({
    period_from: '2099-12-29', period_to: '2100-01-04', weekly_task_date_basis: 'interval_overlap',
    weekly_plan_from: '2100-01-05', weekly_plan_to: '2100-01-11',
  }, [
    ['Декабрь 2099 - Январь 2100'],
    ['2 месяц', 'Переход через смену века', '28.12.99', '4.1.00', '', 'Готово'],
    ['2 месяц', 'План в новом году', '5.1.00', '06.01.00', '', 'Запланировано'],
    ['2 месяц', '29 февраля в невисокосном веке', '29.02.00', '29.02.00', '', 'Выполнено'],
  ]);
  assert.deepEqual(result.completed.map(item => item.task), ['Переход через смену века']);
  assert.deepEqual(result.plan.map(item => item.task), ['План в новом году']);
  assert.match(result.warnings[0], /1\.$/);
});

test('a dated future block stays in its own century and unresolved duplicates stay out', () => {
  const input = [
    ['Июнь 2126'], ['5 месяц', 'Будущая задача', '08.06.26', '12.06.26', '', 'Выполнено'],
    ['Июнь 2026'], ['5 месяц', 'Полная дата прежнего века', '08.06.2026', '12.06.2026', '', 'Выполнено'],
    ['Июнь'], ['5 месяц', 'Неоднозначный век', '08.06.26', '12.06.26', '', 'Выполнено'],
  ];
  const current = shortDateReport({ period_from: '2026-06-08', period_to: '2026-06-14' }, input);
  const future = shortDateReport({ period_from: '2126-06-08', period_to: '2126-06-14' }, input);
  assert.deepEqual(current.completed.map(item => item.task), ['Полная дата прежнего века']);
  assert.deepEqual(future.completed.map(item => item.task), ['Будущая задача']);
  assert.ok([current, future].every(result => result.warnings.length === 1 && /1\.$/.test(result.warnings[0])));
});

test('shows status-based sections across the tab and infers remaining tasks in a unique reporting month', () => {
  const validated = weekly.validateWeeklyRequest({
    ...request, period_from: '2026-06-08', period_to: '2026-06-14', weekly_plan_from: '', weekly_plan_to: '',
  });
  const values = [planHeader,
    ['Май 2026'],
    ['Структура каталога:'],
    ['Ждём с прошлого месяца', '', '', '', '', '', 'Ожидаем данных'],
    ['Текущая работа вне диапазона', '', '31.05.2026', '  В   работе '],
    ['Перенос вне месяца', '', '', 'Запланировано'],
    ['Июнь 2026'],
    ['Структура каталога:'],
    ['Поправить разметку', '', '10.06.2026', 'Выполнено', '', '', 'Ожидает согласования'],
    ['Уже готово месяц назад', '', '30.05.2026', 'Готово'],
    ['Поправить разметку', '', '', 'В работе'],
    ['Блокирует ожидание, хотя задача в работе', '', '', 'В работе', '', '', 'Отправлена клиенту'],
    ['Поправить разметку', '', '', 'Запланировано'],
    ['Задача без отметки статуса', '20.06.2026'],
    ['Запланировано без даты', '', '', 'Переносится'],
    ['Редакционные задачи:'],
    ['Отдельный подпункт', '', '09.06.2026', 'Готово'],
    ['Июль 2026'],
    ['На очереди в другом месяце', '', '', 'Запланировано'],
    ['Задача без родителя', '', '', 'Ожидаем от клиента'],
    ['Отменено в другом месяце', '', '', 'Отменено'],
    ['Август 2026'],
    ['Запланировано в августе', '', '20.08.2026', 'Запланировано'],
    ['Отменено в августе', '', '20.08.2026', 'Отменено'],
  ];
  const report = weekly.analyzeWeeklyTasks({ ...validated, task_sheet_name: 'П' }, { values }, recognizer);
  const sectionRows = section => report[section].map(item => [item.row_number, (item.children || []).map(row => row.row_number)]);
  assert.equal(report.status, 'success');
  assert.deepEqual(sectionRows('completed'), [[8, [9]], [16, [17]]]);
  assert.deepEqual(sectionRows('waiting'), [[3, [4]], [8, [9, 12]], [20, []]]);
  assert.deepEqual(sectionRows('in_progress'), [[3, [5]], [8, [11]]]);
  assert.deepEqual(sectionRows('plan'), [[8, [13, 14, 15]]]);
  assert.deepEqual(report.plan_period, { from: '2026-06-01', to: '2026-06-30' });
  assert.deepEqual(report.warnings, []);
  const text = weekly.prepareWeeklyDocument(report).requests[0].insertText.text;
  assert.match(text, /Структура каталога:\n    • Поправить разметку/);
  assert.match(text, /Даты плана 01\.06\.2026 - 30\.06\.2026/);

  const august = weekly.analyzeWeeklyTasks({
    ...validated, task_sheet_name: 'П', period_from: '2026-08-03', period_to: '2026-08-09',
  }, { values }, recognizer);
  assert.deepEqual(august.plan.map(row => row.task), ['Запланировано в августе']);
});

test('leaves competing monthly blocks separate and respects an explicit later date window', () => {
  const dates = { period_from: '2026-06-08', period_to: '2026-06-14' };
  const rows = [
    ['Июнь 2026'],
    ['5 месяц', 'Работы первого плана', '', '19.06.2026', '', 'Запланировано'],
    ['Июнь'],
    ['6 месяц', 'Неопределённый второй план', '', '', '', 'Запланировано'],
    ['6 месяц', 'Согласование со второго плана', '', '', '', '', 'Ожидает согласования'],
    ['6 месяц', 'Выполнено со второго плана', '', '19.06.2026', '', 'Выполнено'],
    ['6 месяц', 'Отменено со второго плана', '', '19.06.2026', '', 'Отменено'],
  ];
  const ambiguous = shortDateReport(dates, rows);
  assert.deepEqual(ambiguous.plan, []);
  assert.deepEqual(ambiguous.waiting.map(row => row.task), ['Согласование со второго плана']);
  assert.match(ambiguous.warnings.at(-1), /Месячный план по датам отчёта не определён однозначно/);

  const explicit = shortDateReport({
    ...dates, weekly_plan_from: '2026-06-15', weekly_plan_to: '2026-06-21',
  }, rows);
  assert.deepEqual(explicit.plan.map(row => row.task), ['Работы первого плана']);
  assert.deepEqual(explicit.waiting.map(row => row.task), ['Согласование со второго плана']);
  assert.equal(explicit.unresolved_plan, true);
  assert.match(explicit.warnings[0], /1\.$/);
  assert.match(explicit.warnings.at(-1), /укажите сроки задач в трекере/);
});

test('admits undated work from one selected paired heading without merging adjacent paired blocks', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/tracker-recognition/real-tracker-reporting-cases.json', import.meta.url), 'utf8'));
  const { rows } = fixture.cases[0].sheet_input;
  const reportForPlan = (from, to) => weekly.analyzeWeeklyTasks({
    ...weekly.validateWeeklyRequest({
      ...request, period_from: '2026-11-09', period_to: '2026-11-15', weekly_plan_from: from, weekly_plan_to: to,
    }),
    task_sheet_name: 'Трекер',
  }, { values: rows }, recognizer);

  const ambiguous = reportForPlan('2026-11-16', '2026-11-22');
  assert.deepEqual(ambiguous.plan, []);
  assert.equal(ambiguous.unresolved_plan, true);
  assert.match(ambiguous.warnings.at(-1), /не удалось определить один блок трекера/);

  const selected = reportForPlan('2026-11-23', '2026-12-31');
  assert.deepEqual(selected.plan.map(row => row.row_number), Array.from({ length: 17 }, (_, index) => index + 33));
  assert.deepEqual(selected.plan_period, { from: '2026-11-23', to: '2026-12-31' });
  assert.equal(selected.unresolved_plan, false);
  assert.deepEqual(selected.completed, ambiguous.completed);
  assert.deepEqual(selected.waiting, ambiguous.waiting);
  assert.deepEqual(selected.in_progress, ambiguous.in_progress);
});

test('retains explicit date filtering for partially dated, invalid and out-of-window rows', () => {
  const result = shortDateReport({
    period_from: '2026-05-18', period_to: '2026-05-24', weekly_plan_from: '2026-06-01', weekly_plan_to: '2026-06-30',
  }, [
    ['Июнь 2026'],
    ['5 месяц', 'Даты не указаны', '', '', '', 'Запланировано'],
    ['5 месяц', 'Только начало', '05.06.2026', '', '', 'Запланировано'],
    ['5 месяц', 'Некорректная дата', '', '31.06.2026', '', 'Запланировано'],
    ['5 месяц', 'Другой срок', '', '05.07.2026', '', 'Запланировано'],
    ['5 месяц', 'Подходящий срок', '', '15.06.2026', '', 'Запланировано'],
    ['5 месяц', 'Уточнение статуса', '', '', '', '', 'Ожидает согласования'],
    ['5 месяц', 'Отменённая задача', '', '', '', 'Отменено'],
  ]);
  assert.deepEqual(result.plan.map(row => row.row_number), [3, 7]);
  assert.deepEqual(result.waiting.map(row => row.row_number), [8]);
  assert.equal(result.unresolved_plan, false);
  assert.match(result.warnings[0], /2\.$/);
});

test('uses existing short-year evidence to anchor an otherwise yearless monthly plan', () => {
  const report = shortDateReport({ period_from: '2026-06-08', period_to: '2026-06-14' }, [
    ['Июнь'],
    ['5 месяц', 'Задача с датой окончания', '08.06.26', '12.06.26', '', 'Готово'],
    ['5 месяц', 'Плановая задача без даты', '', '', '', 'Запланировано'],
    ['Август'],
    ['7 месяц', 'Полный год в другом блоке', '02.08.2026', '04.08.2026', '', 'Выполнено'],
  ]);
  assert.deepEqual(report.completed.map(row => row.task), ['Задача с датой окончания']);
  assert.deepEqual(report.plan.map(row => row.task), ['Плановая задача без даты']);
  assert.deepEqual(report.plan_period, { from: '2026-06-01', to: '2026-06-30' });
});

test('uses a single cross-month reporting block only when it covers the selected dates', () => {
  const validated = weekly.validateWeeklyRequest({
    ...request, period_from: '2026-05-28', period_to: '2026-06-03', weekly_plan_from: '', weekly_plan_to: '',
  });
  const values = [planHeader,
    ['План работ на 5 месяц (18.05.2026 - 17.06.2026)'],
    ['Задача из рабочего месяца', '', '', 'Запланировано'],
  ];
  const selected = { ...validated, task_sheet_name: 'П' };
  const report = weekly.analyzeWeeklyTasks(selected, { values }, recognizer);
  assert.deepEqual(report.plan.map(row => row.task), ['Задача из рабочего месяца']);
  assert.deepEqual(report.plan_period, { from: '2026-05-18', to: '2026-06-17' });

  const partial = weekly.analyzeWeeklyTasks({ ...selected, period_from: '2026-05-17' }, { values }, recognizer);
  assert.deepEqual(partial.plan, []);
  assert.equal(partial.unresolved_plan, true);
});

test('keeps a colon-ended row with its own status as a task', () => {
  const report = shortDateReport({ period_from: '2026-06-08', period_to: '2026-06-14' }, [
    ['Июнь 2026'],
    ['5 месяц', 'Требуется подтверждение:', '', '', '', '', 'Ожидаем от клиента'],
    ['5 месяц', 'Самостоятельная работа', '', '10.06.2026', '', 'Готово'],
    ['5 месяц', 'Подзадачи:', '', '', 'https://example.invalid/brief'],
    ['5 месяц', 'Правка справки', '', '', '', 'В работе'],
  ]);
  assert.deepEqual(report.waiting.map(row => row.task), ['Требуется подтверждение:']);
  assert.deepEqual(report.completed.map(row => row.task), ['Самостоятельная работа']);
  assert.deepEqual(report.in_progress[0].children.map(row => row.task), ['Правка справки']);
  assert.equal(report.in_progress[0].reference, 'https://example.invalid/brief');
});

test('groups gray title-only rows, retaining dated, status-bearing and other ordinary tasks', () => {
  const validated = weekly.validateWeeklyRequest({
    ...request, period_from: '2026-06-08', period_to: '2026-06-14', weekly_plan_from: '', weekly_plan_to: '',
  });
  const values = [planHeader,
    ['Июнь 2026'],
    ['Технические задачи'],
    ['Готовая задача', '', '10.06.2026', 'Готово'],
    ['Задача с собственным статусом', '', '', 'В работе'],
    ['Клиентская задача', '', '', '', '', '', 'Ожидает согласования'],
    ['Редакционные задачи:'],
    ['Запланированная задача', '', '', 'Запланировано'],
    ['Задача с материалами', '', '', '', 'https://example.invalid/brief'],
    ['Июль 2026'],
    ['Независимая задача следующего блока', '', '', 'В работе'],
  ];
  const report = weekly.analyzeWeeklyTasks({ ...validated, task_sheet_name: 'П' }, {
    values, tracker_gray_cells: ['A3', 'A4', 'A5', 'A6', 'A9'],
  }, recognizer);
  const sectionRows = section => report[section].map(item => [item.row_number, (item.children || []).map(row => row.row_number)]);
  assert.deepEqual(sectionRows('completed'), [[3, [4]]]);
  assert.deepEqual(sectionRows('in_progress'), [[3, [5]], [11, []]]);
  assert.deepEqual(sectionRows('waiting'), [[3, [6]]]);
  assert.deepEqual(sectionRows('plan'), [[7, [8, 9]]]);
  assert.deepEqual(report.warnings, []);
  const document = weekly.prepareWeeklyDocument(report);
  assert.match(document.requests[0].insertText.text, /Технические задачи\n    • Готовая задача/);
});

test('preserves label spans for grid hyperlinks, rich-text runs, chips and explicit URLs', () => {
  const selected = weekly.selectWeeklyTracker(weekly.validateWeeklyRequest({ ...request, task_sheet_url: `${trackerUrl}#gid=2` }), metadata);
  const plain = formattedValue => ({ formattedValue });
  const taskLabel = '📂 Страница каталога';
  const task = { formattedValue: taskLabel, hyperlink: 'https://example.invalid/catalog' };
  const link = uri => ({ link: { uri } });
  const label = '📄 ТЗ и Проверка';
  const rich = { formattedValue: label, userEnteredValue: { stringValue: label }, textFormatRuns: [
    { startIndex: 0, format: link('https://example.invalid/spec') },
    { startIndex: label.indexOf(' и '), format: {} },
    { startIndex: label.indexOf('Проверка'), format: link('https://example.invalid/check') },
  ] };
  const chips = { formattedValue: 'Документ № 1 и Документ № 2', userEnteredValue: { stringValue: '@ и @' }, chipRuns: [
    { chip: { richLinkProperties: { uri: 'https://example.invalid/chip-1' } } },
    { startIndex: 4, chip: { richLinkProperties: { uri: 'https://example.invalid/chip-2' } } },
  ] };
  const grid = { sheets: [{ properties: { title: 'Трекер' }, data: [{ rowData: [
    { values: trackerHeader.map(plain) },
    { values: [plain('3 месяц'), task, plain(''), plain('04.10.2026'), rich, plain('Выполнено')] },
    { values: [plain('3 месяц'), plain('Макеты'), plain(''), plain(''), chips, plain('Ожидаем от клиента')] },
    { values: [plain('3 месяц'), plain('Источники'), plain(''), plain(''),
      plain('Копии https://example.invalid/one  https://example.invalid/two javascript:alert(1)'), plain('В работе')] },
  ] }] }] };
  const report = weekly.analyzeWeeklyTasks(selected, grid, recognizer);
  const doc = weekly.prepareWeeklyDocument(report);
  const text = doc.requests[0].insertText.text;
  const styled = doc.requests.filter(row => row.updateTextStyle).map(({ updateTextStyle: { range, textStyle } }) =>
    [text.slice(range.startIndex - 1, range.endIndex - 1), textStyle.link.url]);
  assert.deepEqual(styled, [
    [taskLabel, 'https://example.invalid/catalog'],
    ['📄 ТЗ', 'https://example.invalid/spec'],
    ['Проверка', 'https://example.invalid/check'],
    ['Документ № 1', 'https://example.invalid/chip-1'],
    ['Документ № 2', 'https://example.invalid/chip-2'],
    ['https://example.invalid/one', 'https://example.invalid/one'],
    ['https://example.invalid/two', 'https://example.invalid/two'],
  ]);
});
