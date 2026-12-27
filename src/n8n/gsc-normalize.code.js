const responses = $input.all();

const requests =
  $('GSC | Подготовить запросы traffic').all();

if (responses.length !== requests.length) {
  throw new Error(
    `GSC: получено ${responses.length} ответов на ${requests.length} запросов.`
  );
}

const firstContext =
  requests[0]?.json || {};

const currentOnlyPositions = firstContext.report_type === 'positions' &&
  firstContext.previous_period_from === '' && firstContext.previous_period_to === '';

const byKey = new Map();
const coreApiErrors = [];
let analyticsApiFailed = false;

function extractErrorMessage(error) {
  if (!error) {
    return 'Google Search Console API вернул ошибку.';
  }

  if (typeof error === 'string') {
    return error;
  }

  return String(
    error.message ||
    error.description ||
    error.statusMessage ||
    'Google Search Console API вернул ошибку.'
  );
}

for (let i = 0; i < requests.length; i++) {
  const ctx =
    requests[i]?.json || {};

  const response =
    responses[i]?.json || {};

  const requestKey =
    String(ctx.request_key || '');

  const importance =
    String(ctx.request_importance || 'core');

  byKey.set(
    requestKey,
    {
      context: ctx,
      response,
      response_available:
        responses[i]?.json !== null &&
        typeof responses[i]?.json === 'object' &&
        !Array.isArray(responses[i]?.json),
      rows: Array.isArray(response.rows)
        ? response.rows
        : []
    }
  );

  if (response.error) {
    if (importance === 'analytics') {
      analyticsApiFailed = true;
    } else {
      coreApiErrors.push({
        request_key: requestKey,
        message:
          extractErrorMessage(response.error)
      });
    }
  }
}

if (coreApiErrors.length > 0) {
  const first =
    coreApiErrors[0];

  return [{
    json: {
      report_type:
        firstContext.report_type || 'traffic',

      project_key:
        firstContext.project_key || '',

      project_name:
        firstContext.project_name || '',

      project_url:
        firstContext.project_url || '',

      site_property:
        firstContext.site_property || '',

      property_type:
        firstContext.property_type || '',

      permission_level:
        firstContext.permission_level || '',

      gsc_available: false,
      gsc_status: 'api_error',
      gsc_error_code: 'GSC_API_ERROR',

      gsc_message:
        `GSC API (${first.request_key}): ${first.message}`,

      current_period_from:
        firstContext.current_period_from || '',

      current_period_to:
        firstContext.current_period_to || '',

      current_period_days:
        Number(firstContext.current_period_days || 0),

      previous_period_from:
        firstContext.previous_period_from || '',

      previous_period_to:
        firstContext.previous_period_to || '',

      previous_period_days:
        Number(firstContext.previous_period_days || 0),

      history_periods:
        Array.isArray(firstContext.history_periods)
          ? firstContext.history_periods
          : [],

      summary: null,
      period_history: [],
      daily_current: [],
      daily_previous: [],
      weekday_current: [],
      weekday_previous: [],
      traffic_comparison: null,
      queries: [],
      pages: [],
      pages_current: [],
      pages_previous: [],
      queries_current: [],
      queries_previous: [],
      devices: [],
      countries: [],

      warnings: [
        ...(Array.isArray(firstContext.warnings)
          ? firstContext.warnings
          : []),
        `GSC API: ${first.message}`
      ]
    }
  }];
}

const required = [
  'summary_current',
  'summary_previous',
  'queries_current',
  'queries_previous',
  'pages_current',
  'pages_previous',
  'devices_current',
  'countries_current'
];

for (const key of required.filter(key => !currentOnlyPositions || !key.endsWith('_previous'))) {
  if (!byKey.has(key)) {
    throw new Error(
      `GSC: отсутствует ответ ${key}.`
    );
  }
}

const base =
  byKey.get('summary_current').context;

function metricRow(key) {
  const item = byKey.get(key);

  if (!item || item.response?.error) {
    return {
      clicks: null,
      impressions: null,
      ctr: null,
      position: null,
      has_data: false
    };
  }

  const rows = item.rows;

  if (rows.length === 0) {
    return {
      clicks: null,
      impressions: null,
      ctr: null,
      position: null,
      has_data: false
    };
  }

  const row = rows[0] || {};

  const metrics = rowMetrics(row);

  return {
    ...metrics,
    has_data:
      Object.values(metrics).some(value => value !== null)
  };
}

const current =
  metricRow('summary_current');

