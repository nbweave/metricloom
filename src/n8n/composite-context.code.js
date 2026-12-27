const base =
  $('All | Подготовить запуск')
    .first()
    .json;

function getNodeJson(name) {
  try {
    return (
      $(name)
        .first()
        .json ||
      {}
    );
  } catch (error) {
    return {
      status:
        'error',
      message:
        `Внутренний модуль ${name} не вернул результат.`,
      error_code:
        'INTERNAL_MODULE_NO_RESULT'
    };
  }
}

function clean(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeModule(
  type,
  raw
) {
  const source =
    raw &&
    typeof raw ===
      'object'
      ? raw
      : {};

  const rawStatus =
    clean(
      source.status
    ).toLowerCase();

  const status =
    [
      'success',
      'empty',
      'error'
    ].includes(rawStatus)
      ? rawStatus
      : 'error';

  const warnings =
    Array.isArray(
      source.warnings
    )
      ? source.warnings
          .filter(Boolean)
      : [];

  const sourceProvided =
    source.source_provided !==
      false &&
    source.analysis_context
      ?.source_provided !==
      false;

  return {
    report_type:
      type,

    status,

    message:
      String(
        source.message ||
        (
          status === 'error'
            ? 'Данные модуля недоступны.'
            : 'Модуль завершён.'
        )
      ),

    result_url:
      source.result_url ||
      source.resultUrl ||
      null,

    ...(source.spreadsheet_id ? { spreadsheet_id: source.spreadsheet_id } : {}),
    ...(source.document_id ? { document_id: source.document_id } : {}),

    execution_id:
      source.execution_id ||
      source.executionId ||
      null,

    error_code:
      source.error_code ||
      source.errorCode ||
      null,

    project_key:
      source.project_key ||
      base.project_key ||
      null,

    project_name:
      source.project_name ||
      null,

    period_from:
      source.period_from ||
      source.requested_period_from ||
      (type === 'traffic' && base.traffic_period_mode === 'explicit'
        ? base.traffic_period_from
        : base.period_from) ||
      null,

    period_to:
      source.period_to ||
      source.requested_period_to ||
      (type === 'traffic' && base.traffic_period_mode === 'explicit'
        ? base.traffic_period_to
        : base.period_to) ||
      null,

    selected_month:
      source.selected_month ||
      source.requested_month ||
      base.selected_month ||
      null,

    analysis_context:
      source.analysis_context ||
      null,

    storage_project_folder_id:
      source.storage_project_folder_id ||
      null,

    storage_month_folder_id:
      source.storage_month_folder_id ||
      null,

    storage_project_folder:
      source.storage_project_folder ||
      null,

    storage_month_folder:
      source.storage_month_folder ||
      null,

    source_provided:
      sourceProvided,

    warnings
  };
}

function normalizeProjectIdentity(
  value
) {
  return clean(value)
    .toLowerCase()
    .normalize('NFKC')
    .replace(/ё/g, 'е')
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '')
    .replace(
      /[^a-z0-9а-я]+/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function namesLookRelated(
  leftValue,
  rightValue
) {
  const left =
    normalizeProjectIdentity(
      leftValue
    );

  const right =
    normalizeProjectIdentity(
      rightValue
    );

  if (
    !left ||
    !right
  ) {
    return null;
  }

  if (
    left ===
    right
  ) {
    return true;
  }

  if (
    left.length >= 5 &&
    right.length >= 5 &&
    (
      left.includes(right) ||
      right.includes(left)
    )
  ) {
    return true;
  }

  return false;
}

function normalizeProjectDomain(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const hostname = value.trim().toLowerCase().replace(/\.$/, '');
  const labels = hostname.split('.');
  if (
    hostname.length > 253 ||
    labels.length < 2 ||
    !/^[a-z]/.test(labels.at(-1)) ||
    !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    return null;
  }

  return labels.length > 2 && labels[0] === 'www' ? hostname.slice(4) : hostname;
}

function sourceProjectDomain(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const identity = value.trim();
  const domainProperty = /^sc-domain:([^\s]+)$/i.exec(identity);
  if (domainProperty) {
    return normalizeProjectDomain(domainProperty[1]);
  }

  const website = /^https?:\/\/([^/?#:@\\\s]+)(?::(\d{1,5}))?(?:[/?#][^\\\s]*)?$/i.exec(identity);
  if (website) {
    return Number(website[2] ?? 0) <= 65535 ? normalizeProjectDomain(website[1]) : null;
  }

  return normalizeProjectDomain(identity);
}

function trackerDomainRelation(trackerName, selectedSourceIdentities) {
  const trackerDomain = normalizeProjectDomain(trackerName);
  if (!trackerDomain) {
    return null;
  }

  const sourceDomains = selectedSourceIdentities.map(identities =>
    identities.map(sourceProjectDomain).filter(Boolean)
  );
  if (sourceDomains.some(domains => domains.some(domain => domain !== trackerDomain))) {
    return false;
  }

  // Require a recognized host from every selected source before accepting a match.
  return sourceDomains.length > 0 && sourceDomains.every(domains => domains.length > 0) ? true : null;
}

function uniqueStrings(
  values
) {
  return [
    ...new Set(
      (
        Array.isArray(values)
          ? values
          : []
      )
        .map(clean)
        .filter(Boolean)
    )
  ];
}

function sourceAvailability(
  module
) {
  const selected =
    module.source_provided ===
    true;

  const status =
    clean(
      module.status
    ).toLowerCase();

  return {
    selected,

    status,

    completed:
      selected &&
      status !== 'error',

    has_data:
      selected &&
      status === 'success',

    empty:
      selected &&
      status === 'empty',

    failed:
      selected &&
      status === 'error',

    result_url:
      module.result_url ||
      null,

    error_code:
      module.error_code ||
      null,

    message:
      module.message ||
      '',

    warnings:
      Array.isArray(
        module.warnings
      )
        ? module.warnings
        : []
  };
}

const positionsSourceProvided =
  base.positions_source_provided ===
  true;

const trafficSourceProvided =
  base.traffic_source_provided ===
  true;

const tasksSourceProvided =
  base.tasks_source_provided ===
  true;

// Resolve an aligned calendar month after the independent source requests have run.
const tasksMonth = clean(base.selected_month);
const positionsMatchTasksMonth = !positionsSourceProvided ||
  (clean(base.period_from).slice(0, 7) === tasksMonth &&
    clean(base.period_to).slice(0, 7) === tasksMonth);
const trafficMatchesTasksMonth = !trafficSourceProvided ||
  (base.traffic_period_mode !== 'explicit' && clean(base.traffic_month) === tasksMonth);
const usesCalendarReportMonth =
  tasksSourceProvided &&
  (positionsSourceProvided || trafficSourceProvided) &&
  positionsMatchTasksMonth &&
  trafficMatchesTasksMonth &&
  /^\d{4}-(0[1-9]|1[0-2])$/.test(tasksMonth);

let calendarReportPeriod = {};
if (usesCalendarReportMonth) {
  const firstDay = `${tasksMonth}-01`;
  const lastDay = new Date(`${firstDay}T00:00:00Z`);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  calendarReportPeriod = {
    period_from: firstDay,
    period_to: lastDay.toISOString().slice(0, 10)
  };
}

/**
 * Итоговый отчёт разрешён,
 * если выбран хотя бы один источник.
 */
const finalReportEligible =
  positionsSourceProvided ||
  trafficSourceProvided ||
  tasksSourceProvided;

if (!finalReportEligible) {
  throw new Error(
    'FINAL_REPORT_SOURCE_COMBINATION_INVALID: для итогового отчёта должен быть выбран хотя бы один источник.'
  );
}

const positions =
  normalizeModule(
    'positions',
    positionsSourceProvided
      ? getNodeJson(
          'All | Запустить Positions'
        )
      : getNodeJson(
          'Final Tasks | Positions не указаны'
        )
  );

const traffic =
  normalizeModule(
    'traffic',
    trafficSourceProvided
      ? getNodeJson(
          'All | Запустить Traffic'
        )
      : getNodeJson(
          'Final Tasks | Traffic не указан'
        )
  );

const trafficProvider = clean(base.traffic_provider || traffic.analysis_context?.traffic_provider || 'gsc').toLowerCase();
if (!['gsc', 'metrica'].includes(trafficProvider)) {
  throw new Error('TRAFFIC_PROVIDER_INVALID: неизвестный источник трафика.');
}
const usesMetrica = trafficProvider === 'metrica';
const metricaCounterId = usesMetrica
  ? clean(base.metrica_counter_id || traffic.analysis_context?.metrica_counter_id) || null
  : null;
const trafficContext = traffic.analysis_context || {};
const gscContext = usesMetrica ? {} : trafficContext;
const metricaFields = ['visits', 'users', 'pageviews', 'bounce_rate', 'page_depth', 'avg_visit_duration_seconds'];

function normalizeMetricaPeriod(period) {
  if (!period || typeof period !== 'object') return null;
  const result = {};
  for (const field of metricaFields) {
    const raw = period[field];
    const value = (typeof raw === 'number' || (typeof raw === 'string' && raw.trim())) ? Number(raw) : NaN;
    result[field] = period.has_data !== false && Number.isFinite(value) && value >= 0 &&
      (field !== 'bounce_rate' || value <= 1) ? value : null;
  }
  result.has_data = period.has_data !== false && metricaFields.some(field => result[field] !== null);
  for (const field of ['period_from', 'period_to', 'label', 'role', 'relative_index']) {
    if (period[field] !== undefined) result[field] = period[field];
  }
  return result;
}

const metricaSummary = usesMetrica && trafficContext.summary ? {
  current: normalizeMetricaPeriod(trafficContext.summary.current),
  previous: normalizeMetricaPeriod(trafficContext.summary.previous),
  change: Object.fromEntries([...metricaFields.flatMap(field => [field, field + '_percent']), 'bounce_rate_pp']
    .map(field => {
      const raw = trafficContext.summary.change?.[field];
      const value = (typeof raw === 'number' || (typeof raw === 'string' && raw.trim())) ? Number(raw) : NaN;
      return [field, Number.isFinite(value) ? value : null];
    }))
} : null;
const metricaHistory = usesMetrica && Array.isArray(trafficContext.period_history)
  ? trafficContext.period_history.map(normalizeMetricaPeriod).filter(Boolean)
    .sort((a, b) => String(a.period_from || '').localeCompare(String(b.period_from || '')) ||
      String(a.period_to || '').localeCompare(String(b.period_to || '')))
  : [];
if (usesMetrica) {
  traffic.traffic_provider = 'metrica';
  traffic.metrica_counter_id = metricaCounterId;
}

const tasks =
  normalizeModule(
    'tasks',
    tasksSourceProvided
      ? getNodeJson(
          'All | Запустить Tasks'
        )
      : getNodeJson(
          'All | Tasks не указаны'
        )
  );

/**
 * Каноническое имя проекта.
 * Если есть Positions/Traffic,
 * они имеют приоритет перед
 * названием из трекера задач.
 */
const projectName =
  clean(
    positions.project_name
  ) ||
  clean(
    traffic.project_name
  ) ||
  clean(
    tasks.project_name
  ) ||
  clean(
    base.selected_project_name
  ) ||
  clean(
    base.profile_name
  ) ||
  clean(
    base.project_name
  ) ||
  (usesMetrica ? (metricaCounterId ? `Яндекс Метрика ${metricaCounterId}` : '') : clean(base.gsc_property)) ||
  clean(
    base.project_key
  ) ||
  'SEO проект';

const projectUrl =
  positions.analysis_context
    ?.project_url ||
  traffic.analysis_context
    ?.project_url ||
  null;

const tasksProjectName =
  clean(
    tasks.project_name
  );

let tasksAlignmentStatus =
  'unknown';

let tasksAlignmentMessage =
  null;

if (
  tasks.source_provided ===
  false
) {
  tasksAlignmentStatus =
    'not_provided';

} else if (
  tasks.status ===
  'error'
) {
  tasksAlignmentStatus =
    'unavailable';

} else if (
  !tasksProjectName
) {
  tasksAlignmentStatus =
    'unknown';

} else if (
  positionsSourceProvided ||
  trafficSourceProvided
) {
  const selectedSourceIdentities = [];
  if (positionsSourceProvided) {
    selectedSourceIdentities.push([
      positions.source_provided && positions.analysis_context?.project_url
    ]);
  }
  if (trafficSourceProvided) {
    selectedSourceIdentities.push([
      traffic.source_provided && traffic.analysis_context?.project_url,
      !usesMetrica && traffic.source_provided && traffic.analysis_context?.site_property,
      !usesMetrica && base.gsc_property
    ]);
  }

  const tasksRelation = trackerDomainRelation(tasksProjectName, selectedSourceIdentities) ??
    namesLookRelated(projectName, tasksProjectName);

  if (
    tasksRelation === true
  ) {
    tasksAlignmentStatus =
      'match';

  } else if (
    tasksRelation === false
  ) {
    tasksAlignmentStatus =
      'different_name';

    tasksAlignmentMessage =
      `Название проекта в таблице задач «${tasksProjectName}» ` +
      `отличается от проекта итогового отчёта «${projectName}». ` +
      'Таблица задач всё равно использована. ' +
      'Проверьте корректность выбранного источника Задач.';
  }

} else {
  /**
   * Tracker-only:
   * сравнивать имя трекера
   * больше не с чем.
   */
  tasksAlignmentStatus =
    'tracker_only';
}

const storageProjectFolderId =
  [
    positions,
    traffic,
    tasks
  ]
    .map(
      item =>
        item
          .storage_project_folder_id
    )
    .find(Boolean) ||
  null;

const storageMonthFolderId =
  [
    positions,
    traffic,
    tasks
  ]
    .map(
      item =>
        item
          .storage_month_folder_id
    )
    .find(Boolean) ||
  null;

const storageProjectFolder =
  [
    positions,
    traffic,
    tasks
  ]
    .map(
      item =>
        item
          .storage_project_folder
    )
    .find(Boolean) ||
  projectName;

const storageMonthFolder =
  [
    positions,
    traffic,
    tasks
  ]
    .map(
      item =>
        item
          .storage_month_folder
    )
    .find(Boolean) ||
  String(
    base.period_to || ''
  ).slice(0, 7) ||
  String(
    base.selected_month || ''
  );

const softWarnings = [];

for (
  const module of
    [
      positions,
      traffic,
      tasks
    ]
) {
  if (
    module.source_provided ===
      false ||
    module.status !==
      'error'
  ) {
    continue;
  }

  const labels = {
    positions:
      'позициям Topvisor',

    traffic:
      usesMetrica ? 'трафику / Яндекс Метрика' : 'трафику / Google Search Console',

    tasks:
      'задачам'
  };

  softWarnings.push(
    `В итоговом отчёте не хватает данных по ${labels[module.report_type] || module.report_type}. ` +
    'Остальные доступные данные сохранены и использованы.'
  );
}

if (
  tasksAlignmentMessage
) {
  softWarnings.push(
    tasksAlignmentMessage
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
    ...softWarnings,
    ...(usesMetrica && traffic.source_provided ? traffic.warnings : [])
  ]);

const sourceAlignment = {
  tasks: {
    status:
      tasksAlignmentStatus,

    canonical_project_name:
      projectName ||
      null,

    tasks_project_name:
      tasksProjectName ||
      null,

    manual_source:
      tasks.source_provided,

    source_provided:
      tasks.source_provided,

    blocking:
      false,

    message:
      tasksAlignmentMessage
  }
};

const availabilitySources = {
  positions:
    sourceAvailability(
      positions
    ),

  traffic:
    sourceAvailability(
      traffic
    ),

  tasks:
    sourceAvailability(
      tasks
    )
};

const selectedAvailability =
  Object
    .values(
      availabilitySources
    )
    .filter(
      item =>
        item.selected
    );

const selectedCount =
  selectedAvailability.length;

const completedCount =
  selectedAvailability
    .filter(
      item =>
        item.completed
    )
    .length;

const dataCount =
  selectedAvailability
    .filter(
      item =>
        item.has_data
    )
    .length;

const failedCount =
  selectedAvailability
    .filter(
      item =>
        item.failed
    )
    .length;

const emptyCount =
  selectedAvailability
    .filter(
      item =>
        item.empty
    )
    .length;

const selectedSources =
  Object.entries(
    availabilitySources
  )
    .filter(
      ([, value]) =>
        value.selected
    )
    .map(
      ([key]) =>
        key
    );

const finalReportPolicy = {
  code:
    'ANY_SELECTED_SOURCE',

  eligible_by_selection:
    true,

  selected_sources:
    selectedSources,

  selected_count:
    selectedSources.length,

  rule:
    `Итоговый отчёт разрешён при выборе любого хотя бы одного источника: Topvisor, ${usesMetrica ? 'Яндекс Метрика' : 'Google Search Console'} или трекера задач.`
};

const reportContextV2 = {
  schema_version:
    '2.0',

  context_type:
    'seo_final_report',

  generated_at:
    new Date()
      .toISOString(),

  report_type:
    'tasks',

  profile: {
    profile_id:
      base.profile_id ||
      null,

    profile_name:
      base.profile_name ||
      null,

    has_profile:
      Boolean(
        base.profile_id
      )
  },

  project: {
    project_key:
      base.project_key ||
      null,

    profile_id:
      base.profile_id ||
      null,

    profile_name:
      base.profile_name ||
      null,

    ...(usesMetrica ? { traffic_provider: 'metrica', metrica_counter_id: metricaCounterId } : {}),

    gsc_property:
      !usesMetrica && base.gsc_property ||
      null,

    name:
      projectName,

    url:
      projectUrl
  },

  period: {
    period_from:
      calendarReportPeriod.period_from ||
      base.period_from ||
      null,

    period_to:
      calendarReportPeriod.period_to ||
      base.period_to ||
      null,

    tasks_month:
      base.selected_month ||
      null,

    calendar_required:
      positionsSourceProvided ||
      trafficSourceProvided,

    gsc_history_periods: gscContext.period_history || [],
    ...(usesMetrica ? { metrica_history_periods: metricaHistory } : {}),

    source_periods: {
      positions: {
        period_from:
          positions.period_from ||
          null,

        period_to:
          positions.period_to ||
          null
      },

      traffic: {
        period_from:
          traffic.period_from ||
          null,

        period_to:
          traffic.period_to ||
          null
      },

      tasks: {
        selected_month:
          tasks.selected_month ||
          null
      }
    }
  },

  availability: {
    selected_count:
      selectedCount,

    completed_count:
      completedCount,

    data_available_count:
      dataCount,

    failed_count:
      failedCount,

    empty_count:
      emptyCount,

    degraded:
      failedCount > 0,

    has_partial_data:
      failedCount > 0 ||
      emptyCount > 0,

    final_report_policy:
      finalReportPolicy,

    sources:
      availabilitySources
  },

  source_alignment:
    sourceAlignment,

  gsc: {
    status:
      usesMetrica ? 'empty' : traffic.status,

    source_provided:
      traffic.source_provided && !usesMetrica,

    site_property:
      gscContext?.site_property ||
      null,

    property_type:
      gscContext?.property_type ||
      null,

    summary:
      gscContext?.summary ||
      null,

    period_history:
      gscContext?.period_history ||
      [],

    queries:
      gscContext?.queries ||
      [],

    pages:
      gscContext?.pages ||
      [],

    devices:
      gscContext?.devices ||
      [],

    countries:
      gscContext?.countries ||
      [],

    weekday_current:
      gscContext?.weekday_current ||
      [],

    weekday_previous:
      gscContext?.weekday_previous ||
      [],

    query_changes:
      gscContext?.query_changes ||
      {
        clicks_growth: [],
        clicks_decline: [],
        position_improvements: [],
        position_declines: [],
        new_in_current_selection: [],
        absent_from_current_selection: []
      },

    page_changes:
      gscContext?.page_changes ||
      {
        clicks_growth: [],
        clicks_decline: [],
        position_improvements: [],
        position_declines: [],
        new_in_current_selection: [],
        absent_from_current_selection: []
      }
  },

  ...(usesMetrica ? {
    metrica: {
      status: traffic.status,
      source_provided: traffic.source_provided,
      traffic_provider: 'metrica',
      metrica_counter_id: metricaCounterId,
      summary: metricaSummary,
      period_history: metricaHistory,
      daily: Array.isArray(trafficContext.daily) ? trafficContext.daily : [],
      search_engines_current: Array.isArray(trafficContext.search_engines_current) ? trafficContext.search_engines_current : [],
      search_engines_previous: Array.isArray(trafficContext.search_engines_previous) ? trafficContext.search_engines_previous : [],
      source_metadata: trafficContext.source_metadata || null,
      warnings: traffic.warnings
    }
  } : {}),

  traffic: {
    ...(usesMetrica ? {
      traffic_provider: trafficProvider,
      metrica_counter_id: metricaCounterId,
      current_period_from: trafficContext.current_period_from || traffic.period_from || null,
      current_period_to: trafficContext.current_period_to || traffic.period_to || null,
      previous_period_from: trafficContext.previous_period_from || null,
      previous_period_to: trafficContext.previous_period_to || null,
      current_period_days: trafficContext.current_period_days ?? null,
      previous_period_days: trafficContext.previous_period_days ?? null,
      source_metadata: trafficContext.source_metadata || null,
    } : {}),

    status:
      traffic.status,

    source_provided:
      traffic.source_provided,

    comparison:
      traffic.analysis_context
        ?.traffic_comparison ||
      null,

    warnings:
      traffic.warnings
  },

  positions: {
    status:
      positions.status,

    source_provided:
      positions.source_provided,

    result_url:
      positions.result_url ||
      null,

    error_code:
      positions.error_code ||
      null,

    ...(
      positions.analysis_context ||
      {}
    ),

    warnings:
      positions.warnings
  },

  tasks: {
    status:
      tasks.status,

    source_provided:
      tasks.source_provided,

    result_url:
      tasks.result_url ||
      null,

    error_code:
      tasks.error_code ||
      null,

    ...(
      tasks.analysis_context ||
      {}
    ),

    warnings:
      tasks.warnings
  },

  artifacts: {
    positions_report_url:
      positions.result_url ||
      null,

    traffic_report_url:
      traffic.result_url ||
      null,

    tasks_source_report_url:
      tasks.result_url ||
      null
  },

  warnings
};

if (usesMetrica) {
  Object.assign(reportContextV2.period.source_periods.traffic, {
    period_from: trafficContext.current_period_from || traffic.period_from || null,
    period_to: trafficContext.current_period_to || traffic.period_to || null,
    comparison_from: trafficContext.previous_period_from || null,
    comparison_to: trafficContext.previous_period_to || null
  });
}

if (
  reportContextV2
    .schema_version !==
    '2.0' ||
  reportContextV2
    .context_type !==
    'seo_final_report' ||
  !reportContextV2.project ||
  !reportContextV2.period ||
  !reportContextV2
    .availability ||
  !reportContextV2
    .positions ||
  !reportContextV2
    .traffic ||
  !reportContextV2
    .tasks
) {
  throw new Error(
    'REPORT_CONTEXT_V2_INVALID: не удалось собрать обязательные разделы report_context_v2.'
  );
}

const modules = [
  positions,
  traffic,
  tasks
];

// Request selection is authoritative; a child cannot hide a requested error
// by returning source_provided:false. Empty and partial outcomes keep their policy.
const selectedModules = [
  [positionsSourceProvided, positions],
  [trafficSourceProvided, traffic],
  [tasksSourceProvided, tasks]
].filter(([selected]) => selected).map(([, module]) => module);
const allSelectedSourcesFailed = selectedModules.length > 0 &&
  selectedModules.every(module => module.status === 'error');

return [{
  json: {
    ...base,
    ...calendarReportPeriod,
    ...(usesMetrica ? { traffic_provider: 'metrica', metrica_counter_id: metricaCounterId } : {}),

    stage:
      allSelectedSourcesFailed
        ? 'tasks_selected_sources_failed'
        : 'final_tasks_context_v2_ready',

    ...(allSelectedSourcesFailed ? {
      status: 'error',
      error_code: 'ALL_SELECTED_SOURCES_FAILED',
      message: 'Не удалось получить данные ни одного из выбранных источников. Итоговый отчёт не сформирован.',
      report_url: null,
      chart_data: null
    } : {}),

    project_name:
      projectName,

    project_url:
      projectUrl,

    storage_project_folder_id:
      storageProjectFolderId,

    storage_month_folder_id:
      storageMonthFolderId,

    storage_project_folder:
      storageProjectFolder,

    storage_month_folder:
      storageMonthFolder,

    module_results:
      modules,

    source_alignment:
      sourceAlignment,

    report_context_v2:
      reportContextV2,

    report_context:
      reportContextV2,

    warnings,

    has_partial_data:
      reportContextV2
        .availability
        .has_partial_data,

    has_source_alignment_warning:
      tasksAlignmentStatus ===
      'different_name'
  }
}];
