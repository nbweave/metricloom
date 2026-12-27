const data =
  $('Нормализовать позиции Topvisor')
    .first()
    .json;

const summary =
  Array.isArray(data.summary)
    ? data.summary
    : [];

const rows =
  Array.isArray(data.rows)
    ? data.rows
    : [];

function languageLabel(value) {
  const normalized =
    String(value || '')
      .trim();

  return normalized
    ? normalized.toUpperCase()
    : 'LANG';
}

const availableLanguages =
  (
    Array.isArray(data.available_languages) &&
    data.available_languages.length
      ? data.available_languages
      : summary.map(item => item?.lang)
  )
    .map(value => String(value || '').trim().toLowerCase())
    .filter(Boolean)
    .filter((value, index, array) =>
      array.indexOf(value) === index
    )
    .sort((a, b) =>
      a.localeCompare(b, 'en', { sensitivity: 'base' })
    );

const sortedSummary =
  [...summary].sort((a, b) => {
    const left = [
      String(a?.lang || ''),
      String(a?.searcher_name || ''),
      String(a?.region_name || ''),
      String(a?.country_code || ''),
      String(a?.device ?? '')
    ].join('|');

    const right = [
      String(b?.lang || ''),
      String(b?.searcher_name || ''),
      String(b?.region_name || ''),
      String(b?.country_code || ''),
      String(b?.device ?? '')
    ].join('|');

    return left.localeCompare(
      right,
      'en',
      { sensitivity: 'base' }
    );
  });

const deviceLabels = {
  0: 'ПК',
  1: 'Планшеты',
  2: 'Мобильные'
};

function deviceLabel(value) {
  return deviceLabels[Number(value)] ?? `device=${value}`;
}

function valueOrBlank(value) {
  return value === null || value === undefined
    ? ''
    : value;
}

function topValue(object, key) {
  return object && object[key] !== undefined
    ? object[key]
    : '';
}

function formatDate(value) {
  const match = String(value || '')
    .match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) {
    return String(value || '');
  }

  return `${match[3]}.${match[2]}.${match[1]}`;
}

function formatPeriod(from, to) {
  if (!from && !to) return '';
  if (from === to) return formatDate(from);
  return `${formatDate(from)} – ${formatDate(to)}`;
}

