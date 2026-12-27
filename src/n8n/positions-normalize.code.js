const historyResponse = $json;

const ctx =
  $('Подготовить history позиций')
    .first()
    .json;


const result =
  historyResponse.result;


if (!result || typeof result !== 'object') {
  throw new Error(
    'Topvisor history не содержит result.'
  );
}


const keywords =
  Array.isArray(result.keywords)
    ? result.keywords
    : [];


const total =
  Number(
    historyResponse.total ??
    keywords.length
  );


if (
  Number.isFinite(total) &&
  keywords.length < total
) {
  throw new Error(
    `Получена неполная выборка Topvisor: ` +
    `${keywords.length} из ${total}.`
  );
}


const projectId =
  Number(ctx.project_id);


const regions =
  Array.isArray(ctx.regions)
    ? ctx.regions
    : [];


if (!projectId) {
  throw new Error(
    'Не найден project_id в контексте history.'
  );
}


if (regions.length === 0) {
  throw new Error(
    'Не найдены regions в контексте history.'
  );
}


const requestedFrom =
  String(ctx.period_from || '').trim();

const requestedTo =
  String(ctx.period_to || '').trim();


const dateSelectionByRegion =
  new Map(
    (Array.isArray(ctx.date_selections)
      ? ctx.date_selections
      : []
    ).map(selection => [
      Number(selection.region_index),
      selection
    ])
  );


function makeRegionLabel(region) {

  const deviceNames = {
    0: 'ПК',
    1: 'Планшет',
    2: 'Смартфон'
  };


  const deviceName =
    deviceNames[
      Number(region.device)
    ] ??
    `device=${region.device}`;


  return [
    region.searcher_name,
    region.region_name,
    deviceName
  ]
    .filter(Boolean)
    .join(' / ');
}


function hasOwn(object, key) {
  return Object.prototype
    .hasOwnProperty
    .call(object, key);
}


/**
 * Отображаем ключевую фразу только в тех конфигурациях,
 * где у неё было измерение НА ОДНОЙ ИЗ ДВУХ ВЫБРАННЫХ ДАТ.
 * Это важно, если у разных регионов разные ручные даты.
 */
function measurementRegionsForKeyword(positionsData) {
  const result = new Set();

  for (const key of Object.keys(positionsData || {})) {
    const parts = key.split(':');
    if (parts.length !== 3) continue;

    const date = String(parts[0] || '');
    const keyProjectId = Number(parts[1]);
    const regionIndex = Number(parts[2]);
    if (keyProjectId !== projectId) continue;

    const selection = dateSelectionByRegion.get(regionIndex);
    if (!selection) continue;

    if (
      date === String(selection.date_from || '').trim() ||
      date === String(selection.date_to || '').trim()
    ) {
      result.add(regionIndex);
    }
  }

  return result;
}


/**
 * Есть запись о проверке (measurement), но она не обязательно
 * содержит найденную позицию.
 *
 * --  -> числовое 100 для совместимости с отчётом,
 *        но found=false. Это НЕ реальная позиция 100.
 * 100 -> реальная 100-я позиция, found=true.
 * нет ключа -> измерение отсутствует, value=null.
 *
 * Неизвестное значение вызывает ошибку, чтобы не создавать
 * ложную позицию и не искажать TOP.
 */
function parsePositionCell(positionsData, key) {
  if (!key || !hasOwn(positionsData, key)) {
    return {
      measured: false,
      found: false,
      value: null,
      relevant_url: ''
    };
  }

  const cell = positionsData[key];
  const raw = cell && typeof cell === 'object'
    ? cell.position
    : undefined;
  const rawText = typeof raw === 'number' || typeof raw === 'string'
    ? String(raw).trim()
    : '';

  if (rawText === '--') {
    return {
      measured: true,
      found: false,
      value: 100,
      relevant_url: String(cell.relevant_url || '')
    };
  }

  if (/^[1-9]\d*$/.test(rawText)) {
    const numericPosition = Number(rawText);
    if (Number.isSafeInteger(numericPosition)) {
      return {
        measured: true,
        found: true,
        value: numericPosition,
        relevant_url: String(cell.relevant_url || '')
      };
    }
  }

  throw new Error(
    'TOPVISOR_POSITION_UNRECOGNIZED: значение position ' +
    JSON.stringify(raw) + ' для измерения ' + key +
    '. Допустимы положительное целое число и "--". ' +
    'Нельзя автоматически приравнивать неизвестное значение к 100.'
  );
}

