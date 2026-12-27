import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import adapter from '../../src/n8n/tasks-adapter.js';
import trackerCellLinks from '../../src/n8n/tracker-cell-links.js';
import recognizer from '../../src/tracker/tracker-recognition.js';

const {
  trackerGridUrl, trackerSummaryGridUrl, readTrackerGrid, readTrackerGridValues, taskReferenceLinks, applyTasksTrackerLinks,
} = trackerCellLinks;

const target = slug => 'https://example.invalid/' + slug;
const tab = (title, ...data) => ({ properties: { title }, data });
const sheet = (title, ...data) => ({ sheets: [tab(title, ...data)] });
const rich = (uri, startIndex = 0) => ({ startIndex, chip: { richLinkProperties: { uri } } });
const formatted = formattedValue => ({ formattedValue });
const file = (label, uri) => ({
  formattedValue: label,
  userEnteredValue: { stringValue: '@' },
  chipRuns: [rich(uri)],
});
const formatRun = (uri, startIndex = 0) => ({ startIndex, format: { link: { uri } } });
const gridColumn = (column, row, ...values) => ({
  startColumn: column.charCodeAt(0) - 65,
  startRow: row - 1,
  rowData: values.map(value => ({ values: [value] })),
});

function linkedText(reference, spans) {
  return taskReferenceLinks(reference, 0, spans).map(span =>
    [reference.slice(span.start, span.end), span.url]);
}

test('request targets only known tracker ranges and masks any unrelated grid or chip fields', () => {
  const weekly = new URL(trackerGridUrl('Synthetic-ID_', 'П'));
  assert.equal(weekly.pathname, '/v4/spreadsheets/Synthetic-ID_');
  assert.deepEqual(weekly.searchParams.getAll('ranges'), ["'П'!A:J"]);
  const weeklyFields = weekly.searchParams.get('fields');
  assert.match(weeklyFields, /userEnteredFormat\(textFormat\(link\(uri\)\),backgroundColor,backgroundColorStyle\)/);
  assert.match(weeklyFields, /effectiveFormat\(backgroundColor,backgroundColorStyle\)/);
  const monthly = new URL(trackerGridUrl('Synthetic-ID_', 'Трекер', ['E', 'F', 'E'], 14));
  assert.deepEqual(monthly.searchParams.getAll('ranges'), ["'Трекер'!E1:E14", "'Трекер'!F1:F14"]);
  const fields = monthly.searchParams.get('fields');
  assert.match(fields, /userEnteredValue\(stringValue\)/);
  assert.match(fields, /chipRuns\(startIndex,chip\(richLinkProperties\(uri\)\)\)/);
  assert.doesNotMatch(fields, /effectiveFormat|backgroundColor|effectiveValue|note|formulaValue|personProperties|developerMetadata/);
  for (const mask of [fields, weeklyFields]) {
    assert.equal([...mask].reduce((count, char) => count + (char === '(') - (char === ')'), 0), 0);
  }
  assert.equal(trackerGridUrl('anything', 'Личное'), '');
  assert.equal(trackerGridUrl('anything', 'П', ['K'], 5), '');
  assert.equal(trackerGridUrl('anything', 'П', ['E'], 0), '');
  assert.equal(trackerGridUrl('x?fields=secret', 'П'), '');
});

test('weekly grid retains explicit gray coordinates without giving styling-only cells a value', () => {
  const gray = { red: .85, green: .85, blue: .85 };
  const white = { red: 1, green: 1, blue: 1 };
  const result = readTrackerGridValues(sheet('П',
    gridColumn('A', 2,
      { ...formatted('Группа'), userEnteredFormat: { backgroundColor: gray } },
      { ...formatted('Другой цвет'), effectiveFormat: { backgroundColorStyle: { rgbColor: white } },
        userEnteredFormat: { backgroundColor: gray } },
      { ...formatted('Чёрный'), effectiveFormat: { backgroundColor: {} } },
      { ...formatted('Зелёный'), effectiveFormat: { backgroundColor: { green: .85 } } },
      { ...formatted('Тема'), effectiveFormat: { backgroundColorStyle: { themeColor: 'ACCENT1' } } },
      { ...formatted('Без фона'), effectiveFormat: {} }),
    gridColumn('E', 8, { effectiveFormat: { backgroundColorStyle: { rgbColor: gray } } })), 'П');
  assert.deepEqual(result.tracker_gray_cells, ['A2', 'E8']);
  assert.deepEqual(result.values, [[], ['Группа'], ['Другой цвет'], ['Чёрный'], ['Зелёный'], ['Тема'], ['Без фона']]);
  assert.deepEqual(result.tracker_links, {});
});