function cleanProjectName(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanSheetTitle(value) {
  return String(value || '')
    .replace(/[\\/:?*\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

const usedSheetTitles = new Set(['итоги']);

function uniqueSheetTitle(baseValue) {
  const base =
    cleanSheetTitle(baseValue) ||
    'Лист';

  let candidate = base;
  let index = 2;

  while (
    usedSheetTitles.has(
      candidate.toLowerCase()
    )
  ) {
    const suffix = ` ${index}`;

    candidate =
      cleanSheetTitle(
        base.slice(0, 100 - suffix.length) +
        suffix
      );

    index += 1;
  }

  usedSheetTitles.add(
    candidate.toLowerCase()
  );

  return candidate;
}

function quoteSheet(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

function validGscProperty(property) {
  return typeof property === 'string' && property === property.trim() && (
    /^sc-domain:[^\s\\/:@?#]+\.[^\s\\/:@?#]+$/.test(property) ||
    /^https?:\/\/[^/\s\\?#@]+(?:\/[^\s\\?#]*)?$/i.test(property)
  );
}

const explicitGscDateKeys = ['period_from', 'period_to', 'comparison_from', 'comparison_to'];

function validGscDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}

function positionsGscPeriods(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !Object.hasOwn(request, 'site_property')) return null;

  const keys = Object.keys(request);
  if (keys.length === 2 && Object.hasOwn(request, 'calendar_month')) {
    const month = request.calendar_month;
    if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) return null;

    const [year, monthNumber] = month.split('-').map(Number);
    const currentTo = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    const previousTo = new Date(Date.UTC(year, monthNumber - 1, 0)).toISOString().slice(0, 10);
    return {
      current_period_from: `${month}-01`,
      current_period_to: currentTo,
      previous_period_from: `${previousTo.slice(0, 7)}-01`,
      previous_period_to: previousTo
    };
  }

  if (keys.some(key => key !== 'site_property' && !explicitGscDateKeys.includes(key))) return null;
  const { period_from: currentFrom, period_to: currentTo } = request;
  const previousFrom = request.comparison_from ?? '';
  const previousTo = request.comparison_to ?? '';
  // Only omitted fields or an explicitly blank pair mean no comparison.
  if (['comparison_from', 'comparison_to'].some(key => Object.hasOwn(request, key) && typeof request[key] !== 'string')) return null;
  if (![currentFrom, currentTo].every(validGscDate) || currentFrom > currentTo) return null;
  if (previousFrom || previousTo) {
    if (![previousFrom, previousTo].every(validGscDate) || previousFrom > previousTo || previousTo >= currentFrom) return null;
  }
  return {
    current_period_from: currentFrom,
    current_period_to: currentTo,
    previous_period_from: previousFrom,
    previous_period_to: previousTo
  };
}

function isGscPosition(value) {
  return value === null || Number.isFinite(value);
}

function gscChangeOrBlank(current, previous, change) {
  return current === null || previous === null ? '' : valueOrBlank(change);
}

function validGscQuery(row) {
  return typeof row?.query === 'string' && row.query.trim() !== '' &&
    typeof row.previous_available === 'boolean' &&
    isGscPosition(row.current_position) && isGscPosition(row.previous_position) &&
    isGscPosition(row.position_change) &&
    (row.previous_available || row.previous_position === null);
}

const gscQueryLimit = 1000;

function validGscQuerySample(rows) {
  if (!Array.isArray(rows) || rows.length > gscQueryLimit) return false;
  const seen = new Set();
  return rows.every(row => {
    if (typeof row?.query !== 'string' || row.query.trim() !== row.query || !row.query ||
        seen.has(row.query) || !isGscPosition(row.position)) return false;
    seen.add(row.query);
    return true;
  });
}

function unavailableGsc(reason) {
  return { warnings: [`Данные GSC недоступны. ${reason}`] };
}

function readPositionsGsc(input) {
  if (!input || !Object.hasOwn(input, 'positions_gsc_request')) {
    return null;
  }

  // The workflow supplies the request independently of the GSC snapshot.
  const request = input.positions_gsc_request;
  const expectedPeriods = positionsGscPeriods(request);
  if (!validGscProperty(request?.site_property) || !expectedPeriods) {
    return unavailableGsc('Укажите точный ресурс GSC и текущий период, два непересекающихся периода или календарный месяц.');
  }

  const snapshot = input.positions_gsc_snapshot;
  if (snapshot == null) {
    return unavailableGsc('Снимок GSC для этого отчёта отсутствует.');
  }

  if (typeof snapshot.site_property !== 'string' || typeof snapshot.gsc_available !== 'boolean' ||
      snapshot.report_type !== 'positions' || snapshot.project_key !== data.project_key) {
    return unavailableGsc('Получен некорректный снимок GSC.');
  }

  if (snapshot.site_property !== request.site_property) {
    return unavailableGsc('Ресурс в снимке GSC не совпадает с запрошенным ресурсом.');
  }

  if (Object.entries(expectedPeriods).some(([key, date]) => snapshot[key] !== date)) {
    return unavailableGsc('Периоды в снимке GSC не совпадают с выбранными датами.');
  }

  if (!snapshot.gsc_available) {
    return unavailableGsc(snapshot.gsc_status === 'api_error'
      ? 'Запрос к Google Search Console завершился ошибкой.'
      : 'Google Search Console не предоставил доступный результат.');
  }

  const { summary, queries, queries_current, queries_previous } = snapshot;
  const hasComparison = Boolean(expectedPeriods.previous_period_from);
  if (
    !['ready', 'empty'].includes(snapshot.gsc_status) || !Array.isArray(queries) ||
    !isGscPosition(summary?.current?.position) || !isGscPosition(summary?.previous?.position) ||
    !isGscPosition(summary?.change?.position) || !queries.every(validGscQuery) ||
    !validGscQuerySample(queries_current) || !validGscQuerySample(queries_previous)
  ) {
    return unavailableGsc('Получен некорректный снимок GSC.');
  }
  if (!hasComparison && (summary.previous.position !== null || summary.change.position !== null ||
      queries_previous.length || queries.some(row => row.previous_available ||
        row.previous_position !== null || row.position_change !== null))) {
    return unavailableGsc('Получен некорректный снимок GSC.');
  }

  const warnings = [];
  // Derive Positions warnings from validated fields. Snapshot diagnostics can include upstream details.
  if (summary.current.position === null) {
    warnings.push('В данных GSC нет средней позиции за текущий период.');
  }
  if (hasComparison && summary.previous.position === null) {
    warnings.push('В данных GSC нет средней позиции за предыдущий период.');
  }
  const unmatchedQueries = queries.filter(row => !row.previous_available).length;
  if (hasComparison && unmatchedQueries > 0) {
    warnings.push(`В выборке за предыдущий период не найдены запросы текущего периода (${unmatchedQueries}). Предыдущие позиции и изменения по ним оставлены пустыми.`);
  }

  return { snapshot, warnings, hasComparison };
}

const positionsGsc = readPositionsGsc($input.first()?.json);
const uniqueWarnings = [...new Set([
  ...(Array.isArray(data.warnings) ? data.warnings : []),
  ...(positionsGsc?.warnings ?? [])
].filter(Boolean))];

const presentationQueryLimit = 100;

const topBands = [
  ['TOP 1–3', 'top_1_3', 3],
  ['TOP 1–10', 'top_1_10', 10],
  ['TOP 1–30', 'top_1_30', 30],
  ['TOP 100', 'top_100', 100]
];

function topRows(current, previous, change, showComparison = true) {
  return topBands.map(([label, key]) => {
    const row = ['', label, topValue(current, key)];
    if (showComparison) {
      row.push(label, topValue(previous, key), label, topValue(change, key));
    }
    return row;
  });
}

function selectedDates(item) {
  return {
    from: item.selected_date_from ?? item.date_from,
    to: item.selected_date_to ?? item.date_to
  };
}

function isSingleDate(item) {
  const { from, to } = selectedDates(item);
  return Boolean(from && from === to);
}

function setSideValue(values, mainColumns, index, left, right) {
  while (values.length <= index) values.push(Array(mainColumns + 2).fill(''));
  values[index][mainColumns] = left;
  values[index][mainColumns + 1] = right;
}

function addTopSideBlock(values, mainColumns, rowIndex, label, dateLabel, stats) {
  setSideValue(values, mainColumns, rowIndex, label, dateLabel);
  topBands.forEach(([band, key], index) =>
    setSideValue(values, mainColumns, rowIndex + index + 1, band, topValue(stats, key)));
}

const cleanName =
  cleanProjectName(
    data.project_name ||
    `project-${data.project_id}`
  );

const spreadsheetTitle = (
  `SEO Позиции — ${cleanName} — ` +
  `${data.requested_period_from}_${data.requested_period_to}`
).slice(0, 150);

const summaryValues = [];
const summaryBoldRows = [];

function pushSummary(row, bold = false) {
  if (bold) {
    summaryBoldRows.push(
      summaryValues.length
    );
  }

  summaryValues.push(row);
}

pushSummary(
  ['Отчёт по позициям Topvisor'],
  true
);

pushSummary([
  'Проект',
  data.project_name || ''
]);

pushSummary([
  'URL',
  data.project_url || ''
]);

pushSummary([
  'Период',
  formatPeriod(
    data.requested_period_from,
    data.requested_period_to
  )
]);

pushSummary([
  'Языки проекта',
  availableLanguages.length
    ? availableLanguages
        .map(languageLabel)
        .join(', ')
    : 'Не определены'
]);

pushSummary([
  'Предупреждения',
  uniqueWarnings.length
    ? uniqueWarnings.join(' | ')
    : 'Нет'
]);

pushSummary([]);

const writeData = [];
const sheetSpecs = [
  {
    title: 'Итоги',
    type: 'summary',
    bold_rows: summaryBoldRows,
    freeze_rows: 1,
    filter_start_row: null
  }
];

function regionBaseTitle(item) {
  const sampleRow = rows.find(
    row =>
      Number(row.region_index) ===
      Number(item.region_index)
  );

  const lang =
    languageLabel(
      item.lang ||
      sampleRow?.lang ||
      ''
    );

  const country =
    String(
      item.country_code ||
      sampleRow?.country_code ||
      ''
    )
      .trim()
      .toUpperCase();

  const region =
    String(item.region_name || '')
      .trim();

  const searcher =
    String(item.searcher_name || '')
      .trim();

  const deviceSuffix =
    Number(item.device) === 0
      ? ''
      : ` ${deviceLabel(item.device)}`;

  const location =
    country ||
    region ||
    String(item.region_index || '');

  return (
    `${lang} - ${searcher} ${location}${deviceSuffix}`
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function buildRegionSheet(item) {
  const title =
    uniqueSheetTitle(
      regionBaseTitle(item)
    );

  const regionRows = rows.filter(
    row =>
      Number(row.region_index) ===
      Number(item.region_index)
  );

  const single = isSingleDate(item);
  const { from, to } = selectedDates(item);
  const mainColumns = single ? 3 : 5;
  const dateHeader = (date, fallback) => date ? formatDate(date) : fallback;
  const columns = ['Запросы', 'Целевая ссылка'];
  if (single) {
    columns.push(dateHeader(to, 'Позиция'));
  } else {
    columns.push(dateHeader(from, 'Позиция начало'), dateHeader(to, 'Позиция конец'), 'Что изменилось');
  }

  const values = [
    [
      languageLabel(item.lang), item.searcher_name || '', item.region_name || '',
      ...Array(mainColumns - 1).fill('')
    ],
    [...columns, '', '']
  ];

  for (const row of regionRows) {
    const query = [row.keyword || '', row.target_url || ''];
    if (single) {
      query.push(valueOrBlank(row.position_to));
    } else {
      query.push(valueOrBlank(row.position_from), valueOrBlank(row.position_to), row.movement_label || '');
    }
    values.push([...query, '', '']);
  }

  if (single) {
    addTopSideBlock(values, mainColumns, 2, 'Дата проверки', to ? formatDate(to) : '', item.to);
  } else {
    addTopSideBlock(values, mainColumns, 2, 'Предыдущий период', from ? formatDate(from) : '', item.from);
    addTopSideBlock(values, mainColumns, 9, 'Текущий период', to ? formatDate(to) : '', item.to);
  }

  writeData.push({
    range: `${quoteSheet(title)}!A1`,
    majorDimension: 'ROWS',
    values
  });

  sheetSpecs.push({
    title,
    type: 'topvisor_region',
    region_index: Number(item.region_index),
    language: String(item.lang || ''),
    bold_rows: single ? [0, 1, 2] : [0, 1, 2, 9],
    freeze_rows: 2,
    filter_start_row: 1,
    filter_columns: mainColumns
  });

  return title;
}

let currentSummaryLanguage = null;

for (const item of sortedSummary) {
  const itemLanguage =
    languageLabel(item.lang);

  if (itemLanguage !== currentSummaryLanguage) {
    if (currentSummaryLanguage !== null) {
      pushSummary([]);
    }

    pushSummary(
      [`Язык ${itemLanguage}`],
      true
    );

    currentSummaryLanguage =
      itemLanguage;
  }

  const deviceSuffix =
    Number(item.device) === 0
      ? ''
      : ` / ${deviceLabel(item.device)}`;

  const single = isSingleDate(item);
  const { from, to } = selectedDates(item);
  const datedLabel = (label, date) => date ? `${label} (${formatDate(date)})` : label;
  const searcher = item.searcher_name || '';
  const header = [
    `${itemLanguage} — ${searcher} ${item.region_name || ''} Topvisor${deviceSuffix}`.trim(),
    datedLabel(single ? 'Дата проверки' : 'Текущий период', to),
    searcher
  ];
  if (!single) header.push(datedLabel('Предыдущий период', from), searcher, 'Разница', searcher);
  pushSummary(header, true);

  for (const row of topRows(item.to, item.from, item.change, !single)) pushSummary(row);

  if (!single && item.comparison_complete !== true) {
    pushSummary([
      'Полнота сравнения',
      'Недостаточно данных для сравнения. Разница TOP не рассчитывается.'
    ]);
  }

  pushSummary([]);
  buildRegionSheet(item);
}

function hasGscRank(row) {
  return row.position !== null && row.position >= 1;
}

function gscTopCounts(sample) {
  return Object.fromEntries(topBands.map(([, key, max]) => [
    key, sample.filter(row => hasGscRank(row) && row.position <= max).length
  ]));
}

function gscSampleLimitLabel(sample) {
  return sample.length === gscQueryLimit ? `${gscQueryLimit} (достигнут)` : gscQueryLimit;
}

function appendGscSheet(snapshot, hasComparison) {
  const title = uniqueSheetTitle('GSC — Запросы');
  const currentPeriod = formatPeriod(snapshot.current_period_from, snapshot.current_period_to);
  const previousPeriod = hasComparison ? formatPeriod(snapshot.previous_period_from, snapshot.previous_period_to) : '';
  const mainColumns = hasComparison ? 4 : 2;
  const currentSample = snapshot.queries_current;
  const previousSample = snapshot.queries_previous;
  const currentTop = gscTopCounts(currentSample);
  const previousTop = gscTopCounts(previousSample);
  const changeTop = Object.fromEntries(topBands.map(([, key]) => [key, currentTop[key] - previousTop[key]]));
  const coverage = 'TOP рассчитан по средней позиции каждого запроса из выборки своего периода. ' +
    (hasComparison ? 'Состав выборок может различаться. ' : '') +
    'GSC может возвращать только часть запросов. Средние позиции GSC отличаются от замеров Topvisor.';
  // Code046's empty status describes the current aggregate, not the query list.
  const queryStatus = snapshot.queries.length
    ? 'Выборка запросов текущего периода'
    : 'За текущий период GSC не вернул запросы.';
  const positionChangeLabel = 'Изменение позиции (+ означает улучшение)';
  const values = [
    ['Google Search Console', snapshot.site_property, ...(hasComparison ? [queryStatus] : [])],
    ['Запрос', `Средняя позиция (${currentPeriod})`,
      ...(hasComparison ? [`Средняя позиция (${previousPeriod})`, positionChangeLabel] : [])],
    ...snapshot.queries.map(row => [
      row.query,
      valueOrBlank(row.current_position),
      ...(hasComparison ? [valueOrBlank(row.previous_position),
        gscChangeOrBlank(row.current_position, row.previous_position, row.position_change)] : [])
    ])
  ];
  // The same side-block renderer is used by the Topvisor detail sheets.
  const topBlockRows = hasComparison ? [2, 9] : [2];
  function addGscTopBlock(index, label, period, sample, top) {
    addTopSideBlock(values, mainColumns, index, label, period, top);
    setSideValue(values, mainColumns, index + 5, 'Строки от GSC / со средней позицией от 1',
      `${sample.length} / ${sample.filter(hasGscRank).length}`);
    setSideValue(values, mainColumns, index + 6, 'Лимит строк на период', gscSampleLimitLabel(sample));
  }
  if (hasComparison) addGscTopBlock(2, 'Предыдущий период', previousPeriod, previousSample, previousTop);
  addGscTopBlock(hasComparison ? 9 : 2, 'Текущий период', currentPeriod, currentSample, currentTop);
  const coverageRow = hasComparison ? 17 : 10;
  setSideValue(values, mainColumns, 0, 'Запросы GSC', queryStatus);
  setSideValue(values, mainColumns, coverageRow, 'Основа TOP GSC', coverage);

  writeData.push({
    range: `${quoteSheet(title)}!A1`,
    majorDimension: 'ROWS',
    values
  });

  sheetSpecs.push({
    title,
    type: 'gsc_queries',
    bold_rows: [0, 1, ...topBlockRows],
    freeze_rows: 2,
    filter_start_row: snapshot.queries.length ? 1 : null,
    filter_end_row: snapshot.queries.length + 2,
    filter_columns: mainColumns,
    query_rows: snapshot.queries.length,
    top_block_rows: topBlockRows,
    coverage_row: coverageRow,
    grid_properties: { rowCount: Math.max(1000, values.length), columnCount: 26 }
  });

  const { current, previous, change } = snapshot.summary;
  pushSummary(['Ресурс GSC', snapshot.site_property]);
  pushSummary(['Google GSC', `Текущий период (${currentPeriod})`, '',
    ...(hasComparison ? [`Предыдущий период (${previousPeriod})`, '', 'Разница'] : [])], true);
  for (const row of topRows(currentTop, previousTop, changeTop, hasComparison)) pushSummary(row);

  pushSummary(['Строки запросов, полученные от GSC', '', currentSample.length,
    ...(hasComparison ? ['', previousSample.length] : [])]);
  pushSummary([
    'Строки со средней позицией от 1', '', currentSample.filter(hasGscRank).length,
    ...(hasComparison ? ['', previousSample.filter(hasGscRank).length] : [])
  ]);
  pushSummary([
    'Лимит строк на период', '', gscSampleLimitLabel(currentSample),
    ...(hasComparison ? ['', gscSampleLimitLabel(previousSample)] : [])
  ]);
  pushSummary([hasComparison ? 'Основа сравнения GSC' : 'Основа TOP GSC', coverage]);
  pushSummary(['Период GSC', currentPeriod, ...(hasComparison ? [previousPeriod, positionChangeLabel] : [])], true);
  pushSummary([
    'Средняя позиция GSC',
    valueOrBlank(current.position),
    ...(hasComparison ? [valueOrBlank(previous.position),
      gscChangeOrBlank(current.position, previous.position, change.position)] : [])
  ]);
  if (snapshot.queries.length === 0) {
    pushSummary(['Запросы GSC', queryStatus]);
  }
}

if (positionsGsc) {
  pushSummary([positionsGsc.hasComparison ? 'Google Search Console — сравнение периодов' : 'Google Search Console'], true);
  if (positionsGsc.snapshot) {
    appendGscSheet(positionsGsc.snapshot, positionsGsc.hasComparison);
  } else {
    pushSummary(['Данные GSC', positionsGsc.warnings[0]]);
  }
}

writeData.unshift({
  range: 'Итоги!A1',
  majorDimension: 'ROWS',
  values: summaryValues
});

const addSheetsBody = {
  requests:
    sheetSpecs
      .filter(spec => spec.title !== 'Итоги')
      .map(spec => ({
        addSheet: {
          properties: {
            title: spec.title,
            ...(spec.grid_properties ? { gridProperties: spec.grid_properties } : {})
          }
        }
      }))
};

return [{
  json: {
    report_type: 'positions',
    project_key: data.project_key,
    project_id: data.project_id,
    project_name: data.project_name,
    project_url: data.project_url,
    language: null,
    language_mode: 'all',
    available_languages:
      availableLanguages,
    languages_count:
      availableLanguages.length,
    requested_period_from:
      data.requested_period_from,
    requested_period_to:
      data.requested_period_to,

    warnings: uniqueWarnings,
    spreadsheet_title: spreadsheetTitle,
    topvisor_has_comparison: sortedSummary.some(item => !isSingleDate(item)),

    presentation_query_limit:
      presentationQueryLimit,

    sheet_specs: sheetSpecs,
    summary_bold_rows: summaryBoldRows,
    add_sheets_body: addSheetsBody,

    write_body: {
      valueInputOption: 'RAW',
      data: writeData
    }
  }
}];