const previous =
  metricRow('summary_previous');

function delta(currentValue, previousValue) {
  if (
    currentValue === null ||
    previousValue === null
  ) {
    return null;
  }

  return currentValue - previousValue;
}

function percentChange(currentValue, previousValue) {
  if (
    currentValue === null ||
    previousValue === null ||
    previousValue === 0
  ) {
    return null;
  }

  return (
    (currentValue - previousValue) /
    previousValue
  ) * 100;
}

const summary = {
  current,
  previous,

  change: {
    clicks:
      delta(
        current.clicks,
        previous.clicks
      ),

    clicks_percent:
      percentChange(
        current.clicks,
        previous.clicks
      ),

    impressions:
      delta(
        current.impressions,
        previous.impressions
      ),

    impressions_percent:
      percentChange(
        current.impressions,
        previous.impressions
      ),

    ctr_pp:
      current.ctr !== null &&
      previous.ctr !== null
        ? (current.ctr - previous.ctr) * 100
        : null,

    // Положительное число = улучшение позиции.
    position:
      current.position !== null &&
      previous.position !== null
        ? previous.position - current.position
        : null
  }
};

function numberOrNull(value) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || value.trim() === '')
  ) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

function rowMetrics(row) {
  return {
    clicks: numberOrNull(row?.clicks),
    impressions: numberOrNull(row?.impressions),
    ctr: numberOrNull(row?.ctr),
    position: numberOrNull(row?.position)
  };
}

function normalizedQueryList(requestKey) {
  return (byKey.get(requestKey)?.rows || [])
    .map((row) => {
      const query =
        String(row?.keys?.[0] || '').trim();

      return {
        query,
        ...rowMetrics(row)
      };
    })
    .filter((row) => row.query);
}

const queriesCurrent =
  normalizedQueryList('queries_current');

const queriesPrevious =
  normalizedQueryList('queries_previous');

const previousQueries = new Map();

for (
  const row of
  (byKey.get('queries_previous')?.rows || [])
) {
  const key =
    String(row?.keys?.[0] || '').trim();

  if (!key) {
    continue;
  }

  previousQueries.set(
    key,
    rowMetrics(row)
  );
}

const queries =
  byKey
    .get('queries_current')
    .rows
    .map((row) => {
      const query =
        String(
          row?.keys?.[0] || ''
        ).trim();

      const cur =
        rowMetrics(row);

      const prev =
        previousQueries.get(query) || null;

      return {
        query,

        previous_available:
          Boolean(prev),

        current_clicks:
          cur.clicks,

        previous_clicks:
          prev ? prev.clicks : null,

        clicks_change:
          prev
            ? delta(cur.clicks, prev.clicks)
            : null,

        current_impressions:
          cur.impressions,

        previous_impressions:
          prev ? prev.impressions : null,

        impressions_change:
          prev
            ? delta(cur.impressions, prev.impressions)
            : null,

        current_ctr:
          cur.ctr,

        previous_ctr:
          prev ? prev.ctr : null,

        ctr_change_pp:
          prev && cur.ctr !== null && prev.ctr !== null
            ? delta(cur.ctr, prev.ctr) * 100
            : null,

        current_position:
          cur.position,

        previous_position:
          prev ? prev.position : null,

        position_change:
          prev &&
          prev.position > 0 &&
          cur.position > 0
            ? prev.position -
              cur.position
            : null
      };
    })
    .filter((row) => row.query);

function simpleDimensionRows(
  requestKey,
  fieldName
) {
  return (byKey.get(requestKey)?.rows || [])
    .map((row) => {
      const key =
        String(
          row?.keys?.[0] || ''
        ).trim();

      return {
        [fieldName]: key,
        ...rowMetrics(row)
      };
    })
    .filter((row) => row[fieldName]);
}

const pagesCurrent =
  simpleDimensionRows(
    'pages_current',
    'page'
  );

const pagesPrevious =
  simpleDimensionRows(
    'pages_previous',
    'page'
  );

const previousPages =
  new Map(
    pagesPrevious.map(
      row => [row.page, row]
    )
  );