/**
 * region.depth — КОД настройки, а не количество позиций.
 * Ключи поисковых систем: Google=1, Яндекс=0.
 * Неизвестный ключ/код не превращаем в вымышленное значение TOP-N.
 *
 * API Topvisor: add/positions_2/searchers_regions.
 * Для Яндекса на смартфонах максимальная глубина — 50.
 */
function checkedRangeLabel(region) {
  const depthCode = Number(region.depth);

  if (!Number.isInteger(depthCode) || depthCode < 1) {
    return 'проверенной выдаче Topvisor';
  }

  const rawKey = region.searcher_key;
  const keyAvailable = rawKey !== null && rawKey !== undefined && String(rawKey).trim() !== '';
  const searcherKey = keyAvailable ? Number(rawKey) : null;
  const searcherName = String(region.searcher_name || '').trim().toLowerCase();

  // Если у конфигурации нет числового ключа, используем точное имя.
  // Не распознаём Yandex.com как обычный Яндекс без подтверждения.
  const google = searcherKey === 1 ||
    (!keyAvailable && searcherName === 'google');
  const yandex = searcherKey === 0 ||
    (!keyAvailable && ['яндекс', 'yandex'].includes(searcherName));

  if (google && depthCode >= 1 && depthCode <= 10) {
    return `TOP-${depthCode * 10}`;
  }

  if (yandex) {
    const device = Number(region.device);
    const limits = { 1: 100, 2: 200, 3: 250 };
    if (!Object.prototype.hasOwnProperty.call(limits, depthCode)) {
      return 'проверенной выдаче Topvisor';
    }
    // Яндекс: максимум 50 результатов на смартфонах.
    if (device === 2) {
      return 'TOP-50';
    }
    if (device === 0) {
      return `TOP-${limits[depthCode]}`;
    }
    // Для других типов устройства у Яндекса точная граница не утверждается.
    return 'проверенной выдаче Topvisor';
  }

  return 'проверенной выдаче Topvisor';
}

/**
 * Собираем реальные даты отдельно
 * для каждого region_index.
 */
const datesByRegion =
  new Map();


for (const region of regions) {

  datesByRegion.set(
    Number(region.region_index),
    new Set()
  );
}


for (const keyword of keywords) {

  const positionsData =
    keyword.positionsData &&
    typeof keyword.positionsData === 'object'
      ? keyword.positionsData
      : {};


  for (
    const key of
    Object.keys(positionsData)
  ) {

    const parts =
      key.split(':');


    if (parts.length !== 3) {
      continue;
    }


    const date =
      String(parts[0] || '');

    const keyProjectId =
      Number(parts[1]);

    const regionIndex =
      Number(parts[2]);


    if (
      keyProjectId !== projectId ||
      !datesByRegion.has(regionIndex)
    ) {
      continue;
    }


    datesByRegion
      .get(regionIndex)
      .add(date);
  }
}


/**
 * Никаких подстановок ближайших дат.
 * По каждому региону используем только date_selections.
 * Даты из ответа Topvisor нужны лишь для проверки факта измерения.
 */
const regionPeriods = new Map();

const warnings = Array.isArray(ctx.warnings)
  ? [...ctx.warnings.filter(Boolean)]
  : [];