test('formatted rows retain sheet positions, labels and interior blanks while link indexes stay absolute', () => {
  const label = 'Документ 🧾';
  const response = sheet('Трекер', {
    rowData: [
      { values: [formatted('Заголовок'), {}, formatted('Дата')] },
      {},
      { values: [{}, formatted('Связанный текст')] },
    ],
  }, gridColumn('F', 3, file(label, target('file'))));
  const result = readTrackerGridValues(response, 'Трекер');
  assert.deepEqual(result.values, [
    ['Заголовок', '', 'Дата'], [], ['', 'Связанный текст', '', '', '', label],
  ]);
  assert.deepEqual(linkedText(label, result.tracker_links.F3), [[label, target('file')]]);
  assert.deepEqual(readTrackerGridValues(sheet('П'), 'П').values, []);
  assert.deepEqual(readTrackerGridValues(response, 'П'), { error: true });
  assert.deepEqual(readTrackerGridValues({ error: 'synthetic' }, 'П'), { error: true });
});

test('mixed inline rich-text runs, multiple chips and cell-wide formula links preserve UTF-16 label ranges', () => {
  const plain = '🔧 Ярлык и второй 📎 и https://example.invalid/literal';
  const second = plain.indexOf('второй');
  const richText = {
    formattedValue: plain, userEnteredValue: { stringValue: plain },
    textFormatRuns: [
      formatRun(target('first'), plain.indexOf('Ярлык')),
      { startIndex: plain.indexOf(' и') },
      formatRun(target('second'), second),
      { startIndex: plain.indexOf(' и', second) },
    ],
  };
  const firstLabel = 'Документ 🧾';
  const secondLabel = 'Таблица 📊';
  const raw = 'Файлы: @ и @.';
  const display = 'Файлы: ' + firstLabel + ' и ' + secondLabel + '.';
  const twoChips = {
    formattedValue: display, userEnteredValue: { stringValue: raw },
    chipRuns: [{}, rich(target('document'), raw.indexOf('@')), { startIndex: raw.indexOf('@') + 1 },
      rich(target('table'), raw.lastIndexOf('@')), { startIndex: raw.length - 1 }],
  };
  const formula = { formattedValue: 'Согласование', hyperlink: target('formula') };
  const formattedLink = { formattedValue: 'Ячейка', userEnteredFormat: { textFormat: { link: { uri: target('cell') } } } };
  const result = readTrackerGridValues(sheet('П', gridColumn('E', 1, richText, twoChips, formula, formattedLink)), 'П');
  assert.deepEqual(linkedText(plain, result.tracker_links.E1), [
    ['Ярлык', target('first')], ['второй 📎', target('second')], [target('literal'), target('literal')],
  ]);
  assert.deepEqual(linkedText(display, result.tracker_links.E2), [
    [firstLabel, target('document')], [secondLabel, target('table')],
  ]);
  assert.deepEqual(linkedText(formula.formattedValue, result.tracker_links.E3), [['Согласование', target('formula')]]);
  assert.deepEqual(linkedText(formattedLink.formattedValue, result.tracker_links.E4), [['Ячейка', target('cell')]]);
});

test('expanded chip run starts link the exact visible labels from Sheets reads', () => {
  const first = 'Документ 🧾'.padEnd(52, 'я');
  const prefix = 'Заметка 🧭'.padEnd(88, 'ж') + ' ';
  const left = 'Первая таблица 📊'.padEnd(55, 'ю');
  const right = 'Второй файл 📎'.padEnd(20, 'а');
  const inline = prefix + first;
  const multiple = left + ' ' + right;
  const expanded = (display, chipRuns) => ({
    formattedValue: display, userEnteredValue: { stringValue: display }, chipRuns,
  });
  const date = { formattedValue: '12.06.2026' };
  const result = readTrackerGridValues(sheet('Трекер', gridColumn('F', 1,
    expanded(first, [{ chip: rich(target('whole')).chip }]),
    expanded(first, [rich(target('closed')), { startIndex: 52, chip: {} }]),
    expanded(inline, [rich(target('inline'), 89), { startIndex: 141 }]),
    expanded(multiple, [rich(target('left')), { startIndex: 55 },
      rich(target('right'), 56), { startIndex: 76 }]),
    expanded('📄Название', [rich(target('bad-unicode'), 1)]),
    expanded(first, [rich(target('bad-order'), 3), { startIndex: 2 }]),
    expanded(first, [rich(target('bad-terminal'), 52)]),
    expanded(first, [rich(target('bad-range')), { startIndex: 53 }]),
    expanded(first, [rich(target('bad-missing')), {}]),
    date,
  )), 'Трекер');
  assert.deepEqual(linkedText(first, result.tracker_links.F1), [[first, target('whole')]]);
  assert.deepEqual(linkedText(first, result.tracker_links.F2), [[first, target('closed')]]);
  assert.deepEqual(linkedText(inline, result.tracker_links.F3), [[first, target('inline')]]);
  assert.deepEqual(linkedText(multiple, result.tracker_links.F4), [[left, target('left')], [right, target('right')]]);
  assert.deepEqual(Object.keys(result.tracker_links), ['F1', 'F2', 'F3', 'F4']);
  assert.equal(result.values[9][5], date.formattedValue);
});