const pages =
  pagesCurrent.map((cur) => {
    const prev =
      previousPages.get(cur.page) || null;

    return {
      page: cur.page,

      previous_available:
        Boolean(prev),

      current_clicks:
        cur.clicks,

      previous_clicks:
        prev ? prev.clicks : null,

      clicks_change:
        prev
          ? delta(cur.clicks, prev.clicks)
          : null,

      clicks_change_percent:
        prev
          ? percentChange(
              cur.clicks,
              prev.clicks
            )
          : null,

      current_impressions:
        cur.impressions,

      previous_impressions:
        prev ? prev.impressions : null,

      impressions_change:
        prev
          ? delta(cur.impressions, prev.impressions)
          : null,

      impressions_change_percent:
        prev
          ? percentChange(
              cur.impressions,
              prev.impressions
            )
          : null,

      current_ctr:
        cur.ctr,

      previous_ctr:
        prev ? prev.ctr : null,

      ctr_change_pp:
        prev && cur.ctr !== null && prev.ctr !== null
          ? delta(cur.ctr, prev.ctr) * 100
          : null,

      current_position:
        cur.position,

      previous_position:
        prev ? prev.position : null,

      // Положительное значение = улучшение позиции.
      position_change:
        prev &&
        prev.position > 0 &&
        cur.position > 0
          ? prev.position -
            cur.position
          : null
    };
  });

const devices =
  simpleDimensionRows(
    'devices_current',
    'device'
  );

const countries =
  simpleDimensionRows(
    'countries_current',
    'country'
  );

function parseIso(value) {
  const [year, month, day] =
    String(value).split('-').map(Number);

  return new Date(
    Date.UTC(year, month - 1, day)
  );
}

function iso(date) {
  return date.toISOString().slice(0, 10);
}

function enumerateDates(from, to) {
  if (!from || !to) {
    return [];
  }

  const result = [];
  let cursor = parseIso(from);
  const end = parseIso(to);

  while (cursor <= end) {
    result.push(iso(cursor));

    cursor = new Date(
      cursor.getTime() + 86400000
    );
  }

  return result;
}

function makeDaily(
  requestKey,
  periodFrom,
  periodTo
) {
  const item = byKey.get(requestKey);

  if (!item?.response_available || item.response?.error) {
    return [];
  }

  const rowsByDate = new Map();

  for (const row of item.rows) {
    const date =
      String(row?.keys?.[0] || '').trim();

    if (!date) {
      continue;
    }

    rowsByDate.set(
      date,
      {
        date,
        ...rowMetrics(row),
        has_data: true
      }
    );
  }

  return enumerateDates(
    periodFrom,
    periodTo
  ).map((date) => {
    const existing =
      rowsByDate.get(date);

    if (existing) {
      return existing;
    }

    return {
      date,
      clicks: 0,
      impressions: 0,
      ctr: null,
      position: null,
      has_data: false
    };
  });
}

function weekdayIndex(dateString) {
  const day =
    parseIso(dateString).getUTCDay();

  // JS: воскресенье=0.
  // Нам нужен понедельник=0.
  return (day + 6) % 7;
}

const weekdayLabels = [
  'пн',
  'вт',
  'ср',
  'чт',
  'пт',
  'сб',
  'вс'
];

function makeWeekdayBreakdown(dailyRows) {
  // Empty transport or an invalid returned click cell is unavailable.
  // Calendar-filled zeros in a successful daily response remain usable.
  if (
    reportType === 'traffic' &&
    (dailyRows.length === 0 ||
     dailyRows.some(row => row.clicks === null))
  ) {
    return [];
  }

  const groups =
    weekdayLabels.map(
      (label, index) => ({
        weekday_index: index,
        weekday: label,
        occurrences: [],
        day_count: 0,
        clicks_total: 0,
        clicks_avg: 0
      })
    );

  for (const row of dailyRows) {
    const index =
      weekdayIndex(row.date);

    groups[index].occurrences.push({
      date: row.date,
      clicks: row.clicks
    });

    groups[index].day_count += 1;
    groups[index].clicks_total +=
      row.clicks;
  }

  for (const group of groups) {
    group.clicks_avg =
      group.day_count > 0
        ? group.clicks_total /
          group.day_count
        : 0;
  }

  return groups;
}

const reportType =
  String(base.report_type || 'traffic')
    .trim()
    .toLowerCase();

const currentPeriodFrom =
  String(base.current_period_from || '');

const currentPeriodTo =
  String(base.current_period_to || '');

const previousPeriodFrom =
  String(base.previous_period_from || '');

const previousPeriodTo =
  String(base.previous_period_to || '');

const dailyCurrent =
  reportType === 'traffic'
    ? makeDaily(
        'daily_current',
        currentPeriodFrom,
        currentPeriodTo
      )
    : [];