for (const region of regions) {
  const regionIndex = Number(region.region_index);
  const label = makeRegionLabel(region);
  const selection = dateSelectionByRegion.get(regionIndex);

  if (!selection) {
    throw new Error(
      `Positions: нет date_selections для region_index=${regionIndex}.`
    );
  }

  const selectedFrom = String(selection.date_from || '').trim();
  const selectedTo = String(selection.date_to || '').trim();

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(selectedFrom) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(selectedTo) ||
    selectedFrom > selectedTo
  ) {
    throw new Error(
      `Positions: некорректные точные даты для region_index=${regionIndex}: ` +
      `${selectedFrom} → ${selectedTo}.`
    );
  }

  const availableDates = [
    ...(datesByRegion.get(regionIndex) || new Set())
  ].filter(Boolean).sort();

  const hasFrom = availableDates.includes(selectedFrom);
  const hasTo = availableDates.includes(selectedTo);

  // null означает отсутствие измерения, а не нулевую позицию.
  const dateFrom = hasFrom ? selectedFrom : null;
  const dateTo = hasTo ? selectedTo : null;
  const compareReady = hasFrom && hasTo && selectedFrom !== selectedTo;

  if (!hasFrom) {
    warnings.push(`${label}: нет измерения на выбранную начальную дату ${selectedFrom}.`);
  }
  if (!hasTo && selectedTo !== selectedFrom) {
    warnings.push(`${label}: нет измерения на выбранную конечную дату ${selectedTo}.`);
  }

  regionPeriods.set(regionIndex, {
    available_dates: availableDates,
    selected_date_from: selectedFrom,
    selected_date_to: selectedTo,
    date_from: dateFrom,
    date_to: dateTo,
    compare_ready: compareReady
  });
}


const rows = [];


for (const keyword of keywords) {

  const positionsData =
    keyword.positionsData &&
    typeof keyword.positionsData === 'object'
      ? keyword.positionsData
      : {};

  const measuredRegionIndexes =
    measurementRegionsForKeyword(
      positionsData
    );


  for (const region of regions) {

    const regionIndex =
      Number(region.region_index);


    const regionPeriod =
      regionPeriods.get(
        regionIndex
      );


    /**
     * Не создаём пустую keyword × region строку,
     * если этот keyword вообще не измерялся
     * в данном регионе за выбранный период.
     */
    if (
      !measuredRegionIndexes.has(
        regionIndex
      )
    ) {
      continue;
    }


    const dateFrom =
      regionPeriod?.date_from ||
      null;


    const dateTo =
      regionPeriod?.date_to ||
      null;


    const fromKey =
      dateFrom
        ? `${dateFrom}:${projectId}:${regionIndex}`
        : null;


    const toKey =
      dateTo
        ? `${dateTo}:${projectId}:${regionIndex}`
        : null;


    const from =
      parsePositionCell(
        positionsData,
        fromKey
      );


    const to =
      parsePositionCell(
        positionsData,
        toKey
      );


    let change = null;
    let movement = 'no_comparison';
    let movementLabel = 'Недостаточно данных для сравнения';

    const canCompare =
      regionPeriod?.compare_ready === true &&
      from.measured === true &&
      to.measured === true;

    if (canCompare) {
      const searchRange = checkedRangeLabel(region);

      if (from.found && to.found) {
        change = from.value - to.value;
        if (change > 0) {
          movement = 'improved';
          movementLabel = `Улучшение на ${change} поз.`;
        } else if (change < 0) {
          movement = 'declined';
          movementLabel = `Снижение на ${Math.abs(change)} поз.`;
        } else {
          movement = 'same';
          movementLabel = 'Позиция не изменилась';
        }
      } else if (!from.found && to.found) {
        movement = 'entered';
        movementLabel = `На конечную дату найдена позиция ${to.value}; ранее сайт не найден в ${searchRange}`;
      } else if (from.found && !to.found) {
        movement = 'left';
        movementLabel = `На конечную дату сайт не найден в ${searchRange}; ранее позиция ${from.value}`;
      } else {
        movement = 'outside_both';
        movementLabel = `Сайт не найден в ${searchRange} ни на одну из двух дат`;
      }
    } else if (regionPeriod?.compare_ready !== true) {
      movementLabel =
        regionPeriod?.date_from === regionPeriod?.date_to && regionPeriod?.date_from
          ? 'Одна дата — изменение не рассчитывается'
          : 'Нет измерения на одной или обеих выбранных датах';
    } else {
      movementLabel = 'Нет измерения для запроса на одной из дат';
    }


    rows.push({

      keyword_id:
        Number(keyword.id),

      keyword:
        String(keyword.name || ''),

      target_url:
        String(keyword.target || ''),
      
      region_index:
        regionIndex,

      region_label:
        makeRegionLabel(region),

      searcher_key:
        region.searcher_key === null ||
        region.searcher_key === undefined ||
        String(region.searcher_key).trim() === ''
          ? null
          : Number(region.searcher_key),

      searcher_name:
        String(
          region.searcher_name || ''
        ),

      region_key:
        Number(region.region_key),

      region_name:
        String(
          region.region_name || ''
        ),

      country_code:
        String(
          region.country_code || ''
        ),

      lang:
        String(region.lang || ''),

      device:
        Number(region.device),

      date_from:
        dateFrom,

      date_to:
        dateTo,

      position_from:
        from.value,

      position_to:
        to.value,

      position_from_measured:
        from.measured,

      position_to_measured:
        to.measured,

      position_from_found:
        from.found,

      position_to_found:
        to.found,

      change,
      movement,
      movement_label: movementLabel,
      region_depth: Number.isInteger(Number(region.depth)) && Number(region.depth) > 0
        ? Number(region.depth)
        : null,

      relevant_url_from:
        from.relevant_url,

      relevant_url_to:
        to.relevant_url
    });
  }
}


