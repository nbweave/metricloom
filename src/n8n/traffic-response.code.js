const data =
  $('GSC | Нормализовать traffic')
    .first()
    .json;

const sheet =
  $('Traffic | Подготовить форматирование Google Sheet')
    .first()
    .json;

const storage =
  $('Traffic | Drive | папка проекта готова')
    .first()
    .json;


const normalizedInput =
  $('Нормализовать вход')
    .first()
    .json;

const runModuleAi =
  normalizedInput.run_module_ai === true;

let moduleAiStatus =
  runModuleAi
    ? 'unavailable'
    : 'skipped';

let moduleAiSheetStatus =
  runModuleAi
    ? 'unknown'
    : 'skipped';

const moduleAiWarnings = [];

if (runModuleAi) {
  try {
    const aiNormalized =
      $('Traffic | AI | Нормализовать и подготовить лист')
        .first()
        .json;

    moduleAiStatus =
      String(
        aiNormalized.module_ai_status ||
        'unavailable'
      );

    if (aiNormalized.module_ai_warning) {
      moduleAiWarnings.push(
        String(aiNormalized.module_ai_warning)
      );
    }
  } catch (error) {
    moduleAiStatus =
      'unavailable';

    moduleAiWarnings.push(
      'ИИ-анализ не был получен. Основной отчёт сформирован без автоматической текстовой интерпретации.'
    );
  }

  try {
    const aiWrite =
      $('Traffic | AI | Записать лист')
        .first()
        .json || {};

    if (aiWrite.error) {
      moduleAiSheetStatus =
        'error';

      moduleAiWarnings.push(
        'Не удалось записать лист «ИИ анализ» в Google Sheets. Основные листы отчёта сохранены.'
      );
    } else {
      moduleAiSheetStatus =
        'created';
    }
  } catch (error) {
    moduleAiSheetStatus =
      'error';

    moduleAiWarnings.push(
      'Не удалось подтвердить создание листа «ИИ анализ». Основные листы отчёта сохранены.'
    );
  }
}

const spreadsheetId =
  String(
    sheet.spreadsheet_id || ''
  ).trim();

if (!spreadsheetId) {
  throw new Error(
    'Traffic: не найден spreadsheet_id финального отчёта.'
  );
}

const baseWarnings =
  Array.isArray(data.warnings)
    ? data.warnings.filter(Boolean)
    : [];

const warnings = [
  ...baseWarnings,
  ...moduleAiWarnings
].filter(Boolean);

const hasWarnings =
  warnings.length > 0;

const hasCurrentData =
  data.summary?.current?.has_data === true;

const status =
  hasCurrentData
    ? 'success'
    : 'empty';

const message =
  status === 'success'
    ? (
        hasWarnings
          ? 'Отчёт по трафику сформирован за выбранный период. Есть дополнительные замечания.'
          : 'Отчёт по трафику сформирован за выбранный период.'
      )
    : 'Отчёт создан, но за выбранный период GSC не вернул основные данные.';

function clean(value) {
  return String(value ?? '').trim();
}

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

function delta(currentValue, previousValue) {
  return currentValue === null || previousValue === null
    ? null
    : currentValue - previousValue;
}

function compactWeekdays(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map(row => ({
      weekday:
        clean(row?.weekday),

      day_count:
        numberOrNull(row?.day_count),

      clicks_total:
        numberOrNull(row?.clicks_total),

      clicks_avg:
        numberOrNull(row?.clicks_avg)
    }))
    .filter(row => row.weekday);
}

function normalizeDimensionRows(
  rows,
  keyField
) {
  return (Array.isArray(rows) ? rows : [])
    .map(row => {
      const key = clean(row?.[keyField]);

      if (!key) {
        return null;
      }

      return {
        [keyField]: key,
        clicks:
          numberOrNull(row?.clicks),
        impressions:
          numberOrNull(row?.impressions),
        ctr:
          numberOrNull(row?.ctr),
        position:
          numberOrNull(row?.position)
      };
    })
    .filter(Boolean);
}