const dailyPrevious =
  reportType === 'traffic'
    ? makeDaily(
        'daily_previous',
        previousPeriodFrom,
        previousPeriodTo
      )
    : [];

const weekdayCurrent =
  makeWeekdayBreakdown(dailyCurrent);

const weekdayPrevious =
  makeWeekdayBreakdown(dailyPrevious);

const currentDays =
  Number(
    base.current_period_days ||
    dailyCurrent.length ||
    0
  );

const previousDays =
  Number(
    base.previous_period_days ||
    dailyPrevious.length ||
    0
  );

const adjustedByDaysPreviousClicks =
  previous.clicks !== null &&
  previousDays > 0 &&
  currentDays > 0
    ? (previous.clicks / previousDays) * currentDays
    : null;

const previousWeekdaysByIndex = new Map(
  weekdayPrevious.map((group) => [
    Number(group.weekday_index),
    group
  ])
);

const weekdayAdjustedAvailable =
  reportType === 'traffic' &&
  weekdayCurrent.length > 0 &&
  weekdayPrevious.length > 0 &&
  weekdayCurrent.every((currentGroup) => {
    if (Number(currentGroup.day_count || 0) === 0) {
      return true;
    }

    const previousGroup = previousWeekdaysByIndex.get(
      Number(currentGroup.weekday_index)
    );

    return Number(previousGroup?.day_count || 0) > 0;
  });

const adjustedByWeekdayPreviousClicks =
  weekdayAdjustedAvailable
    ? weekdayCurrent.reduce((sum, currentGroup) => {
        const previousGroup = previousWeekdaysByIndex.get(
          Number(currentGroup.weekday_index)
        );

        const previousAverage =
          Number(previousGroup?.clicks_avg || 0);

        const targetDayCount =
          Number(currentGroup.day_count || 0);

        return sum + previousAverage * targetDayCount;
      }, 0)
    : null;

function comparisonBlock(previousValue) {
  const currentValue = current.clicks;

  return {
    current_clicks: currentValue,
    previous_clicks_adjusted: previousValue,
    change:
      previousValue !== null &&
      currentValue !== null
        ? currentValue - previousValue
        : null,
    change_percent:
      previousValue !== null &&
      previousValue !== 0 &&
      currentValue !== null
        ? percentChange(currentValue, previousValue)
        : null
  };
}

const adjustedByDays =
  comparisonBlock(adjustedByDaysPreviousClicks);

const adjustedByWeekday =
  comparisonBlock(adjustedByWeekdayPreviousClicks);

const trafficComparison = {
  target_day_count: currentDays || null,

  fact: {
    current_clicks: current.clicks,
    previous_clicks: previous.clicks,
    change: delta(current.clicks, previous.clicks),
    change_percent: percentChange(
      current.clicks,
      previous.clicks
    )
  },

  /**
   * Вариант 2. Основная бизнес-метрика.
   * Сравниваем среднюю интенсивность трафика в день.
   */
  adjusted_by_days: adjustedByDays,

  /**
   * Вариант 3. Дополнительная уточняющая метрика.
   * Приводим предыдущий период к составу дней недели
   * текущего периода.
   */
  adjusted_by_weekday: {
    ...adjustedByWeekday,
    available: weekdayAdjustedAvailable
  },

  /**
   * Backward-compatible alias для уже подготовленных Stage 6 nodes.
   * После обновления Google Sheet его можно удалить.
   */
  normalized: {
    current_clicks: adjustedByDays.current_clicks,
    previous_clicks_normalized:
      adjustedByDays.previous_clicks_adjusted,
    change: adjustedByDays.change,
    change_percent: adjustedByDays.change_percent
  },

  primary_metric: 'adjusted_by_days',
  secondary_metric: 'adjusted_by_weekday'
};


const rawHistory =
  Array.isArray(base.history_periods)
    ? base.history_periods
    : [];

const periodHistory =
  rawHistory.map((period) => {
    const relativeIndex =
      Number(period.relative_index);

    const role =
      String(period.role || 'history')
        .trim()
        .toLowerCase();

    let metrics;

    if (relativeIndex === 0) {
      metrics = current;
    } else if (role === 'comparison') {
      metrics = previous;
    } else {
      metrics = metricRow(
        `summary_history_m${Math.abs(relativeIndex)}`
      );
    }

    return {
      relative_index:
        relativeIndex,

      role,

      month:
        String(period.month || ''),

      period_from:
        String(period.period_from || ''),

      period_to:
        String(period.period_to || ''),

      day_count:
        Number(period.day_count || 0),

      ...(typeof period.label === 'string' && period.label.trim() ? { label: period.label } : {}),

      ...metrics
    };
  });