test('labels and mismatched cells never supply inferred destinations', () => {
  const label = 'Совпадающее название';
  const raw = '@@';
  const grid = sheet('Трекер',
    gridColumn('E', 1,
      file(label, target('wrong-label')),
      { formattedValue: label, userEnteredValue: { stringValue: raw },
        chipRuns: [rich(target('unclear1')), rich(target('unclear2'), 1)] },
      file(label, 'javascript:alert(1)'),
      file(label, target('correct')),
      file(label, target('out-of-range'))
    ),
    gridColumn('F', 4, file(label, target('other-column')))
  );
  const values = [
    ['', '', '', '', 'Изменённое название'],
    ['', '', '', '', label],
    ['', '', '', '', label],
    ['', '', '', '', label],
  ];
  assert.deepEqual(readTrackerGrid(grid, 'Трекер', values), {
    E4: [{ start: 0, end: label.length, url: target('correct') }],
  });
  assert.equal(readTrackerGrid(grid, 'П', values), null);
  assert.deepEqual(taskReferenceLinks('drive.google.com/file/d/example', 0), []);
  assert.deepEqual(taskReferenceLinks('https://user@example.invalid http:///a https://256.1.2.3 https://example.invalid:99999'), []);
  assert.deepEqual(linkedText(target('visible'), [
    { start: 0, end: target('visible').length, url: target('actual') },
  ]), [[target('visible'), target('actual')]]);
});

const trackerHeader = ['Месяц работы', 'Задача', 'Дата начала', 'Дата окончания', 'Статус по задаче',
  'Ссылка на документ', 'Статус файла'];
const taskTitle = '🔧 Выполненная   задача';
const normalizedTitle = '🔧 Выполненная задача';
const monthlyLabel = 'Набор   🧾 документов';
const normalizedLabel = 'Набор 🧾 документов';
const monthlyValues = [
  trackerHeader,
  ['Май'],
  ['', 'Группа:'],
  ['', taskTitle, '01.05.2026', '02.05.2026', 'Выполнено', monthlyLabel],
  ['', 'Ожидание', '01.05.2026', '03.05.2026', 'В работе', monthlyLabel, 'Ожидает согласования'],
  ['Июнь'],
  ['', 'План на июнь', '01.06.2026', '02.06.2026', 'Запланировано', monthlyLabel],
  ['Июль'],
  ['', 'Пропущенная задача', '01.07.2026', '02.07.2026', 'Выполнено', monthlyLabel],
];
const valuesResponse = { range: 'Трекер!A1:K1000', majorDimension: 'ROWS', values: monthlyValues };
function monthlyGridFor(values, linkCells) {
  return sheet('Трекер', {
    rowData: values.map((row, index) => ({ values: row.map((value, col) =>
      linkCells[String.fromCharCode(65 + col) + (index + 1)] ?? formatted(value)) })),
  });
}

const monthlyLinkCells = {
  B3: file(monthlyValues[2][1], target('title-parent')),
  B4: file(taskTitle, target('title-completed')),
  B5: { formattedValue: monthlyValues[4][1], hyperlink: target('title-waiting') },
  E4: file(monthlyValues[3][4], target('wrong-column')),
  F4: file(monthlyLabel, target('completed')),
  F5: file(monthlyLabel, target('waiting')),
  F7: file(monthlyLabel, target('plan')),
  F9: file(monthlyLabel, target('excluded')),
};
const monthlyGrid = monthlyGridFor(monthlyValues, monthlyLinkCells);
const context = {
  task_sheet_name: 'Трекер', task_format: 'tracker', requested_month: '2026-05',
  spreadsheet_id: 'SYNTHETIC', project_name: 'Синтетический пример',
};
const operator = { current: [{ heading: 'Май' }], next: [{ heading: 'Июнь' }] };