function buildDimensionChanges(
  currentRows,
  previousRows,
  keyField
) {
  const current =
    normalizeDimensionRows(
      currentRows,
      keyField
    );

  const previous =
    normalizeDimensionRows(
      previousRows,
      keyField
    );

  const previousMap =
    new Map(
      previous.map(row => [
        row[keyField],
        row
      ])
    );

  const currentMap =
    new Map(
      current.map(row => [
        row[keyField],
        row
      ])
    );

  const matched = [];
  const newItems = [];

  for (const cur of current) {
    const key = cur[keyField];
    const prev = previousMap.get(key);

    if (!prev) {
      newItems.push({
        [keyField]: key,
        current_clicks: cur.clicks,
        current_impressions: cur.impressions,
        current_ctr: cur.ctr,
        current_position: cur.position
      });

      continue;
    }

    matched.push({
      [keyField]: key,

      current_clicks:
        cur.clicks,
      previous_clicks:
        prev.clicks,
      clicks_change:
        delta(cur.clicks, prev.clicks),

      current_impressions:
        cur.impressions,
      previous_impressions:
        prev.impressions,
      impressions_change:
        delta(cur.impressions, prev.impressions),

      current_ctr:
        cur.ctr,
      previous_ctr:
        prev.ctr,
      ctr_change_pp:
        cur.ctr !== null && prev.ctr !== null
          ? delta(cur.ctr, prev.ctr) * 100
          : null,

      current_position:
        cur.position,
      previous_position:
        prev.position,

      // Положительное значение = улучшение позиции.
      position_change:
        prev.position > 0 &&
        cur.position > 0
          ? prev.position - cur.position
          : null
    });
  }

  const lostItems =
    previous
      .filter(
        row =>
          !currentMap.has(
            row[keyField]
          )
      )
      .map(row => ({
        [keyField]: row[keyField],
        previous_clicks: row.clicks,
        previous_impressions: row.impressions,
        previous_ctr: row.ctr,
        previous_position: row.position
      }));

  const clickGrowth =
    matched
      .filter(row =>
        Number(row.clicks_change || 0) > 0
      )
      .sort((a, b) =>
        Number(b.clicks_change || 0) -
        Number(a.clicks_change || 0)
      )
      .slice(0, 5);

  const clickDecline =
    matched
      .filter(row =>
        Number(row.clicks_change || 0) < 0
      )
      .sort((a, b) =>
        Number(a.clicks_change || 0) -
        Number(b.clicks_change || 0)
      )
      .slice(0, 5);

  const positionImprovements =
    matched
      .filter(row =>
        Number(row.position_change || 0) > 0
      )
      .sort((a, b) =>
        Number(b.position_change || 0) -
        Number(a.position_change || 0)
      )
      .slice(0, 5);

  const positionDeclines =
    matched
      .filter(row =>
        Number(row.position_change || 0) < 0
      )
      .sort((a, b) =>
        Number(a.position_change || 0) -
        Number(b.position_change || 0)
      )
      .slice(0, 5);

  newItems.sort((a, b) =>
    Number(b.current_impressions || 0) -
    Number(a.current_impressions || 0)
  );

  lostItems.sort((a, b) =>
    Number(b.previous_impressions || 0) -
    Number(a.previous_impressions || 0)
  );

  return {
    clicks_growth:
      clickGrowth,

    clicks_decline:
      clickDecline,

    position_improvements:
      positionImprovements,

    position_declines:
      positionDeclines,

    new:
      newItems.slice(0, 5),

    lost:
      lostItems.slice(0, 5)
  };
}

const queryChanges =
  buildDimensionChanges(
    data.queries_current,
    data.queries_previous,
    'query'
  );

const pageChanges =
  buildDimensionChanges(
    data.pages_current,
    data.pages_previous,
    'page'
  );

/**
 * Structured data для «Все отчёты».
 * Здесь только уже рассчитанные deterministic-метрики.
 */
const analysisContext = {
  status,
  ...(data.gsc_warning_code === 'GSC_ANALYTICS_PARTIAL'
    ? { gsc_warning_code: 'GSC_ANALYTICS_PARTIAL' }
    : {}),
  project_key: data.project_key || null,
  project_name: data.project_name || '',
  project_url: data.project_url || '',
  site_property: data.site_property || null,
  property_type: data.property_type || null,
  current_period_from: data.current_period_from || null,
  current_period_to: data.current_period_to || null,
  previous_period_from: data.previous_period_from || null,
  previous_period_to: data.previous_period_to || null,
  summary: data.summary || null,
  traffic_comparison: data.traffic_comparison || null,
  period_history: Array.isArray(data.period_history)
    ? data.period_history
    : [],

  /**
   * Текущие TOP-выборки оставляем для деталей.
   */
  queries: Array.isArray(data.queries)
    ? data.queries.slice(0, 25)
    : [],

  pages: Array.isArray(data.pages)
    ? data.pages.slice(0, 25)
    : [],

  devices: Array.isArray(data.devices)
    ? data.devices.slice(0, 15)
    : [],

  countries: Array.isArray(data.countries)
    ? data.countries.slice(0, 15)
    : [],

  /**
   * Дополнительный deterministic-срез для AI.
   * Не требует новых GSC API-запросов.
   */
  weekday_current:
    compactWeekdays(
      data.weekday_current
    ),

  weekday_previous:
    compactWeekdays(
      data.weekday_previous
    ),

  query_changes:
    queryChanges,

  page_changes:
    pageChanges,

  warnings
};

return [
  {
    json: {
      report_type:
        'traffic',

      stage:
        'traffic_report_created',

      status,
      message,

      has_warnings:
        hasWarnings,

      project_key:
        data.project_key || null,

      project_name:
        data.project_name || '',

      project_url:
        data.project_url || '',

      site_property:
        data.site_property || null,

      property_type:
        data.property_type || null,

      period_from:
        data.current_period_from || null,

      period_to:
        data.current_period_to || null,

      current_period_from:
        data.current_period_from || null,

      current_period_to:
        data.current_period_to || null,

      current_period_days:
        data.current_period_days || null,

      previous_period_from:
        data.previous_period_from || null,

      previous_period_to:
        data.previous_period_to || null,

      previous_period_days:
        data.previous_period_days || null,

      traffic_comparison:
        data.traffic_comparison || null,

      period_history:
        Array.isArray(data.period_history)
          ? data.period_history
          : [],

      module_ai_enabled:
        runModuleAi,

      module_ai_status:
        moduleAiStatus,

      module_ai_sheet_status:
        moduleAiSheetStatus,

      warnings,

      analysis_context:
        analysisContext,

      storage_root_folder_id:
        storage.root_folder_id || null,

      storage_month_folder:
        storage.month_folder_name || '',

      storage_month_folder_id:
        storage.month_folder_id || null,

      storage_project_folder:
        storage.project_folder_name || '',

      storage_project_folder_id:
        storage.project_folder_id || null,

      spreadsheet_id:
        spreadsheetId,

      report_url:
        sheet.spreadsheet_url ||
        `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,

      gsc_mode:
        data.gsc_mode || 'production'
    }
  }
];
