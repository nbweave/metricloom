const base =
  $('All | Проверить итоговый документ')
    .first()
    .json;

const documentId =
  String(
    base.document_id || ''
  ).trim();

if (
  base.document_ready !== true ||
  !documentId
) {
  throw new Error(
    base.document_error_message ||
    'Итоговый Google Doc не прошёл проверку сохранения.'
  );
}

function clean(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function numeric(value) {
  if (
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return null;
  }

  const number =
    Number(value);

  return Number.isFinite(number)
    ? number
    : null;
}

function uniqueStrings(values) {
  return [
    ...new Set(
      (Array.isArray(values)
        ? values
        : []
      )
        .map(clean)
        .filter(Boolean)
    )
  ];
}

const moduleResults =
  Array.isArray(base.module_results)
    ? base.module_results
    : [];

// Defensive check also covers callers that reach finalization after a Doc exists.
// Keep partial-success and genuine empty outcomes unchanged per POLICY-04.
const selectedModules = moduleResults.filter(item => {
  const selectionKey = `${String(item?.report_type || '').trim().toLowerCase()}_source_provided`;
  return typeof base[selectionKey] === 'boolean'
    ? base[selectionKey]
    : item?.source_provided !== false;
});
const allSelectedSourcesFailed = selectedModules.length > 0 &&
  selectedModules.every(item => String(item?.status || '').trim().toLowerCase() === 'error');

const trafficProvider = clean(base.traffic_provider || base.report_context_v2?.traffic?.traffic_provider ||
  base.report_context?.traffic?.traffic_provider || 'gsc').toLowerCase();
const usesMetrica = trafficProvider === 'metrica';

const labels = {
  positions:
    'Позиции Topvisor',
  traffic:
    usesMetrica ? 'Трафик / Яндекс Метрика' : 'Трафик / Google Search Console',
  tasks:
    'Задачи'
};

const failedModules =
  moduleResults.filter(
    item =>
      item?.source_provided !== false &&
      String(item?.status || '')
        .trim()
        .toLowerCase() === 'error'
  );

const emptyModules =
  moduleResults.filter(
    item => {
      const status =
        String(item?.status || '')
          .trim()
          .toLowerCase();

      if (status !== 'empty') {
        return false;
      }

      if (
        item?.source_provided === false
      ) {
        return false;
      }

      return true;
    }
  );

const aiUnavailable =
  String(
    base.ai_status || ''
  ) === 'unavailable';

const reportContext =
  base.report_context_v2 ||
  base.report_context ||
  {};

const tasksAlignmentStatus =
  String(
    reportContext
      ?.source_alignment
      ?.tasks
      ?.status ||
    ''
  );

const additionalWarnings = [];

for (const module of emptyModules) {
  const type =
    clean(
      module?.report_type
    );

  additionalWarnings.push(
    `${labels[type] || type}: за выбранный период недостаточно данных для содержательной оценки. Отдельный отчёт при этом сохранён, если ссылка доступна.`
  );
}

if (
  aiUnavailable &&
  !(
    Array.isArray(
      base.warnings
    ) &&
    base.warnings.some(
      value =>
        clean(value)
          .startsWith(
            'AI-анализ временно недоступен'
          )
    )
  )
) {
  additionalWarnings.push(
    'AI-анализ временно недоступен. Итоговый документ сформирован по рассчитанным данным и результатам доступных модулей.'
  );
}

const warnings =
  uniqueStrings([
    ...(
      Array.isArray(
        base.warnings
      )
        ? base.warnings
        : []
    ),
    ...additionalWarnings
  ]);

const messageParts = [];

if (base.storage_reconciliation?.status === 'partial') {
  messageParts.push('Не для всех файлов подтверждена общая папка; отдельные ссылки сохранены.');
}

if (
  failedModules.length > 0
) {
  messageParts.push(
    'Часть источников недоступна, но итоговый документ сформирован по доступным данным.'
  );
}

if (
  emptyModules.length > 0
) {
  messageParts.push(
    'По одному или нескольким источникам за выбранный период недостаточно данных для полноценной оценки.'
  );
}

if (
  tasksAlignmentStatus ===
  'different_name'
) {
  messageParts.push(
    'Есть замечание по соответствию таблицы задач выбранному проекту.'
  );
}

if (aiUnavailable) {
  messageParts.push(
    'AI-интерпретация недоступна; расчётная часть отчёта сохранена.'
  );
}

const message =
  allSelectedSourcesFailed
    ? 'Не удалось получить данные ни одного из выбранных источников. Сохранённый документ не подтверждает успешное формирование отчёта.'
    : messageParts.length
    ? (
        'Итоговый клиентский SEO-отчёт сформирован с замечаниями. ' +
        messageParts.join(' ')
      )
    : 'Итоговый клиентский SEO-отчёт сформирован.';

const storageMonth =
  clean(
    base.storage_month_folder
  );

const storageProject =
  clean(
    base.storage_project_folder
  );

const storageProjectFolderId =
  clean(
    base.storage_project_folder_id
  );

const storagePath =
  [
    'SEO генератор отчетов',
    storageMonth,
    storageProject
  ]
    .filter(Boolean)
    .join(' / ');

const storageFolderUrl =
  storageProjectFolderId
    ? `https://drive.google.com/drive/folders/${storageProjectFolderId}`
    : null;

/**
 * =====================================================
 * CHART DATA
 * =====================================================
 *
 * n8n только подготавливает deterministic-значения.
 * Google Apps Script занимается исключительно rendering.
 */

const gscHistory =
  (
    Array.isArray(
      !usesMetrica && reportContext.gsc?.period_history
    )
      ? [
          ...reportContext.gsc.period_history
        ]
      : []
  )
    .sort(
      (a, b) =>
        Number(
          a?.relative_index || 0
        ) -
        Number(
          b?.relative_index || 0
        )
    )
    .slice(-5)
    .map(
      period => {
        const hasData =
          period?.has_data !== false;

        const clicks =
          numeric(
            period?.clicks
          );

        const impressions =
          numeric(
            period?.impressions
          );

        const ctr =
          numeric(
            period?.ctr
          );

        const position =
          hasData
            ? numeric(
                period?.position
              )
            : null;

        return {
          period_from:
            clean(
              period?.period_from
            ) || null,

          period_to:
            clean(
              period?.period_to
            ) || null,

          has_data:
            hasData,

          /**
           * Для кликов и показов 0 — валидное значение.
           * Если upstream вернул 0 при отсутствии активности,
           * график остаётся ровной линией, как согласовано.
           */
          clicks:
            clicks,

          impressions:
            impressions,

          ctr:
            ctr,

          /**
           * Средняя позиция не имеет корректного
           * значения "0 = нет данных".
           * Поэтому при has_data=false оставляем null.
           */
          position:
            position
        };
      }
    )
    .filter(
      item =>
        item.period_from ||
        item.period_to
    );

const metricaFields = ['visits', 'users', 'pageviews', 'bounce_rate', 'page_depth', 'avg_visit_duration_seconds'];
const metricaHistory = usesMetrica && reportContext.metrica?.source_provided === true
  ? (Array.isArray(reportContext.metrica.period_history) ? reportContext.metrica.period_history : [])
    .map(period => {
      const row = {
        period_from: clean(period?.period_from) || null,
        period_to: clean(period?.period_to) || null,
        has_data: period?.has_data !== false
      };
      for (const field of metricaFields) row[field] = row.has_data ? numeric(period?.[field]) : null;
      row.has_data = row.has_data && metricaFields.some(field => row[field] !== null);
      return row;
    })
    .filter(row => row.period_from && row.period_to)
    .sort((a, b) => a.period_from.localeCompare(b.period_from) || a.period_to.localeCompare(b.period_to))
    .slice(-5)
  : [];

const aggregate =
  reportContext.positions
    ?.aggregate ||
  {};

const positionsTopRows = [
  {
    label:
      'TOP 1–3',
    from:
      numeric(
        aggregate.from?.top_1_3
      ),
    to:
      numeric(
        aggregate.to?.top_1_3
      )
  },
  {
    label:
      'TOP 1–10',
    from:
      numeric(
        aggregate.from?.top_1_10
      ),
    to:
      numeric(
        aggregate.to?.top_1_10
      )
  },
  {
    label:
      'TOP 1–30',
    from:
      numeric(
        aggregate.from?.top_1_30
      ),
    to:
      numeric(
        aggregate.to?.top_1_30
      )
  },
  {
    label:
      'TOP 100',
    from:
      numeric(
        aggregate.from?.top_100
      ),
    to:
      numeric(
        aggregate.to?.top_100
      )
  }
];

/**
 * Строгий вариант A:
 *
 * сравнительный Topvisor-график строится
 * только при наличии измерений обеих сторон
 * и хотя бы одной реально сопоставленной конфигурации.
 *
 * Нулевые TOP-значения при этом НЕ являются
 * отсутствием данных и остаются валидными нулями.
 */
const positionsComparisonAvailable =
  String(
    reportContext.positions
      ?.status ||
    ''
  ) === 'success' &&
  Number(
    aggregate.measured_from_total ||
    0
  ) > 0 &&
  Number(
    aggregate.measured_to_total ||
    0
  ) > 0 &&
  Number(
    aggregate.compared_regions ||
    0
  ) > 0 &&
  positionsTopRows.some(
    item =>
      item.from !== null ||
      item.to !== null
  );

const chartData = {
  schema_version:
    '2.0',

  has_data:
    gscHistory.length > 0 ||
    metricaHistory.some(period => period.has_data) ||
    positionsComparisonAvailable,

  ...(usesMetrica ? {
    traffic_provider: 'metrica',
    metrica_counter_id: reportContext.metrica?.metrica_counter_id || base.metrica_counter_id || null,
    source_metadata: reportContext.metrica?.source_metadata || null,
    metrica_history: metricaHistory
  } : {}),

  gsc_history:
    gscHistory,

  positions_top: {
    available:
      positionsComparisonAvailable,

    comparison_mode:
      positionsComparisonAvailable
        ? 'from_to'
        : 'unavailable',

    measured_from_total:
      Number(
        aggregate.measured_from_total ||
        0
      ),

    measured_to_total:
      Number(
        aggregate.measured_to_total ||
        0
      ),

    compared_regions:
      Number(
        aggregate.compared_regions ||
        0
      ),

    rows:
      positionsComparisonAvailable
        ? positionsTopRows
        : []
  }
};

/**
 * Коммитим номер только после успешного создания
 * и подтверждённого сохранения итогового документа.
 */
const reportNumber =
  Number(
    base.report_number ||
    0
  );

if (
  !allSelectedSourcesFailed &&
  Number.isInteger(
    reportNumber
  ) &&
  reportNumber > 0
) {
  const state =
    $getWorkflowStaticData(
      'global'
    );

  const current =
    Number(
      state.seo_all_reports_counter ||
      0
    );

  if (
    !Number.isFinite(current) ||
    reportNumber > current
  ) {
    state.seo_all_reports_counter =
      reportNumber;
  }
}

return [{
  json: {
    report_type:
      'tasks',

    ...(usesMetrica ? {
      traffic_provider: 'metrica',
      metrica_counter_id: reportContext.metrica?.metrica_counter_id || base.metrica_counter_id || null
    } : {}),

    status:
      allSelectedSourcesFailed ? 'error' : 'success',

    stage:
      allSelectedSourcesFailed ? 'tasks_selected_sources_failed' : 'tasks_final_report_created',

    message,

    error_code:
      allSelectedSourcesFailed ? 'ALL_SELECTED_SOURCES_FAILED' : null,

    project_key:
      base.project_key ||
      null,

    project_name:
      base.project_name ||
      null,

    period_from:
      base.period_from ||
      null,

    period_to:
      base.period_to ||
      null,

    selected_month:
      base.selected_month ||
      null,

    report_number:
      base.report_number ||
      null,

    report_url:
      allSelectedSourcesFailed
        ? null
        : (base.document_url || `https://docs.google.com/document/d/${documentId}/edit`),

    document_id:
      documentId,

    storage_path:
      storagePath ||
      null,

    storage_folder_url:
      storageFolderUrl,

    storage_project_folder_id:
      storageProjectFolderId ||
      null,

    ai_status:
      base.ai_status ||
      null,

    chart_data:
      chartData,

    module_results:
      moduleResults.map(
        item => ({
          report_type:
            item.report_type,

          ...(item.report_type === 'traffic' && usesMetrica ? {
            traffic_provider: 'metrica',
            metrica_counter_id: item.metrica_counter_id || reportContext.metrica?.metrica_counter_id || null,
            project_key: item.project_key || null
          } : {}),

          // Метаданные нужны для корректной дочерней строки истории.
          project_name:
            item.project_name ||
            null,

          execution_id:
            item.execution_id ||
            null,

          status:
            item.status,

          message:
            item.message,

          result_url:
            item.result_url,

          error_code:
            item.error_code,

          period_from:
            item.period_from,

          period_to:
            item.period_to,

          selected_month:
            item.selected_month,

          warnings:
            item.warnings ||
            [],

          source_provided:
            item.source_provided !==
            false
        })
      ),

    warnings
  }
}];