function flatten(tasks) {
  return tasks.flatMap(task => [task, ...flatten(task.children ?? [])]);
}

function assertSelectedLinks(result) {
  assert.equal(result.status, 'success');
  assert.deepEqual(result.counts, { completed: 1, waiting_client: 1, next_plan: 1 });
  for (const [items, slug] of [[result.completed, 'completed'], [result.waiting_client, 'waiting'],
    [result.waiting_client_groups[0].tasks, 'waiting'], [result.next_plan, 'plan']]) {
    const available = flatten(items).filter(task => task.link);
    assert.equal(available.length, 1);
    assert.equal(available[0].link, normalizedLabel);
    assert.deepEqual(linkedText(available[0].link, available[0].link_spans), [[normalizedLabel, target(slug)]]);
  }
  assert.deepEqual(flatten(result.completed).flatMap(task => linkedText(task.task, task.task_link_spans)), [
    ['Группа:', target('title-parent')], [normalizedTitle, target('title-completed')],
  ]);
  assert.ok(flatten(result.waiting_client).some(task =>
    linkedText(task.task, task.task_link_spans).some(([, url]) => url === target('title-waiting'))));
  assert.doesNotMatch(JSON.stringify(result.tasks_context_v2), /link_spans/);
  assert.doesNotMatch(JSON.stringify(result), /example\.invalid\/(excluded|wrong-column)/);
}

test('automatic and operator selections preserve selected coordinates, count and labels', () => {
  for (const tasks_block_selection of [undefined, operator]) {
    const selected = tasks_block_selection ? { ...context, tasks_block_selection } : context;
    const result = adapter.runTasksNormalize(valuesResponse, selected, recognizer, {});
    const original = structuredClone(result);
    assert.equal(result[0].json._tasks_recognition_evidence.compatibility_decision.lane,
      tasks_block_selection ? 'operator_block_selection' : 'characterized_legacy_tracker');
    const enriched = applyTasksTrackerLinks(result, monthlyGrid, monthlyValues, 'Трекер');
    assertSelectedLinks(enriched[0].json);
    assert.deepEqual(result, original);
    const restored = JSON.parse(JSON.stringify(enriched, withoutLinkSpans));
    assert.deepEqual(restored, original);
  }
});

function withoutLinkSpans(key, value) {
  return ['link_spans', 'task_link_spans'].includes(key) ? undefined : value;
}

test('identical task and deliverable labels are disambiguated by dates and statuses at the original rows', () => {
  const values = structuredClone(monthlyValues);
  values[4][1] = taskTitle;
  const result = adapter.runTasksNormalize({ ...valuesResponse, values }, context, recognizer, {});
  const cells = { ...monthlyLinkCells, B5: file(taskTitle, target('title-waiting')) };
  const [original] = applyTasksTrackerLinks(result, monthlyGridFor(values, cells), values, 'Трекер');
  assertSelectedLinks(original.json);

  const reordered = structuredClone(values);
  [reordered[3], reordered[4]] = [reordered[4], reordered[3]];
  const reorderedGrid = monthlyGridFor(reordered, {
    ...cells, B4: cells.B5, B5: cells.B4, F4: cells.F5, F5: cells.F4, E4: formatted(reordered[3][4]),
  });
  const [{ json }] = applyTasksTrackerLinks(result, reorderedGrid, values, 'Трекер');
  for (const tasks of [json.completed, json.waiting_client, ...json.waiting_client_groups.map(group => group.tasks)]) {
    for (const task of flatten(tasks).filter(task => task.task === normalizedTitle)) {
      assert.equal(task.task_link_spans, undefined);
      assert.equal(task.link_spans, undefined);
    }
  }
  assert.deepEqual(linkedText(json.next_plan[0].link, json.next_plan[0].link_spans),
    [[normalizedLabel, target('plan')]]);
});