function countTop(
  regionRows,
  positionField,
  measuredField,
  foundField,
  maxPosition
) {

  return regionRows.filter(
    row =>

      row[measuredField] === true &&

      row[foundField] === true &&

      Number(
        row[positionField]
      ) >= 1 &&

      Number(
        row[positionField]
      ) <= maxPosition
  ).length;
}


function makeTopStats(
  regionRows,
  side
) {

  const positionField =
    side === 'from'
      ? 'position_from'
      : 'position_to';

  const measuredField =
    side === 'from'
      ? 'position_from_measured'
      : 'position_to_measured';

  const foundField =
    side === 'from'
      ? 'position_from_found'
      : 'position_to_found';


  return {

    top_1_3:
      countTop(
        regionRows,
        positionField,
        measuredField,
        foundField,
        3
      ),

    top_1_10:
      countTop(
        regionRows,
        positionField,
        measuredField,
        foundField,
        10
      ),

    top_1_30:
      countTop(
        regionRows,
        positionField,
        measuredField,
        foundField,
        30
      ),

    top_100:
      countTop(
        regionRows,
        positionField,
        measuredField,
        foundField,
        100
      )
  };
}


const summary = [];


for (const region of regions) {

  // region.depth — код, а не число проверенных позиций.
  // Если фактическая глубина меньше 100, сводный TOP-100
  // может включать лишь найденное в проверенной части выдачи.
  const checkedRange = checkedRangeLabel(region);
  const checkedDepth = /^TOP-(\d+)$/.exec(checkedRange);
  if (checkedDepth && Number(checkedDepth[1]) < 100) {
    warnings.push(
      `${makeRegionLabel(region)}: проверка охватывает ${checkedRange}; ` +
      'значение «TOP-100» ниже отражает только найденные позиции ' +
      'в пределах фактической глубины и не является полной статистикой TOP-100.'
    );
  }

  const regionIndex =
    Number(region.region_index);


  const regionRows =
    rows.filter(
      row =>
        row.region_index ===
        regionIndex
    );


  const regionPeriod =
    regionPeriods.get(
      regionIndex
    );


  const from =
    regionPeriod?.date_from
      ? makeTopStats(
          regionRows,
          'from'
        )
      : null;


  const to =
    regionPeriod?.date_to
      ? makeTopStats(
          regionRows,
          'to'
        )
      : null;


  const keywordsTotal = regionRows.length;
  const measuredFrom = regionRows.filter(row => row.position_from_measured).length;
  const measuredTo = regionRows.filter(row => row.position_to_measured).length;
  const comparisonComplete =
    regionPeriod?.compare_ready === true &&
    keywordsTotal > 0 &&
    measuredFrom === keywordsTotal &&
    measuredTo === keywordsTotal;

  // Динамика TOP допустима только для одного и того же набора запросов.
  // Значения TOP на отдельных датах показываем и при неполном сравнении.
  const change = comparisonComplete && from && to
    ? {
        top_1_3: to.top_1_3 - from.top_1_3,
        top_1_10: to.top_1_10 - from.top_1_10,
        top_1_30: to.top_1_30 - from.top_1_30,
        top_100: to.top_100 - from.top_100
      }
    : null;

  if (
    regionPeriod?.compare_ready === true &&
    !comparisonComplete &&
    keywordsTotal > 0
  ) {
    warnings.push(
      `${makeRegionLabel(region)}: сравнение TOP не рассчитано — ` +
      `из ${keywordsTotal} запросов начальное измерение есть для ${measuredFrom}, ` +
      `конечное — для ${measuredTo}. ` +
      'Для честного сравнения требуются оба измерения у каждого запроса.'
    );
  }

  summary.push({

    region_index:
      regionIndex,

    region_label:
      makeRegionLabel(region),

    searcher_name:
      String(
        region.searcher_name || ''
      ),

    region_name:
      String(
        region.region_name || ''
      ),

    country_code:
      String(
        region.country_code || ''
      ),

    lang:
      String(
        region.lang || ''
      ),

    device:
      Number(region.device),

    date_from:
      regionPeriod?.date_from ||
      null,

    date_to:
      regionPeriod?.date_to ||
      null,

    selected_date_from: regionPeriod.selected_date_from,
    selected_date_to: regionPeriod.selected_date_to,

    compare_ready:
      Boolean(
        regionPeriod?.compare_ready
      ),

    comparison_complete: comparisonComplete,

    region_depth: Number.isInteger(Number(region.depth)) && Number(region.depth) > 0
      ? Number(region.depth)
      : null,

    available_dates:
      regionPeriod?.available_dates ||
      [],

    keywords_total:
      regionRows.length,

    measured_from:
      regionRows.filter(
        row =>
          row.position_from_measured
      ).length,

    measured_to:
      regionRows.filter(
        row =>
          row.position_to_measured
      ).length,

    found_from:
      regionRows.filter(
        row =>
          row.position_from_found
      ).length,

    found_to:
      regionRows.filter(
        row =>
          row.position_to_found
      ).length,

    from,
    to,
    change
  });
}


const headerDates =
  Array.isArray(
    result.headers?.dates
  )
    ? result.headers.dates
    : [];


const existsDates =
  Array.isArray(
    result.existsDates
  )
    ? result.existsDates
    : [];


return [
  {
    json: {

      report_type:
        'positions',

      project_key:
        ctx.project_key,

      account_key:
        ctx.account_key,

      project_id:
        projectId,

      project_name:
        ctx.project_name,

      project_url:
        ctx.project_url,

      language:
        null,

      language_mode:
        'all',

      available_languages:
        Array.isArray(ctx.available_languages)
          ? ctx.available_languages
          : [],

      languages_count:
        Array.isArray(ctx.available_languages)
          ? ctx.available_languages.length
          : 0,

      requested_period_from:
        requestedFrom,

      requested_period_to:
        requestedTo,

      api_header_dates:
        headerDates,

      api_exists_dates:
        existsDates,

      keywords_count:
        keywords.length,

      regions_count:
        regions.length,

      rows_count:
        rows.length,

      warnings,

      summary,

      rows
    }
  }
];