const warnings = [
  ...(Array.isArray(base.warnings)
    ? base.warnings.filter(Boolean)
    : [])
];

if (!current.has_data) {
  warnings.push(
    'За выбранный период GSC не вернул итоговые данные.'
  );
}

if (!currentOnlyPositions && !previous.has_data) {
  warnings.push(
    'За выбранный период сравнения GSC не вернул итоговые данные.'
  );
}

if (queries.length === 0) {
  warnings.push(
    'За выбранный период GSC не вернул запросы.'
  );
}

const queriesWithoutPrevious =
  queries.filter(
    (row) =>
      row.previous_available === false
  ).length;

if (!currentOnlyPositions && queriesWithoutPrevious > 0) {
  warnings.push(
    `${queriesWithoutPrevious} запросов текущего TOP не найдены ` +
    'в расширенной выборке предыдущего периода; прошлые значения оставлены пустыми, а не заменены нулями.'
  );
}

const pagesWithoutPrevious =
  pages.filter(
    row =>
      row.previous_available === false
  ).length;

if (!currentOnlyPositions && pagesWithoutPrevious > 0) {
  warnings.push(
    `${pagesWithoutPrevious} страниц текущей выборки не найдены ` +
    'в расширенной выборке предыдущего периода; прошлые значения оставлены пустыми, а не заменены нулями.'
  );
}

if (analyticsApiFailed) {
  warnings.push(
    'Трафик: не удалось загрузить часть дополнительных данных Google Search Console.'
  );
}

if (
  reportType === 'traffic' &&
  dailyCurrent.length === 0
) {
  warnings.push(
    'Детализация трафика по дням текущего периода недоступна.'
  );
}

if (
  reportType === 'traffic' &&
  dailyPrevious.length === 0
) {
  warnings.push(
    'Детализация трафика по дням предыдущего периода недоступна.'
  );
}

if (
  reportType === 'traffic' &&
  (dailyCurrent.some(row => row.clicks === null) ||
   dailyPrevious.some(row => row.clicks === null))
) {
  warnings.push(
    'Сравнение по дням недели недоступно: GSC вернул некорректные значения кликов.'
  );
}

if (
  reportType === 'traffic' &&
  !weekdayAdjustedAvailable
) {
  warnings.push(
    'Сравнение с учётом дней недели недоступно: ' +
    'в предыдущем периоде отсутствуют данные для одного или нескольких ' +
    'дней недели текущего периода.'
  );
}

return [{
  json: {
    report_type:
      base.report_type || 'traffic',

    project_key:
      base.project_key || '',

    project_name:
      base.project_name || '',

    project_url:
      base.project_url || '',

    site_property:
      base.site_property || '',

    property_type:
      base.property_type || '',

    permission_level:
      base.permission_level || '',

    property_resolution:
      base.property_resolution || '',

    gsc_mode:
      base.gsc_mode || 'production',

    traffic_month:
      base.traffic_month || null,

    traffic_comparison_month:
      base.traffic_comparison_month || null,
    traffic_months_count:
      Number(base.traffic_months_count || 1),

    gsc_available: true,

    gsc_status:
      current.has_data
        ? 'ready'
        : 'empty',

    gsc_error_code: null,

    ...(analyticsApiFailed ? { gsc_warning_code: 'GSC_ANALYTICS_PARTIAL' } : {}),

    gsc_message:
      current.has_data
        ? ''
        : 'За выбранный период GSC не вернул итоговые данные.',

    current_period_from:
      currentPeriodFrom,

    current_period_to:
      currentPeriodTo,

    current_period_days:
      currentDays,

    previous_period_from:
      previousPeriodFrom,

    previous_period_to:
      previousPeriodTo,

    previous_period_days:
      previousDays,

    period_history:
      periodHistory,

    summary,
    traffic_comparison:
      trafficComparison,

    daily_current:
      dailyCurrent,

    daily_previous:
      dailyPrevious,

    weekday_current:
      weekdayCurrent,

    weekday_previous:
      weekdayPrevious,

    queries,
    queries_current:
      queriesCurrent,
    
    queries_previous:
      queriesPrevious,

    pages,
    pages_current:
      pagesCurrent,
    pages_previous:
      pagesPrevious,

    devices,
    countries,
    warnings
  }
}];