test('row edits and duplicated identities omit supplemental targets while retaining explicit URLs', () => {
  const values = structuredClone(monthlyValues);
  values[3][5] = target('literal-completed');
  const item = adapter.runTasksNormalize({ ...valuesResponse, values }, context, recognizer, {});
  const cells = { B4: monthlyLinkCells.B4, F4: file(values[3][5], target('hidden-completed')) };
  for (const col of [2, 3, 4]) {
    const edited = structuredClone(values);
    edited[3][col] = col === 4 ? 'В работе' : '04.05.2026';
    const [result] = applyTasksTrackerLinks(item, monthlyGridFor(edited, cells), values, 'Трекер');
    assert.deepEqual(result.json.completed, item[0].json.completed);
  }

  // Both rows expose the same labels. Swapping their underlying targets
  // therefore cannot be detected by comparing the visible values alone.
  values[8] = [...values[3]];
  const duplicated = adapter.runTasksNormalize({ ...valuesResponse, values }, context, recognizer, {});
  const grid = monthlyGridFor(values, {
    B4: file(taskTitle, target('hidden-title-of-other-row')),
    F4: file(values[3][5], target('hidden-reference-of-other-row')),
    B9: cells.B4,
    F9: cells.F4,
  });
  const [result] = applyTasksTrackerLinks(duplicated, grid, values, 'Трекер');
  assert.deepEqual(result.json.completed, duplicated[0].json.completed);
  const task = flatten(result.json.completed).find(task => task.task === normalizedTitle);
  assert.deepEqual(linkedText(task.link, task.link_spans), [[target('literal-completed'), target('literal-completed')]]);
});

test('supplemental links use the entire reporting row on both supported sheets', () => {
  for (const [name, width] of [['П', 10], ['Трекер', 11]]) {
    const columns = 'ABCDEFGHIJK'.slice(0, width);
    const url = new URL(trackerSummaryGridUrl('SYNTHETIC', name, 4));
    assert.deepEqual(url.searchParams.getAll('ranges'), [...columns].map(col => `'${name}'!${col}1:${col}4`));
    const taskColumn = name === 'П' ? 'A' : 'B';
    const linkColumn = name === 'П' ? 'E' : 'F';
    const row = Array(width).fill('');
    row[columns.indexOf(taskColumn)] = 'Сверить документы';
    row[columns.indexOf(linkColumn)] = 'Документ';
    row[7] = 'На согласовании';
    const other = [...row];
    other[7] = 'Согласовано';
    const values = [row, other];
    const grid = editedRows => sheet(name, { rowData: editedRows.map((cells, index) => ({
      values: cells.map((value, col) => col === columns.indexOf(linkColumn)
        ? file(value, target(index === 0 ? 'first' : 'second')) : formatted(value)),
    })) });
    const control = readTrackerGrid(grid(values), name, values, true, taskColumn);
    assert.equal(control[linkColumn + '1'][0].url, target('first'));
    assert.equal(control[linkColumn + '2'][0].url, target('second'));

    for (let col = 7; col < width; col++) {
      const edited = structuredClone(values);
      edited[0][col] = 'Новое значение';
      const links = readTrackerGrid(grid(edited), name, values, true, taskColumn);
      assert.equal(links[linkColumn + '1'], undefined);
      assert.deepEqual(links[linkColumn + '2'], control[linkColumn + '2']);
    }
    assert.deepEqual(readTrackerGrid(grid([other, row]), name, values, true, taskColumn), {});
  }
});

test('concurrent approval and hidden destination edits preserve selected tasks and unaffected links', () => {
  const values = structuredClone(monthlyValues);
  values[3][7] = 'На согласовании';
  const selected = adapter.runTasksNormalize({ ...valuesResponse, values }, context, recognizer, {});
  const edited = structuredClone(values);
  edited[3][7] = 'Согласовано';
  const grid = monthlyGridFor(edited, {
    ...monthlyLinkCells, F4: file(monthlyLabel, target('later-version')),
  });
  const [result] = applyTasksTrackerLinks(selected, grid, values, 'Трекер');
  const changed = flatten(result.json.completed).find(task => task.task === normalizedTitle);
  assert.equal(changed.link_spans, undefined);
  assert.equal(changed.task_link_spans, undefined);
  assert.deepEqual(linkedText(result.json.next_plan[0].link, result.json.next_plan[0].link_spans),
    [[normalizedLabel, target('plan')]]);
  assert.deepEqual(JSON.parse(JSON.stringify(result, withoutLinkSpans)), selected[0]);
});

test('supplemental failure keeps selected rows and explicit URL rendering available', () => {
  const result = adapter.runTasksNormalize(valuesResponse, context, recognizer, {});
  const [warned] = applyTasksTrackerLinks(result, { error: 'private provider diagnostic' }, monthlyValues, 'Трекер');
  assert.equal(warned.json.status, 'success');
  assert.deepEqual(warned.json.completed, result[0].json.completed);
  assert.match(warned.json.warnings.at(-1), /ссылки из ячеек трекера/);
  assert.doesNotMatch(JSON.stringify(warned.json.warnings), /private provider diagnostic/);
  assert.deepEqual(linkedText(target('literal')), [[target('literal'), target('literal')]]);
});
