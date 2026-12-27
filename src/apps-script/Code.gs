const SETTINGS = {
  REPORT_WEBHOOK_PROPERTY: 'N8N_SEO_WEBHOOK_URL',
  REPORT_STATUS_WEBHOOK_PROPERTY: 'N8N_SEO_REPORT_STATUS_URL',
  PROJECTS_WEBHOOK_PROPERTY: 'N8N_SEO_PROJECTS_URL',
  POSITION_DATES_WEBHOOK_PROPERTY:
    'N8N_SEO_POSITION_DATES_URL',
  GSC_DATES_WEBHOOK_PROPERTY:
    'N8N_SEO_GSC_DATES_URL',
  PROFILES_WEBHOOK_PROPERTY:
    'N8N_SEO_PROJECT_PROFILES_URL',
  GSC_PROPERTIES_WEBHOOK_PROPERTY:
    'N8N_SEO_GSC_PROPERTIES_URL',
  PANEL_TITLE: 'SEO отчёты',
  SIDEBAR_TITLE: 'SEO Панель управления',
  MENU_OPEN_PANEL_LABEL: 'Открыть панель',
  MENU_TEST_CONNECTION_LABEL: 'Проверить связь с n8n',
  HISTORY_SHEET_NAME: 'История отчётов',
  PROJECT_KEY_PATTERN: /^[a-z][a-z0-9_-]*:[1-9]\d*$/,
  REPORT_MODE_LABELS: {
    positions: 'Отчёт по позициям',
    traffic: 'Отчёт по трафику',
    tasks: 'Итоговый отчёт',
    weekly: 'Еженедельный отчёт'
  }
};

function isValidProjectKey_(value) {
  const key = String(value || '').trim();
  const pattern = SETTINGS.PROJECT_KEY_PATTERN instanceof RegExp
    ? SETTINGS.PROJECT_KEY_PATTERN
    : /^[a-z][a-z0-9_-]*:[1-9]\d*$/;
  return pattern.test(key);
}


/**
 * Добавляет меню при открытии Google Sheet.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu(SETTINGS.PANEL_TITLE)
    .addItem(SETTINGS.MENU_OPEN_PANEL_LABEL, 'showSidebar')
    .addSeparator()
    .addItem(
      SETTINGS.MENU_TEST_CONNECTION_LABEL,
      'testN8nConnection'
    )
    .addToUi();
}


/**
 * Открывает Sidebar.
 */
function showSidebar() {
  const ui = SpreadsheetApp.getUi();
  try {
    const html = HtmlService
      .createHtmlOutputFromFile('Sidebar')
      .setTitle(SETTINGS.SIDEBAR_TITLE);
    ui.showSidebar(html);
  } catch (error) {
    const details = error && error.message ? error.message : String(error);
    console.error(error && error.stack ? error.stack : details);
    ui.alert(
      'Не удалось открыть панель',
      details + '\n\nВ этом проекте должен быть HTML-файл Sidebar.html. ' +
        'Полный текст ошибки также доступен в разделе «Выполнения» Apps Script.',
      ui.ButtonSet.OK
    );
    throw error;
  }
}

/**
 * Данные для Sidebar.
 */
function getFrontendConfig() {
  return {
    spreadsheetName:
      SpreadsheetApp
        .getActiveSpreadsheet()
        .getName()
  };
}


/**
 * Получает каталог проектов Topvisor.
 */
function getTopvisorProjects() {
  const webhookUrl =
    getRequiredProperty_(
      SETTINGS.PROJECTS_WEBHOOK_PROPERTY
    );

  const response =
    UrlFetchApp.fetch(
      webhookUrl,
      {
        method: 'post',

        contentType:
          'application/json',

        payload:
          JSON.stringify({
            action:
              'get_projects'
          }),

        muteHttpExceptions:
          true
      }
    );

  const result =
    parseN8nResponse_(
      response
    );


  if (
    result.ok === false
  ) {
    throw makeError_(
      result.message ||
        'Бекенд не смог получить каталог проектов.',

      result.error_code ||
        result.errorCode ||
        'PROJECT_CATALOG_ERROR'
    );
  }


  if (
    !Array.isArray(
      result.projects
    )
  ) {
    throw makeError_(
      'Бекенд вернул каталог проектов в неизвестном формате.',
      'PROJECT_CATALOG_INVALID_FORMAT'
    );
  }


  return {
    count:
      result.projects.length,

    projects:
      result.projects
  };
}

function normalizePositionConfigurationIds_(ids) {
  if (ids === undefined) return undefined;

  const valid = id => typeof id === 'string' &&
    /^region:(0|[1-9]\d*)$/.test(id) &&
    Number.isSafeInteger(Number(id.slice('region:'.length)));

  if (!Array.isArray(ids) || !ids.length || ![...ids].every(valid) ||
      new Set(ids).size !== ids.length) {
    throw makeError_(
      'Выберите одну или несколько конфигураций Topvisor из списка.',
      'POSITION_CONFIGURATION_IDS_INVALID'
    );
  }

  return [...ids].sort();
}

function getTopvisorPositionDates(projectKey, periodFrom, periodTo, configurationIds) {
  const normalizedProjectKey = String(projectKey || '').trim();

  if (!isValidProjectKey_(normalizedProjectKey)) {
    throw makeError_('Некорректно выбран проект.', 'PROJECT_KEY_INVALID');
  }

  const from = String(periodFrom || '').trim();
  const to = String(periodTo || '').trim();

  if (Boolean(from) !== Boolean(to)) {
    throw makeError_('Для проверки периода нужны обе даты.', 'POSITIONS_PERIOD_PAIR_REQUIRED');
  }

  if (from && to) {
    validateIsoPeriod_(from, to);
  }

  const requestBody = { project_key: normalizedProjectKey };
  const selectedIds = normalizePositionConfigurationIds_(configurationIds);
  if (selectedIds) requestBody.position_configuration_ids = selectedIds;
  if (from && to) {
    requestBody.period_from = from;
    requestBody.period_to = to;
  }

  const webhookUrl = getRequiredProperty_(SETTINGS.POSITION_DATES_WEBHOOK_PROPERTY);
  const response = UrlFetchApp.fetch(webhookUrl, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(requestBody),
    muteHttpExceptions: true
  });
  const result = parseN8nResponse_(response);

  if (result.ok === false) {
    throw makeError_(
      result.message || 'Не удалось получить даты проверок Topvisor.',
      result.error_code || result.errorCode || 'POSITIONS_DATES_ERROR'
    );
  }

  const cleanDates = values => (Array.isArray(values) ? values : [])
    .map(value => String(value || '').trim())
    .filter(isRealIsoDate_);

  const configurations = (Array.isArray(result.configurations) ? result.configurations : [])
    .map(item => ({
      configuration_id: String(item.configuration_id || `region:${item.region_index}`).trim(),
      region_index: Number(item.region_index),
      lang: String(item.lang || '').trim().toLowerCase(),
      searcher_name: String(item.searcher_name || '').trim(),
      region_name: String(item.region_name || '').trim(),
      area_name: String(item.area_name || '').trim(),
      country_code: String(item.country_code || '').trim(),
      device: item.device == null || item.device === '' ? null : Number(item.device),
      available_dates: cleanDates(item.available_dates),
      requested_from_available: item.requested_from_available,
      requested_to_available: item.requested_to_available,
      requested_period_ready: item.requested_period_ready
    }))
    .filter(item => Number.isFinite(item.region_index));

  const missingConfigurations = (Array.isArray(result.missing_configurations) ? result.missing_configurations : [])
    .map(item => ({
      configuration_id: String(item.configuration_id || `region:${item.region_index}`).trim(),
      region_index: Number(item.region_index),
      lang: String(item.lang || '').trim().toLowerCase(),
      searcher_name: String(item.searcher_name || '').trim(),
      region_name: String(item.region_name || '').trim(),
      area_name: String(item.area_name || '').trim(),
      country_code: String(item.country_code || '').trim(),
      device: item.device == null || item.device === '' ? null : Number(item.device),
      missing_from: item.missing_from === true,
      missing_to: item.missing_to === true,
      available_dates: cleanDates(item.available_dates)
    }))
    .filter(item => Number.isFinite(item.region_index));

  const dates = cleanDates(result.dates);
  const commonDates = cleanDates(result.common_dates);

  if (selectedIds) {
    const returnedIds = configurations.map(item => item.configuration_id).sort();
    if (result.project_key !== normalizedProjectKey ||
        configurations.some(item => item.configuration_id !== `region:${item.region_index}`) ||
        JSON.stringify(returnedIds) !== JSON.stringify(selectedIds) ||
        missingConfigurations.some(item => !selectedIds.includes(item.configuration_id))) {
      throw makeError_(
        'Календарь Topvisor получен для другого набора конфигураций. Обновите выбор проекта.',
        'POSITION_CONFIGURATION_SCOPE_MISMATCH'
      );
    }
  }

  return {
    projectKey: result.project_key || normalizedProjectKey,
    projectName: result.project_name || '',
    dates,
    commonDates,
    configurations,
    missingConfigurations,
    requiresUserAction: result.requires_user_action === true,
    commonPeriodReady: result.common_period_ready === true,
    periodCheckEnabled: result.period_check_enabled === true,
    count: Number(result.count ?? dates.length),
    firstDate: result.first_date || null,
    lastDate: result.last_date || null
  };
}

function getGscAvailableDates(gscProperty) {
  const siteProperty = normalizeGscPropertyForPanel_(gscProperty);

  if (!siteProperty) {
    throw makeError_('Выберите ресурс GSC.', 'GSC_PROPERTY_REQUIRED');
  }

  const webhookUrl = getRequiredProperty_(SETTINGS.GSC_DATES_WEBHOOK_PROPERTY);
  const response = UrlFetchApp.fetch(webhookUrl, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ gsc_property: siteProperty }),
    muteHttpExceptions: true
  });
  const result = parseN8nResponse_(response);

  if (result.ok === false) {
    throw makeError_(
      result.message || 'Не удалось получить доступные даты Google Search Console.',
      result.error_code || result.errorCode || 'GSC_DATES_ERROR'
    );
  }

  const dates = (Array.isArray(result.dates) ? result.dates : [])
    .map(value => String(value || '').trim())
    .filter(isRealIsoDate_);

  return {
    siteProperty: normalizeGscPropertySafe_(result.site_property) || siteProperty,
    propertyType: result.property_type || null,
    projectName: result.project_name || '',
    dates,
    count: Number(result.count ?? dates.length),
    firstDate: result.first_date || null,
    lastDate: result.last_date || null
  };
}

function getReportCalendarMarks(sourceIdentity, reportType, configurationIds) {
  const normalizedReportType = String(reportType || '').trim().toLowerCase();
  let canonicalIdentity = '';
  let historyKey = '';
  let selectedIds;

  if (normalizedReportType === 'positions') {
    const projectKey = String(sourceIdentity || '').trim();
    if (!isValidProjectKey_(projectKey)) {
      throw makeError_('Некорректно выбран проект.', 'PROJECT_KEY_INVALID');
    }
    canonicalIdentity = projectKey;
    historyKey = projectKey;
    selectedIds = normalizePositionConfigurationIds_(configurationIds);
  } else if (normalizedReportType === 'traffic') {
    const identity = String(sourceIdentity || '').trim();
    if (identity.startsWith('metrica:')) {
      const counterId = normalizeMetricaCounterId_(identity.slice('metrica:'.length), true);
      canonicalIdentity = `metrica:${counterId}`;
      historyKey = canonicalIdentity;
    } else {
      const property = normalizeGscPropertyForPanel_(identity);
      if (!property) {
        throw makeError_('Выберите ресурс GSC.', 'GSC_PROPERTY_REQUIRED');
      }
      canonicalIdentity = property;
      historyKey = `gsc:${property}`;
    }
  } else {
    throw makeError_(
      'Некорректный тип отчёта для календарных отметок.',
      'REPORT_MARKS_TYPE_INVALID'
    );
  }

  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = spreadsheet.getSheetByName(SETTINGS.HISTORY_SHEET_NAME);

  if (!sheet || sheet.getLastRow() < 2) {
    return {
      sourceIdentity: canonicalIdentity,
      reportType: normalizedReportType,
      periods: [],
      boundaryDates: [],
      count: 0
    };
  }

  const result = buildReportCalendarMarksFromRows_(
    sheet.getDataRange().getDisplayValues(),
    historyKey,
    normalizedReportType,
    selectedIds
  );

  return {
    ...result,
    sourceIdentity: canonicalIdentity
  };
}

function buildReportCalendarMarksFromRows_(
  values,
  projectKey,
  reportType,
  selectedIds
) {
  const normalizedReportType =
    String(reportType || '')
      .trim()
      .toLowerCase();

  const targetProjectKey =
    normalizedReportType === 'traffic'
      ? normalizeTrafficHistoryKeySafe_(projectKey)
      : String(projectKey || '').trim();

  const rows =
    Array.isArray(values)
      ? values
      : [];

  if (
    rows.length < 2
  ) {
    return {
      projectKey: targetProjectKey,
      reportType: normalizedReportType,
      periods: [],
      boundaryDates: [],
      count: 0
    };
  }

  const header =
    rows[0]
      .map(
        value =>
          String(
            value || ''
          )
            .trim()
            .toLowerCase()
      );

  function columnIndex(
    name
  ) {
    return header.indexOf(
      String(name || '')
        .trim()
        .toLowerCase()
    );
  }

  const reportTypeIndex =
    columnIndex(
      'report_type'
    );

  const projectKeyIndex =
    columnIndex(
      'project_key'
    );

  const periodIndex =
    columnIndex(
      'period'
    );

  const statusIndex =
    columnIndex(
      'status'
    );

  const finishedAtIndex =
    columnIndex(
      'finished_at'
    );

  const resultUrlIndex =
    columnIndex(
      'result_url'
    );

  const configurationIdsIndex = columnIndex('position_configuration_ids');
  const targetPositionScope = selectedIds ? JSON.stringify(selectedIds) : '';

  if (
    reportTypeIndex < 0 ||
    projectKeyIndex < 0 ||
    periodIndex < 0 ||
    statusIndex < 0
  ) {
    throw makeError_(
      'Лист истории отчётов имеет неизвестную структуру.',
      'REPORT_HISTORY_SCHEMA_INVALID'
    );
  }

  const periods = [];
  const boundaryDates =
    new Set();
  const seenPeriods =
    new Set();

  for (
    let rowIndex = 1;
    rowIndex < rows.length;
    rowIndex += 1
  ) {
    const row =
      rows[rowIndex] || [];

    const rowReportType =
      String(
        row[reportTypeIndex] || ''
      )
        .trim()
        .toLowerCase();

    const rawRowProjectKey =
      String(
        row[projectKeyIndex] || ''
      ).trim();

    const rowProjectKey =
      normalizedReportType === 'traffic'
        ? normalizeTrafficHistoryKeySafe_(rawRowProjectKey)
        : rawRowProjectKey;

    const rowStatus =
      String(
        row[statusIndex] || ''
      )
        .trim()
        .toLowerCase();

    const rowResultUrl =
      resultUrlIndex >= 0
        ? String(
            row[resultUrlIndex] || ''
          ).trim()
        : '';

    /**
     * Календарная история фиксирует факт завершённого съёма.
     *
     * success:
     * отчёт сформирован с данными.
     *
     * empty:
     * пользователь выбрал период, backend его обработал,
     * но за период не оказалось данных.
     * Такой съём всё равно должен остаться в истории.
     *
     * error / accepted / unknown:
     * фиолетовой отметки быть не должно.
     */
    const reportWasCreated =
      [
        'success',
        'empty'
      ].includes(
        rowStatus
      );

    if (
      rowReportType !== normalizedReportType ||
      rowProjectKey !== targetProjectKey ||
      (normalizedReportType === 'positions' &&
        String(row[configurationIdsIndex] || '').trim() !== targetPositionScope) ||
      !reportWasCreated
    ) {
      continue;
    }

    const parsedPeriod =
      parseReportHistoryPeriod_(
        row[periodIndex]
      );

    if (!parsedPeriod) {
      continue;
    }

    const dedupeKey =
      `${parsedPeriod.period_from}|${parsedPeriod.period_to}`;

    if (
      seenPeriods.has(
        dedupeKey
      )
    ) {
      continue;
    }

    seenPeriods.add(
      dedupeKey
    );

    boundaryDates.add(
      parsedPeriod.period_from
    );

    boundaryDates.add(
      parsedPeriod.period_to
    );

    periods.push({
      period_from:
        parsedPeriod.period_from,

      period_to:
        parsedPeriod.period_to,

      finished_at:
        finishedAtIndex >= 0
          ? String(
              row[finishedAtIndex] || ''
            ).trim()
          : '',

      result_url:
        rowResultUrl
    });
  }

  return {
    projectKey: targetProjectKey,
    reportType: normalizedReportType,
    periods,
    boundaryDates:
      [...boundaryDates]
        .filter(Boolean)
        .sort(),
    count:
      periods.length
  };
}


/**
 * В истории Positions / Traffic период сохраняется как:
 *
 * YYYY-MM-DD → YYYY-MM-DD
 *
 * Поддерживаем также -> / – / —,
 * чтобы старые ручные записи не ломали календарь.
 */
function parseReportHistoryPeriod_(
  value
) {
  const text =
    String(
      value || ''
    )
      .trim();

  if (!text) {
    return null;
  }

  const rangeMatch =
    text.match(
      /^(\d{4}-\d{2}-\d{2})\s*(?:→|->|–|—)\s*(\d{4}-\d{2}-\d{2})$/
    );

  if (rangeMatch) {
    return {
      period_from:
        rangeMatch[1],
      period_to:
        rangeMatch[2]
    };
  }

  const singleDateMatch =
    text.match(
      /^(\d{4}-\d{2}-\d{2})$/
    );

  if (singleDateMatch) {
    return {
      period_from:
        singleDateMatch[1],
      period_to:
        singleDateMatch[1]
    };
  }

  return null;
}


function getWeeklyPlanBlocks(formData) {
  return runSeoReport({ task_sheet_url: formData?.task_sheet_url, report_type: 'weekly', weekly_plan_discovery: true });
}

/**
 * Основной запуск отчёта.
 *
 * All report modes must return a terminal response.
 *
 * positions
 * traffic
 * tasks
 * weekly
 */
function runSeoReport(formData) {
  validateFormData_(formData);

  const payload = buildPayload_(formData);

  if (
    ['positions', 'traffic', 'tasks', 'weekly'].includes(
      payload.report_type
    )
  ) {
    payload.request_id = Utilities.getUuid();
  }

  const startedAt = new Date();

  /**
   * Итоговый Tasks report может внутри запустить standalone
   * Positions и Traffic. Их результаты сохраняем отдельными
   * строками истории, но НЕ создаём отдельную строку дочернего Tasks:
   * основной parent и есть итоговый Tasks report.
   */
  function appendCompositeChildren_(parentResult, historyWrites) {
      if (
        payload.report_type !== 'tasks' ||
        !parentResult ||
        !Array.isArray(parentResult.moduleResults)
      ) {
        return;
      }

      for (const moduleResult of [...parentResult.moduleResults].reverse()) {
        if (!moduleResult) {
          continue;
        }

        const moduleType = String(
          moduleResult.report_type || ''
        )
          .trim()
          .toLowerCase();

        if (
          !['positions', 'traffic']
            .includes(moduleType)
        ) {
          continue;
        }

        /**
         * Источник мог быть намеренно
         * не выбран пользователем.
         *
         * Реального дочернего запуска
         * в таком случае не было.
         */
        if (
          moduleResult.source_provided === false
        ) {
          continue;
        }

        const childPayload = {
          ...payload,
          report_type:
            moduleType
        };

        if (
          moduleType === 'positions'
        ) {
          childPayload.gsc_property =
            null;
          delete childPayload.traffic_provider;
          delete childPayload.metrica_counter_id;
        }

        if (
          moduleType === 'traffic'
        ) {
          childPayload.project_key =
            null;
          if (payload.traffic_period_mode === 'explicit') {
            childPayload.period_from = payload.traffic_period_from;
            childPayload.period_to = payload.traffic_period_to;
          } else if (payload.traffic_month) {
            const trafficPeriod = getMonthPeriod_(payload.traffic_month);
            childPayload.period_from = trafficPeriod.from;
            childPayload.period_to = trafficPeriod.to;
          }
        }

        const childResult = {
          status:
            moduleResult.status ||
            'error',

          // Индивидуальное название дочернего источника,
          // если n8n передал его в module_results.
          projectName:
            moduleResult.project_name ||
            moduleResult.projectName ||
            (moduleType === 'traffic'
              ? (payload.traffic_provider === 'metrica'
                ? `Яндекс Метрика ${payload.metrica_counter_id}`
                : payload.gsc_property)
              : (parentResult.projectName || payload.selected_project_name)) ||
            null,

          message:
            moduleResult.message ||
            '',

          warnings:
            Array.isArray(
              moduleResult.warnings
            )
              ? moduleResult.warnings
              : [],

          resultUrl:
            moduleResult.result_url ||
            moduleResult.resultUrl ||
            null,

          /**
           * ВАЖНО:
           *
           * для дочернего Positions / Traffic
           * сохраняем ID именно его n8n execution.
           *
           * parent execution используем только
           * как fallback для старого результата,
           * где execution_id отсутствовал.
           */
          executionId:
            moduleResult.execution_id ||
            moduleResult.executionId ||
            parentResult.executionId ||
            null,

          errorCode:
            moduleResult.error_code ||
            moduleResult.errorCode ||
            null,

          periodFrom:
            moduleResult.period_from ||
            childPayload.period_from ||
            null,

          periodTo:
            moduleResult.period_to ||
            childPayload.period_to ||
            null,

          selectedMonth:
            moduleResult.selected_month ||
            payload.month ||
            null
        };

        historyWrites.push(
          appendReportHistory_({
            startedAt,
            payload:
              childPayload,
            result:
              childResult,
            error:
              null
          })
        );
      }
    }

  try {
    let result = sendReportToN8n_(payload);

    if (result.status === 'accepted') {
      result = pollSeoReportResult_(
        result.requestId,
        payload
      );
    }

  if (
    result &&
    payload.report_type !== 'weekly' &&
    result.reportType === 'tasks' &&
    ['success', 'empty'].includes(
      String(result.status || '')
    ) &&
    result.resultUrl &&
    result.chartData
  ) {
    try {
      const charts =
        appendFinalReportCharts_(
          result
        );

      result.chartsInserted =
        Number(charts.inserted || 0);

    } catch (chartError) {
      result.warnings = [
        ...(
          Array.isArray(result.warnings)
            ? result.warnings
            : []
        ),
        'Итоговый отчёт сформирован, но графики не удалось добавить: ' +
        panelSafeChartError_(chartError)
      ];
    }
  }

    if (payload.weekly_plan_discovery === true) return result;

    const historyWrites = [];

    // Сначала дочерние строки, затем основной итоговый отчёт:
    // каждая запись вставляется в строку 2, поэтому parent окажется первым.
    appendCompositeChildren_(
      result,
      historyWrites
    );

    historyWrites.push(
      appendReportHistory_({
        startedAt,
        payload,
        result,
        error: null
      })
    );

    result.historySaved =
      historyWrites.length > 0 &&
      historyWrites.every(item => Boolean(item && item.ok));

    if (!result.historySaved) {
      result.warnings = [
        ...(
          Array.isArray(result.warnings)
            ? result.warnings
            : []
        ),
        'Отчёт сформирован, но не все записи удалось сохранить в общей истории отчётов.'
      ];
    }

    return result;

  } catch (error) {
    const n8nResult =
      error &&
      error.n8nResult &&
      typeof error.n8nResult === 'object'
        ? error.n8nResult
        : null;

    if (payload.weekly_plan_discovery === true) {
      if (n8nResult) return n8nResult;
      throw error;
    }

    if (n8nResult) {
      const historyWrites = [];

      appendCompositeChildren_(
        n8nResult,
        historyWrites
      );

      historyWrites.push(
        appendReportHistory_({
          startedAt,
          payload,
          result: n8nResult,
          error: null
        })
      );

      n8nResult.historySaved =
        historyWrites.length > 0 &&
        historyWrites.every(item => Boolean(item && item.ok));

      if (!n8nResult.historySaved) {
        n8nResult.warnings = [
          ...(
            Array.isArray(n8nResult.warnings)
              ? n8nResult.warnings
              : []
          ),
          'Не все записи удалось сохранить в общей истории отчётов.'
        ];
      }

      // Keep structured warnings visible for tracker reports.
      if (payload.report_type === 'tasks' || payload.report_type === 'weekly') {
        return n8nResult;
      }

    } else {
      appendReportHistory_({
        startedAt,
        payload,
        result: null,
        error
      });
    }

    throw error;
  }
}

function shiftMonthValue_(month, delta) {
  validateMonth_(month);

  const [year, monthNumber] =
    String(month)
      .split('-')
      .map(Number);

  const numericDelta = Number(delta || 0);
  if (!Number.isFinite(numericDelta)) {
    return '';
  }

  const date = new Date(0);
  date.setUTCFullYear(
    year,
    monthNumber - 1 + numericDelta,
    1
  );

  const shiftedYear = date.getUTCFullYear();
  if (
    !Number.isInteger(shiftedYear) ||
    shiftedYear < 1000 ||
    shiftedYear > 9999
  ) {
    return '';
  }

  return [
    String(shiftedYear).padStart(4, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0')
  ].join('-');
}

function normalizeTrafficMonthsForRequest_(trafficMonth, comparisonMonth, monthsCount, sourceLabel = 'GSC') {
  const current = String(trafficMonth || '').trim();
  validateMonth_(current);

  const rawCount = monthsCount === undefined || monthsCount === null || String(monthsCount).trim() === ''
    ? '1' : String(monthsCount).trim();
  if (!/^[1-9]\d*$/.test(rawCount) || Number(rawCount) > 120) {
    throw makeError_(`Количество месяцев истории ${sourceLabel} должно быть от 1 до 120.`, 'TRAFFIC_MONTHS_COUNT_INVALID');
  }
  const count = Number(rawCount);
  const firstHistoryMonth = shiftMonthValue_(current, 1 - count);
  if (!firstHistoryMonth || firstHistoryMonth < '1000-01') {
    throw makeError_(`История ${sourceLabel} выходит за границы календаря.`, 'TRAFFIC_MONTH_RANGE_INVALID');
  }

  const explicitComparison = String(comparisonMonth || '').trim();
  let comparison = explicitComparison;
  if (!comparison) {
    comparison = shiftMonthValue_(current, -1);
    if (!comparison || comparison < '1000-01') {
      throw makeError_(`История ${sourceLabel} выходит за границы календаря.`, 'TRAFFIC_MONTH_RANGE_INVALID');
    }
  }
  validateMonth_(comparison);
  if (comparison >= current) {
    throw makeError_(
      `Месяц сравнения ${sourceLabel} должен быть раньше отчётного.`,
      'TRAFFIC_COMPARISON_MONTH_NOT_EARLIER'
    );
  }

  return {
    currentMonth: current,
    comparisonMonth: comparison,
    monthsCount: count,
    firstHistoryMonth,
    // Расчёт основных показателей и сравнения — по одному календарному месяцу.
    currentPeriod: getMonthPeriod_(current),
    comparisonPeriod: getMonthPeriod_(comparison)
  };
}

function normalizeGscWindowForRequest_(from, to, prefix, title, minimumYear = 1000) {
  if (from === undefined || from === null || from === '' ||
      to === undefined || to === null || to === '') {
    throw makeError_('Укажите обе даты в разделе "' + title + '".', prefix + '_REQUIRED');
  }
  if (typeof from !== 'string' || typeof to !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
      !isRealIsoDateInRange_(from, minimumYear) || !isRealIsoDateInRange_(to, minimumYear)) {
    throw makeError_('Введите действительные даты в формате YYYY-MM-DD (' + title + ').',
      prefix + '_FORMAT_INVALID');
  }
  if (from > to) {
    throw makeError_('Начало периода позже окончания (' + title + ').', prefix + '_RANGE_INVALID');
  }
  return { from, to };
}

// Explicit windows are operator inputs; labels never determine period policy.
function normalizeTrafficPeriodsForRequest_(data) {
  const sourceLabel = normalizeTrafficProvider_(data.traffic_provider) === 'metrica' ? 'Яндекс Метрики' : 'GSC';
  const mode = data.traffic_period_mode;
  if (mode === undefined || mode === null || mode === '' || mode === 'calendar') {
    return normalizeTrafficMonthsForRequest_(
      data.traffic_month, data.traffic_comparison_month, data.traffic_months_count, sourceLabel
    );
  }
  if (mode !== 'explicit') {
    throw makeError_(`Неизвестный режим периода ${sourceLabel}.`, 'TRAFFIC_PERIOD_MODE_INVALID');
  }
  function window(from, to, prefix, title) {
    const period = normalizeGscWindowForRequest_(from, to, prefix, title);
    // Bound provider enumeration cost for the provisional explicit opt-in.
    const days = (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000 + 1;
    if (days > 366) {
      throw makeError_(`Период ${sourceLabel} не должен превышать 366 дней (` + title + ').', prefix + '_TOO_LONG');
    }
    return period;
  }
  const currentPeriod = window(data.traffic_period_from, data.traffic_period_to,
    'TRAFFIC_PERIOD', `текущий период ${sourceLabel}`);
  const comparisonPeriod = window(data.traffic_comparison_from, data.traffic_comparison_to,
    'TRAFFIC_COMPARISON', `период сравнения ${sourceLabel}`);
  if (comparisonPeriod.to >= currentPeriod.from) {
    throw makeError_(`Сравнение ${sourceLabel} должно закончиться до начала текущего периода.`,
      'TRAFFIC_COMPARISON_NOT_EARLIER');
  }
  const requestedHistory = data.traffic_history_periods ?? [];
  const historyLimitError = `В историю ${sourceLabel} можно включить до 120 периодов вместе с текущим.`;
  if (!Array.isArray(requestedHistory) || requestedHistory.length > 120) {
    throw makeError_(historyLimitError, 'TRAFFIC_HISTORY_PERIODS_INVALID');
  }
  const historyByDates = new Map([[currentPeriod.from + '/' + currentPeriod.to, currentPeriod]]);
  for (const item of requestedHistory) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw makeError_(`Каждый период истории ${sourceLabel} должен быть объектом.`, 'TRAFFIC_HISTORY_PERIODS_INVALID');
    }
    const period = window(item.from, item.to, 'TRAFFIC_HISTORY_PERIOD', `период истории ${sourceLabel}`);
    if (Object.prototype.hasOwnProperty.call(item, 'label')) {
      if (typeof item.label !== 'string' || item.label.length > 120 || /[\x00-\x1f\x7f]/.test(item.label)) {
        throw makeError_(`Используйте до 120 символов без управляющих символов в подписи периода истории ${sourceLabel}.`, 'TRAFFIC_HISTORY_LABEL_INVALID');
      }
      period.label = item.label;
    }
    const key = period.from + '/' + period.to;
    const existing = historyByDates.get(key);
    if (existing?.label && period.label && existing.label !== period.label) {
      throw makeError_(`У одного периода истории ${sourceLabel} указаны разные подписи.`, 'TRAFFIC_HISTORY_LABEL_CONFLICT');
    }
    if (!existing || (!existing.label && Object.prototype.hasOwnProperty.call(period, 'label'))) {
      historyByDates.set(key, period);
    }
  }
  const historyPeriods = Array.from(historyByDates.values()).sort((a, b) => a.from.localeCompare(b.from));
  if (historyPeriods.length > 120) {
    throw makeError_(historyLimitError, 'TRAFFIC_HISTORY_PERIODS_INVALID');
  }
  for (let i = 0; i < historyPeriods.length; i++) {
    if (historyPeriods[i].to > currentPeriod.to ||
        (i > 0 && historyPeriods[i - 1].to >= historyPeriods[i].from)) {
      throw makeError_(`Периоды истории ${sourceLabel} не должны пересекаться или заканчиваться позже текущего периода.`,
        'TRAFFIC_HISTORY_ORDER_INVALID');
    }
  }
  const requestedMonth = data.traffic_reporting_month ?? '';
  const reportingMonth = requestedMonth === '' ? currentPeriod.to.slice(0, 7) : requestedMonth;
  if (typeof reportingMonth !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(reportingMonth)) {
    throw makeError_(`Укажите месяц папки ${sourceLabel} в формате YYYY-MM.`, 'TRAFFIC_REPORTING_MONTH_INVALID');
  }
  return { mode: 'explicit', currentPeriod, comparisonPeriod, historyPeriods, reportingMonth };
}

function normalizePositionsGscRequest_(formData) {
  if (!Object.prototype.hasOwnProperty.call(formData, 'positions_gsc_request')) {
    return null;
  }

  const request = formData.positions_gsc_request;
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw makeError_('Укажите ресурс и периоды GSC для отчёта по позициям.', 'POSITIONS_GSC_REQUEST_INVALID');
  }
  if (typeof request.site_property !== 'string' || !request.site_property.trim()) {
    throw makeError_('Выберите ресурс GSC для отчёта по позициям.', 'GSC_PROPERTY_REQUIRED');
  }

  const property = normalizeGscPropertyForPanel_(request.site_property);
  // Use the property shapes accepted by the Positions workbook renderer.
  if (!/^sc-domain:[^\s\\/:@?#]+\.[^\s\\/:@?#]+$/.test(property) &&
      !/^https?:\/\/[^/\s\\?#@]+(?:\/[^\s\\?#]*)?$/i.test(property)) {
    throw makeError_(
      'Выберите доменный ресурс или URL-префикс GSC без логина, параметров и фрагмента.',
      'GSC_PROPERTY_INVALID'
    );
  }

  const hasManualDates = ['period_from', 'period_to', 'comparison_from', 'comparison_to']
    .some(field => Object.prototype.hasOwnProperty.call(request, field));
  if (!hasManualDates) {
    validateMonth_(request.calendar_month);
    return { site_property: property, calendar_month: request.calendar_month };
  }
  if (Object.prototype.hasOwnProperty.call(request, 'calendar_month')) {
    throw makeError_('Выберите один режим периода GSC для отчёта по позициям.', 'POSITIONS_GSC_REQUEST_INVALID');
  }
  const current = normalizeGscWindowForRequest_(request.period_from, request.period_to,
    'POSITIONS_GSC_PERIOD', 'Текущий период GSC', 1);
  if ([undefined, ''].includes(request.comparison_from) && [undefined, ''].includes(request.comparison_to)) {
    return { site_property: property, period_from: current.from, period_to: current.to };
  }
  const comparison = normalizeGscWindowForRequest_(request.comparison_from, request.comparison_to,
    'POSITIONS_GSC_COMPARISON', 'Период сравнения GSC', 1);
  if (comparison.to >= current.from) {
    throw makeError_('Период сравнения GSC должен закончиться до начала текущего периода.',
      'POSITIONS_GSC_COMPARISON_NOT_EARLIER');
  }
  return {
    site_property: property,
    period_from: current.from,
    period_to: current.to,
    comparison_from: comparison.from,
    comparison_to: comparison.to
  };
}

function isTasksBlockSourceToken_(value) {
  return typeof value === 'string' && value.length === 71 && /^sha256:[0-9a-f]{64}$/.test(value);
}

function isPositiveSafeInteger_(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function normalizeTasksBlockSelection_(selection) {
  function invalidSelection() {
    return makeError_('Укажите корректные блоки трекера задач.', 'TASK_BLOCK_SELECTION_INVALID');
  }

  if (!selection || typeof selection !== 'object' || Array.isArray(selection) ||
    !Array.isArray(selection.current) || !selection.current.length || !Array.isArray(selection.next) ||
    selection.current.length + selection.next.length > 80 ||
    Object.keys(selection).some(key => !['current', 'next', 'source_token'].includes(key))) {
    throw invalidSelection();
  }

  function normalizeSelector(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
      Object.keys(item).some(key => !['heading', 'row', 'working_month'].includes(key))) {
      throw invalidSelection();
    }
    const heading = typeof item.heading === 'string' ? item.heading.trim() : '';
    const hasHeading = Object.prototype.hasOwnProperty.call(item, 'heading');
    const hasRow = Object.prototype.hasOwnProperty.call(item, 'row');
    const hasWorkingMonth = Object.prototype.hasOwnProperty.call(item, 'working_month');
    if ((hasHeading && (!heading || heading.length > 240)) || (!heading && !hasWorkingMonth) ||
      (hasRow && (!heading || !isPositiveSafeInteger_(item.row))) ||
      (hasWorkingMonth && !isPositiveSafeInteger_(item.working_month))) {
      throw invalidSelection();
    }

    const selector = {};
    if (heading) selector.heading = heading;
    if (hasRow) selector.row = item.row;
    if (hasWorkingMonth) selector.working_month = item.working_month;
    return selector;
  }

  const normalized = {
    current: Array.from(selection.current, normalizeSelector),
    next: Array.from(selection.next, normalizeSelector)
  };
  if (Object.prototype.hasOwnProperty.call(selection, 'source_token')) {
    if (!isTasksBlockSourceToken_(selection.source_token)) throw invalidSelection();
    normalized.source_token = selection.source_token;
  }
  return normalized;
}

function normalizeTasksBlockCandidates_(candidates) {
  if (!isTasksBlockSourceToken_(candidates?.source_token) ||
    !Array.isArray(candidates.current) || candidates.current.length > 40 ||
    !Array.isArray(candidates.next) || candidates.next.length > 40) return null;

  function normalizeBlocks(blocks) {
    return blocks.flatMap(block => {
      const heading = typeof block?.heading === 'string' ? block.heading.trim() : '';
      if (!heading || heading.length > 240 || /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(heading) ||
        !isPositiveSafeInteger_(block.row) || !isPositiveSafeInteger_(block.task_count)) return [];
      const candidate = { heading, row: block.row, task_count: block.task_count };
      if (isPositiveSafeInteger_(block.working_month)) candidate.working_month = block.working_month;
      return [candidate];
    });
  }

  const current = normalizeBlocks(candidates.current);
  return current.length
    ? { source_token: candidates.source_token, current, next: normalizeBlocks(candidates.next) }
    : null;
}

function normalizeWeeklyPlanBlock_(selection) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection) ||
      Object.keys(selection).some(key => !['heading', 'row', 'source_token'].includes(key)) ||
      typeof selection.heading !== 'string' || !selection.heading.trim() || selection.heading.trim().length > 240 ||
      (Object.prototype.hasOwnProperty.call(selection, 'row') && !isPositiveSafeInteger_(selection.row)) ||
      (Object.prototype.hasOwnProperty.call(selection, 'source_token') && !isTasksBlockSourceToken_(selection.source_token))) {
    throw makeError_('Укажите корректный блок плана.', 'WEEKLY_PLAN_BLOCK_INVALID');
  }
  return { heading: selection.heading.trim(),
    ...(Object.prototype.hasOwnProperty.call(selection, 'row') ? { row: selection.row } : {}),
    ...(Object.prototype.hasOwnProperty.call(selection, 'source_token') ? { source_token: selection.source_token } : {}) };
}

function normalizeWeeklyPlanCandidates_(candidates) {
  if (!isTasksBlockSourceToken_(candidates?.source_token) || !Array.isArray(candidates.blocks) || candidates.blocks.length > 200) return null;
  const blocks = candidates.blocks.flatMap(block => {
    const heading = typeof block?.heading === 'string' ? block.heading.trim() : '';
    if (!heading || heading.length > 240 || /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(heading) ||
        !isPositiveSafeInteger_(block.row) || !isPositiveSafeInteger_(block.task_count)) return [];
    return [{ heading, row: block.row, task_count: block.task_count }];
  });
  return { source_token: candidates.source_token, blocks, truncated: candidates.truncated === true };
}

function weeklyTrackerSheetId_(url) {
  const match = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)(?:[/?#][^\s]*)?$/i.exec(url);
  return match ? match[1] : '';
}

function normalizeWeeklyRequest_(data) {
  const taskSheetUrl = String(data.task_sheet_url || '').trim();
  if (!weeklyTrackerSheetId_(taskSheetUrl)) {
    throw makeError_('Укажите ссылку на таблицу задач Google Sheets.', 'TASK_SHEET_URL_INVALID');
  }

  if (data.weekly_plan_discovery === true) return { task_sheet_url: taskSheetUrl, weekly_plan_discovery: true };

  const periodFrom = String(data.period_from || '').trim();
  const periodTo = String(data.period_to || '').trim();
  validateIsoPeriod_(periodFrom, periodTo);

  const dateBasis = data.weekly_task_date_basis;
  if (!['end_date', 'interval_overlap'].includes(dateBasis)) {
    throw makeError_('Выберите правило отбора задач по датам.', 'WEEKLY_DATE_BASIS_REQUIRED');
  }

  const planFrom = String(data.weekly_plan_from || '').trim();
  const planTo = String(data.weekly_plan_to || '').trim();
  const request = {
    task_sheet_url: taskSheetUrl,
    period_from: periodFrom,
    period_to: periodTo,
    weekly_task_date_basis: dateBasis
  };

  if (planFrom || planTo) {
    if (!planFrom || !planTo) {
      throw makeError_('Укажите обе даты периода плана.', 'WEEKLY_PLAN_PERIOD_REQUIRED');
    }
    validateIsoPeriod_(planFrom, planTo);
    if (planFrom <= periodTo) {
      throw makeError_('Период плана должен начинаться после окончания отчётного периода.', 'WEEKLY_PLAN_PERIOD_OVERLAP');
    }
    request.weekly_plan_from = planFrom;
    request.weekly_plan_to = planTo;
  }

  if (Object.prototype.hasOwnProperty.call(data, 'weekly_plan_block')) {
    if (planFrom || planTo) throw makeError_('Выберите блок плана или отбор по датам плана.', 'WEEKLY_PLAN_BLOCK_CONFLICT');
    request.weekly_plan_block = normalizeWeeklyPlanBlock_(data.weekly_plan_block);
  }
  return request;
}

function normalizeTrafficProvider_(value) {
  if (value === undefined || value === null || value === '') return 'gsc';
  if (value !== 'gsc' && value !== 'metrica') {
    throw makeError_('Выберите поддерживаемый источник трафика.', 'TRAFFIC_PROVIDER_INVALID');
  }
  return value;
}

function normalizeMetricaCounterId_(value, required = false) {
  if (value === undefined || value === null || value === '') {
    if (!required) return '';
    throw makeError_('Укажите номер счетчика Яндекс Метрики.', 'METRICA_COUNTER_ID_REQUIRED');
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw makeError_('Номер счетчика Яндекс Метрики должен быть положительным целым числом.', 'METRICA_COUNTER_ID_INVALID');
  }
  return value;
}

function trafficSourceForRequest_(data, required = false) {
  const provider = normalizeTrafficProvider_(data.traffic_provider);
  const counterId = provider === 'metrica'
    ? normalizeMetricaCounterId_(data.metrica_counter_id, required) : '';
  const gscProperty = provider === 'gsc'
    ? normalizeGscPropertyForPanel_(data.gsc_property) : '';
  if (required && provider === 'gsc' && !gscProperty) {
    throw makeError_('Выберите ресурс GSC.', 'GSC_PROPERTY_REQUIRED');
  }
  return { provider, counterId, gscProperty, selected: Boolean(counterId || gscProperty) };
}

/** Build the report request for n8n. */
function buildPayload_(formData) {
  const reportType = String(
    formData.report_type || ''
  )
    .trim()
    .toLowerCase();

  if (reportType === 'weekly') {
    return {
      report_type: reportType,
      ...normalizeWeeklyRequest_(formData),
      source: 'google_apps_script'
    };
  }

  const rawProjectKey = String(
    formData.project_key || ''
  ).trim();

  const trafficSource = ['traffic', 'tasks'].includes(reportType)
    ? trafficSourceForRequest_(formData, reportType === 'traffic')
    : { provider: 'gsc', counterId: '', gscProperty: '', selected: false };

  const rawTaskSheetUrl = String(
    formData.task_sheet_url || ''
  ).trim();

  const usesTopvisor =
    reportType === 'positions' ||
    (
      reportType === 'tasks' &&
      Boolean(rawProjectKey)
    );

  const usesTraffic =
    reportType === 'traffic' ||
    (
      reportType === 'tasks' &&
      trafficSource.selected
    );

  const usesTracker =
    reportType === 'tasks' &&
    Boolean(rawTaskSheetUrl);

  const projectKey = usesTopvisor
    ? rawProjectKey
    : '';

  const gscProperty = usesTraffic
    ? trafficSource.gscProperty
    : '';

  const taskSheetUrl = usesTracker
    ? rawTaskSheetUrl
    : '';

  const traffic = usesTraffic
    ? normalizeTrafficPeriodsForRequest_(formData)
    : null;

  const rawPeriodFrom = String(
    formData.period_from || ''
  ).trim();

  const rawPeriodTo = String(
    formData.period_to || ''
  ).trim();

  let periodFrom = '';
  let periodTo = '';

  if (usesTopvisor) {
    periodFrom = rawPeriodFrom;
    periodTo = rawPeriodTo;
  } else if (usesTraffic) {
    periodFrom = traffic.currentPeriod.from;
    periodTo = traffic.currentPeriod.to;
  }

  let month = usesTracker ? String(formData.month || '').trim() : '';

  if (usesTracker && !month) {
    if (usesTopvisor && isRealIsoDate_(rawPeriodTo)) {
      month = rawPeriodTo.slice(0, 7);
    } else if (traffic && traffic.mode !== 'explicit') {
      month = traffic.currentMonth;
    }
  }

  if (month && !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) {
    month = '';
  }

  const rawSelectedProjectName = String(
    formData.selected_project_name || ''
  ).trim();

  let selectedProjectName = null;
  if (reportType === 'positions') {
    selectedProjectName = rawSelectedProjectName || null;
  } else if (
    reportType === 'tasks' &&
    (usesTopvisor || usesTraffic)
  ) {
    selectedProjectName = rawSelectedProjectName || null;
  }

  const payload = {
    report_type: reportType || null,

    profile_id:
      formData.profile_id || null,

    profile_name:
      formData.profile_name || null,

    project_key:
      projectKey || null,

    gsc_property:
      gscProperty || null,

    traffic_month:
      traffic && traffic.mode !== 'explicit'
        ? traffic.currentMonth
        : null,

    traffic_comparison_month:
      traffic && traffic.mode !== 'explicit'
        ? traffic.comparisonMonth
        : null,

    traffic_months_count:
      traffic && traffic.mode !== 'explicit'
        ? traffic.monthsCount
        : null,

    selected_project_name:
      selectedProjectName,

    language:
      reportType === 'tasks'
        ? (formData.language || null)
        : null,

    period_from:
      periodFrom || null,

    period_to:
      periodTo || null,

    position_date_overrides:
      usesTopvisor
        ? (formData.position_date_overrides || {})
        : {},

    task_sheet_url:
      taskSheetUrl || null,

    month:
      month || null,

    source:
      'google_apps_script'
  };

  if (usesTraffic && (trafficSource.provider === 'metrica' ||
      Object.prototype.hasOwnProperty.call(formData, 'traffic_provider'))) {
    payload.traffic_provider = trafficSource.provider;
  }
  if (usesTraffic && trafficSource.provider === 'metrica') {
    payload.metrica_counter_id = trafficSource.counterId;
  }

  if (reportType === 'positions') {
    const positionsGscRequest = normalizePositionsGscRequest_(formData);
    if (positionsGscRequest) {
      payload.positions_gsc_request = positionsGscRequest;
    }
  }

  if (usesTopvisor) {
    const selectedIds = normalizePositionConfigurationIds_(formData.position_configuration_ids);
    if (selectedIds) payload.position_configuration_ids = selectedIds;
  }

  if (usesTracker && month) {
    const hasBlockSelection = Object.prototype.hasOwnProperty.call(formData, 'tasks_block_selection');
    if (hasBlockSelection && formData.tasks_resolution_opt_in === true) {
      throw makeError_('Выберите один способ отбора задач.', 'TASK_BLOCK_SELECTION_INVALID');
    }
    if (hasBlockSelection) {
      payload.tasks_block_selection = normalizeTasksBlockSelection_(formData.tasks_block_selection);
    } else if (formData.tasks_resolution_opt_in === true) {
      payload.tasks_resolution_opt_in = true;
    }
  }

  if (traffic && traffic.mode === 'explicit') {
    if (usesTracker && !month) {
      throw makeError_('Для трекера задач выберите месяц.', 'MONTH_REQUIRED');
    }
    Object.assign(payload, {
      traffic_period_mode: 'explicit',
      traffic_period_from: traffic.currentPeriod.from,
      traffic_period_to: traffic.currentPeriod.to,
      traffic_comparison_from: traffic.comparisonPeriod.from,
      traffic_comparison_to: traffic.comparisonPeriod.to,
      traffic_history_periods: traffic.historyPeriods,
      traffic_reporting_month: traffic.reportingMonth
    });
  }

  // Composite sources have independent windows; inactive source fields are cleared.
  return payload;
}

function isRealIsoDate_(value) {
  return isRealIsoDateInRange_(value, 1000);
}

function isRealIsoDateInRange_(value, minimumYear) {
  const text = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);

  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (
    year < minimumYear ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1
  ) {
    return false;
  }

  const cursor = new Date(0);
  cursor.setUTCFullYear(year, month, 0);
  return day <= cursor.getUTCDate();
}

function validateIsoPeriod_(fromValue, toValue) {
  const from = String(fromValue || '').trim();
  const to = String(toValue || '').trim();

  if (!from || !to) {
    throw makeError_(
      'Укажите период отчёта.',
      'PERIOD_REQUIRED'
    );
  }

  if (
    !isRealIsoDate_(from) ||
    !isRealIsoDate_(to)
  ) {
    throw makeError_(
      'Дата периода должна быть реальной датой в формате YYYY-MM-DD.',
      'PERIOD_FORMAT_INVALID'
    );
  }

  if (from > to) {
    throw makeError_(
      'Дата начала периода позже даты окончания.',
      'PERIOD_RANGE_INVALID'
    );
  }
}

function validateFormData_(data) {
  if (!data || !data.report_type) {
    throw makeError_(
      'Не выбран тип отчёта.',
      'REPORT_TYPE_REQUIRED'
    );
  }

  const reportType = String(
    data.report_type || ''
  )
    .trim()
    .toLowerCase();

  const allowedTypes = [
    'positions',
    'tasks',
    'traffic',
    'weekly'
  ];

  if (!allowedTypes.includes(reportType)) {
    throw makeError_(
      'Неизвестный тип отчёта.',
      'REPORT_TYPE_INVALID'
    );
  }

  if (reportType === 'weekly') {
    normalizeWeeklyRequest_(data);
    return true;
  }

  if (reportType === 'positions') {
    if (
      !isValidProjectKey_(
        String(data.project_key || '').trim()
      )
    ) {
      throw makeError_(
        'Выберите проект Topvisor.',
        'PROJECT_REQUIRED'
      );
    }

    validateIsoPeriod_(
      data.period_from,
      data.period_to
    );

    normalizePositionsGscRequest_(data);
  }

  if (reportType === 'traffic') {
    trafficSourceForRequest_(data, true);

    normalizeTrafficPeriodsForRequest_(data);
  }

  if (reportType === 'tasks') {
    const projectKey = String(
      data.project_key || ''
    ).trim();

    const trafficSource = trafficSourceForRequest_(data);

    const taskSheetUrl = String(
      data.task_sheet_url || ''
    ).trim();

    const hasTopvisor = Boolean(projectKey);
    const hasTraffic = trafficSource.selected;
    const hasTracker = Boolean(taskSheetUrl);

    if (
      hasTopvisor &&
      !isValidProjectKey_(projectKey)
    ) {
      throw makeError_(
        'Выберите корректный проект Topvisor.',
        'PROJECT_REQUIRED'
      );
    }

    if (hasTraffic) {
      normalizeTrafficPeriodsForRequest_(data);
    }

    if (hasTracker) {
      validateGoogleSheetsUrl_(taskSheetUrl);
    }

    const finalReportEligible =
      hasTopvisor ||
      hasTraffic ||
      hasTracker;

    if (!finalReportEligible) {
      throw makeError_(
        trafficSource.provider === 'metrica'
          ? 'Для итогового отчёта выберите хотя бы один источник: Topvisor, Яндекс Метрика или трекер задач.'
          : 'Для итогового отчёта выберите хотя бы один источник: Topvisor, GSC или трекер задач.',
        'FINAL_REPORT_SOURCE_COMBINATION_INVALID'
      );
    }

    if (hasTopvisor) {
      validateIsoPeriod_(
        data.period_from,
        data.period_to
      );
    }

    if (hasTracker) {
      let effectiveMonth = String(data.month || '').trim();

      if (!effectiveMonth && hasTopvisor) {
        effectiveMonth = String(
          data.period_to || ''
        ).trim().slice(0, 7);
      }

      if (!effectiveMonth && hasTraffic && data.traffic_period_mode !== 'explicit') {
        effectiveMonth = String(
          data.traffic_month || ''
        ).trim();
      }

      if (!effectiveMonth) {
        throw makeError_(
          'Для трекера задач выберите месяц.',
          'MONTH_REQUIRED'
        );
      }

      validateMonth_(effectiveMonth);
    }
  }

  return true;
}


function validateGoogleSheetsUrl_(
  url
) {
  if (
    !/^https:\/\/docs\.google\.com\/spreadsheets\//i
      .test(
        url
      )
  ) {
    throw makeError_(
      'Ссылка на таблицу задач должна вести на Google Sheets.',
      'TASK_SHEET_URL_INVALID'
    );
  }
}


/**
 * Валидирует YYYY-MM (1000..9999, 01..12).
 */
function validateMonth_(
  month
) {
  if (
    typeof month !== 'string' ||
    !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/
      .test(
        month
      )
  ) {
    throw makeError_(
      'Некорректный месяц.',
      'MONTH_INVALID'
    );
  }
}


/**
 * Возвращает полный календарный месяц YYYY-MM-01..YYYY-MM-lastDay.
 */
function getMonthPeriod_(
  month
) {
  validateMonth_(
    month
  );


  const [
    year,
    monthNumber
  ] =
    month
      .split('-')
      .map(
        Number
      );


  const cursor = new Date(0);
  cursor.setUTCFullYear(
    year,
    monthNumber,
    0
  );
  const lastDay = cursor.getUTCDate();


  return {
    from:
      `${month}-01`,

    to:
      `${month}-${String(
        lastDay
      ).padStart(
        2,
        '0'
      )}`
  };
}

function humanizeUserText_(value) {
  let text = String(value ?? '').trim();

  if (!text) {
    return '';
  }

  const replacements = [
    [/\bGSC properties\b/gi, 'ресурсы Google Search Console'],
    [/\bGoogle Search Console property\b/gi, 'ресурс Google Search Console'],
    [/\bGSC property\b/gi, 'ресурс Google Search Console'],
    [/\bDomain property\b/gi, 'доменный ресурс'],
    [/\bURL-prefix property\b/gi, 'ресурс с префиксом URL'],
    [/\bTracker\b/gi, 'трекер задач'],
    [/\bPositions\b/gi, 'позиции'],
    [/\bTraffic\b/gi, 'трафик'],
    [/\bTasks\b/gi, 'задачи'],
    [/\bDate override\b/gi, 'ручная дата'],
    [/\boverride\b/gi, 'ручная дата'],
    [/\basync status\b/gi, 'статус выполнения'],
    [/\brequest_id\b/gi, 'идентификатор запроса'],
    [/\bexecution\b/gi, 'выполнение'],
    [/\bregion_index\b/gi, 'идентификатор конфигурации'],
    [/\bproject_id\b/gi, 'идентификатор проекта'],
    [/\baccount_key\b/gi, 'ключ аккаунта'],
    [/\bGSC\b/g, 'Google Search Console']
  ];

  for (const [pattern, replacement] of replacements) {
    text = text.replace(pattern, replacement);
  }

  return text;
}

/**
 * Нормализует client-facing response от n8n.
 * Используется и для первого запуска, и для async status polling.
 */
function normalizeN8nReportResponse_(
  responseBody,
  statusCode,
  payload
) {
  const status =
    String(
      responseBody.status ||
      ''
    )
      .trim()
      .toLowerCase();

  const allowedStatuses = [
    'accepted',
    'success',
    'empty',
    'error'
  ];

  if (
    !allowedStatuses.includes(
      status
    )
  ) {
    throw makeError_(
      responseBody.message ||
        'система вернула ответ без корректного статуса выполнения.',

      responseBody.error_code ||
        responseBody.errorCode ||
        'N8N_INVALID_RESULT'
    );
  }

  const errorCode =
    responseBody.error_code ||
    responseBody.errorCode ||
    null;

  const message =
    responseBody.message ||
    (
      status === 'accepted'
        ? 'Формирование отчёта запущено.'

        : status === 'empty'
          ? 'Отчёт создан, но данных за выбранный период нет.'

          : status === 'error'
            ? 'Не удалось сформировать отчёт.'

            : 'Отчёт сформирован.'
    );

  const moduleResults =
    (
      Array.isArray(
        responseBody.module_results
      )
        ? responseBody.module_results
        : []
    ).map(item => ({
      ...item,
      message:
        humanizeUserText_(item && item.message || ''),
      warnings:
        Array.isArray(item && item.warnings)
          ? item.warnings
              .map(humanizeUserText_)
              .filter(Boolean)
          : []
    }));

  const normalizedResult = {
    ok:
      status !== 'error' &&
      responseBody.ok !== false,

    statusCode,

    status,

    jobStatus:
      responseBody.job_status ||
      responseBody.jobStatus ||
      null,

    requestId:
      responseBody.request_id ||
      responseBody.requestId ||
      payload.request_id ||
      null,

    message:
      humanizeUserText_(message),

    resultUrl:
      responseBody.result_url ||
      responseBody.resultUrl ||
      null,

    executionId:
      responseBody.execution_id ||
      responseBody.executionId ||
      null,

    warnings:
      Array.isArray(
        responseBody.warnings
      )
        ? responseBody.warnings
            .map(humanizeUserText_)
            .filter(Boolean)
        : [],

    errorCode,

    reportType:
      responseBody.report_type ||
      payload.report_type ||
      null,

    projectName:
      responseBody.project_name ||
      null,

    periodFrom:
      responseBody.period_from ||
      null,

    periodTo:
      responseBody.period_to ||
      null,

    selectedMonth:
      responseBody.selected_month ||
      payload.month ||
      null,

    reportNumber:
      responseBody.report_number ||
      null,

    chartData:
      responseBody.chart_data ||
      responseBody.chartData ||
      null,

    storagePath:
      responseBody.storage_path ||
      responseBody.storagePath ||
      null,

    storageFolderUrl:
      responseBody.storage_folder_url ||
      responseBody.storageFolderUrl ||
      null,

    storageProjectFolderId:
      responseBody.storage_project_folder_id ||
      responseBody.storageProjectFolderId ||
      null,

    moduleResults
  };
  if (payload.report_type === 'weekly') {
    const candidates = normalizeWeeklyPlanCandidates_(responseBody.weekly_plan_candidates);
    if (candidates) normalizedResult.weeklyPlanCandidates = candidates;
    if (payload.weekly_plan_discovery === true) {
      normalizedResult.weeklyPlanDiscovery = responseBody.weekly_plan_discovery === true;
    }
  }
  if (payload.report_type === 'tasks' && payload.task_sheet_url) {
    const candidates = normalizeTasksBlockCandidates_(responseBody.tasks_block_candidates);
    if (candidates) normalizedResult.tasksBlockCandidates = candidates;
  }

  /**
   * Controlled error от n8n.
   * Сам Error дополнительно несёт нормализованный ответ,
   * чтобы runSeoReport() мог сохранить историю дочерних модулей.
   */
  if (
    status === 'error' ||
    responseBody.ok === false
  ) {
    const controlledError =
      makeError_(
        message,

        errorCode ||
          'N8N_REPORT_ERROR'
      );

    controlledError.n8nResult =
      normalizedResult;

    throw controlledError;
  }

  /**
   * accepted — это только подтверждение старта async отчёта.
   * Файл в этот момент ещё не обязан существовать.
   */
  if (status === 'accepted') {
    return normalizedResult;
  }

  if (payload.weekly_plan_discovery === true) {
    if (normalizedResult.weeklyPlanDiscovery !== true || !normalizedResult.weeklyPlanCandidates) {
      throw makeError_('Не удалось получить список блоков плана. Повторите обновление.', 'WEEKLY_PLAN_DISCOVERY_INVALID');
    }
    return normalizedResult;
  }

  /**
   * Все client-facing report types
   * при success / empty должны вернуть файл.
   */
  if (
    [
      'positions',
      'traffic',
      'tasks',
      'weekly'
    ].includes(
      payload.report_type
    ) &&
    [
      'success',
      'empty'
    ].includes(
      status
    ) &&
    !normalizedResult.resultUrl
  ) {
    throw makeError_(
      'система сообщила о завершении отчёта, но не вернула ссылку на созданный файл.',
      'N8N_RESULT_URL_MISSING'
    );
  }

  return normalizedResult;
}


/**
 * Запрос к основному n8n webhook.
 *
 * Для любого внешнего report_type первый ответ может быть status=accepted.
 */
function sendReportToN8n_(
  payload
) {
  const webhookUrl =
    getRequiredProperty_(
      SETTINGS.REPORT_WEBHOOK_PROPERTY
    );

  const response =
    UrlFetchApp.fetch(
      webhookUrl,
      {
        method:
          'post',

        contentType:
          'application/json',

        payload:
          JSON.stringify(
            payload
          ),

        muteHttpExceptions:
          true
      }
    );

  const statusCode =
    response
      .getResponseCode();

  const responseBody =
    parseN8nResponse_(
      response
    );

  return normalizeN8nReportResponse_(
    responseBody,
    statusCode,
    payload
  );
}


/**
 * Короткими HTTP-запросами опрашивает статус любого долгого SEO-отчёта.
 *
 * Каждый отдельный poll завершается быстро и не держит Cloudflare
 * connection открытым дольше Proxy Read Timeout.
 *
 * Общий лимит держим ниже Apps Script runtime 6 минут.
 */
function pollSeoReportResult_(
  requestId,
  payload
) {
  const id =
    String(requestId || '')
      .trim();

  if (!id) {
    throw makeError_(
      'система приняла асинхронный запуск без request_id.',
      'ASYNC_REQUEST_ID_MISSING'
    );
  }

  const statusWebhookUrl =
    getRequiredProperty_(
      SETTINGS.REPORT_STATUS_WEBHOOK_PROPERTY
    );

  const startedAtMs =
    Date.now();

  /**
   * Оставляем запас относительно 6-минутного лимита Apps Script.
   */
  const maxWaitMs =
    4.5 * 60 * 1000;

  const pollIntervalMs =
    4000;

  while (
    Date.now() - startedAtMs <
      maxWaitMs
  ) {
    Utilities.sleep(
      pollIntervalMs
    );

    const url =
      statusWebhookUrl +
      '?request_id=' +
      encodeURIComponent(id);

    const response =
      UrlFetchApp.fetch(
        url,
        {
          method: 'get',
          muteHttpExceptions: true
        }
      );

    const statusCode =
      response
        .getResponseCode();

    const body =
      parseN8nResponse_(
        response
      );

    const jobStatus =
      String(
        body.job_status ||
        ''
      )
        .trim()
        .toLowerCase();

    if (
      jobStatus === 'running' ||
      String(body.status || '').toLowerCase() === 'accepted'
    ) {
      continue;
    }

    if (
      jobStatus === 'done' ||
      ['success', 'empty', 'error'].includes(
        String(body.status || '')
          .trim()
          .toLowerCase()
      )
    ) {
      return normalizeN8nReportResponse_(
        body,
        statusCode,
        payload
      );
    }

    throw makeError_(
      body.message ||
        'система вернула неизвестный async status.',
      body.error_code ||
        'ASYNC_STATUS_INVALID'
    );
  }

  throw makeError_(
    'Формирование SEO-отчёта продолжается слишком долго. Система может завершить его позже; проверьте execution по request_id.',
    'ASYNC_STATUS_TIMEOUT'
  );
}

function extractGoogleDocId_(url) {
  const text = String(url || '').trim();

  const match =
    /\/document\/d\/([A-Za-z0-9_-]+)/i
      .exec(text);

  return match
    ? match[1]
    : '';
}

function buildSeoLineChartBlob_(title, metricLabel, rows, fieldName, reverseAxis = false) {
  const builder = Charts.newDataTable()
    .addColumn(Charts.ColumnType.STRING, 'Период')
    .addColumn(Charts.ColumnType.NUMBER, metricLabel);
  let validCount = 0;
  for (const [index, row] of (Array.isArray(rows) ? rows : []).entries()) {
    if (!row) continue;
    const raw = row[fieldName];
    const number = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    const value = Number.isFinite(number) ? number : null;
    const from = String(row.period_from || '').trim();
    const to = String(row.period_to || '').trim();
    const label = from && to ? `${from}\n${to}` : (from || to || `Период ${index + 1}`);
    builder.addRow([label, value]);
    if (value !== null) validCount += 1;
  }
  // Нули остаются реальными точками; один замер ещё не показывает динамику.
  if (validCount < 2) return null;
  let chart = Charts.newLineChart().setDataTable(builder.build())
    .setTitle(title).setDimensions(900, 420)
    .setLegendPosition(Charts.Position.NONE)
    .setOption('pointSize', 4).setOption('interpolateNulls', false);
  if (reverseAxis) chart = chart.setOption('vAxis.direction', -1);
  return chart.build().getAs('image/png');
}

// Metrica metrics keep their own units; unavailable windows remain chart gaps.
function buildMetricaHistoryCharts_(history) {
  const metrics = [
    ['visits', 'Визиты', 'Визитов', 1],
    ['users', 'Посетители', 'Посетителей', 1],
    ['pageviews', 'Просмотры', 'Просмотров', 1],
    ['bounce_rate', 'Отказы', 'Отказы, %', 100],
    ['page_depth', 'Глубина просмотра', 'Страниц за визит', 1],
    ['avg_visit_duration_seconds', 'Время на сайте', 'Секунд', 1]
  ];
  const charts = [];
  for (const [key, title, unit, scale] of metrics) {
    const rows = (Array.isArray(history) ? history : []).map(row => {
      const raw = row && row[key];
      const number = typeof raw === 'number' ? raw : NaN;
      const available = row && row.has_data === true && Number.isFinite(number) &&
        number >= 0 && (key !== 'bounce_rate' || number <= 1);
      return {
        period_from: row && row.period_from,
        period_to: row && row.period_to,
        value: available ? number * scale : null
      };
    });
    const blob = buildSeoLineChartBlob_(
      `${title} Яндекс Метрики - динамика`, unit, rows, 'value'
    );
    if (blob) charts.push({ title: `${title}: динамика Яндекс Метрики`, blob });
  }
  return charts;
}

function buildTopvisorChartBlob_(
  rows
) {
  const builder =
    Charts
      .newDataTable()
      .addColumn(
        Charts.ColumnType.STRING,
        'Диапазон'
      )
      .addColumn(
        Charts.ColumnType.NUMBER,
        'Начало периода'
      )
      .addColumn(
        Charts.ColumnType.NUMBER,
        'Конец периода'
      );

  let rowCount = 0;

  for (
    const row of (
      Array.isArray(rows)
        ? rows
        : []
    )
  ) {
    const rawFrom =
      row
        ? row.from
        : null;

    const rawTo =
      row
        ? row.to
        : null;

    const hasRawFrom =
      rawFrom !== null &&
      rawFrom !== undefined &&
      rawFrom !== '';

    const hasRawTo =
      rawTo !== null &&
      rawTo !== undefined &&
      rawTo !== '';

    const from =
      hasRawFrom
        ? Number(rawFrom)
        : null;

    const to =
      hasRawTo
        ? Number(rawTo)
        : null;

    const hasFrom =
      Number.isFinite(
        from
      );

    const hasTo =
      Number.isFinite(
        to
      );

    if (
      !hasFrom &&
      !hasTo
    ) {
      continue;
    }

    builder.addRow([
      String(
        row.label ||
        `Диапазон ${rowCount + 1}`
      ),

      hasFrom
        ? from
        : null,

      hasTo
        ? to
        : null
    ]);

    rowCount += 1;
  }

  if (!rowCount) {
    return null;
  }

  return Charts
    .newColumnChart()
    .setDataTable(
      builder.build()
    )
    .setTitle(
      'Количество запросов в пределах TOP N'
    )
    .setDimensions(
      900,
      420
    )
    .setLegendPosition(
      Charts.Position.BOTTOM
    )
    .build()
    .getAs(
      'image/png'
    );
}

function findSummaryChartInsertIndex_(
  body
) {
  if (!body) {
    return -1;
  }

  const childCount =
    body.getNumChildren();

  let headingIndex =
    -1;

  for (
    let index = 0;
    index < childCount;
    index += 1
  ) {
    const child =
      body.getChild(
        index
      );

    if (
      child.getType() !==
      DocumentApp.ElementType.PARAGRAPH
    ) {
      continue;
    }

    const text =
      String(
        child
          .asParagraph()
          .getText() ||
        ''
      ).trim();

    if (
      text ===
      'Сводные показатели'
    ) {
      headingIndex =
        index;
      break;
    }
  }

  if (
    headingIndex < 0
  ) {
    return -1;
  }

  for (
    let index =
      headingIndex + 1;
    index <
      body.getNumChildren();
    index += 1
  ) {
    const child =
      body.getChild(
        index
      );

    if (
      child.getType() ===
      DocumentApp.ElementType.TABLE
    ) {
      return index + 1;
    }

    /**
     * Если до таблицы уже начался следующий
     * смысловой блок, anchor считается сломанным.
     */
    if (
      child.getType() ===
      DocumentApp.ElementType.PARAGRAPH
    ) {
      const text =
        String(
          child
            .asParagraph()
            .getText() ||
          ''
        ).trim();

      if (
        text === 'ИИ-анализ' ||
        text === 'Ожидаем от клиента' ||
        text === 'Выполненные работы'
      ) {
        break;
      }
    }
  }

  return -1;
}

function appendFinalReportCharts_(
  result
) {
  const data =
    result &&
    result.chartData &&
    typeof result.chartData ===
      'object'
      ? result.chartData
      : null;

  if (
    !data ||
    data.has_data !== true
  ) {
    return {
      ok: true,
      inserted: 0,
      skipped: true
    };
  }

  const documentId =
    extractGoogleDocId_(
      result.resultUrl
    );

  if (!documentId) {
    throw makeError_(
      'Не удалось определить Google Doc итогового отчёта для вставки графиков.',
      'FINAL_REPORT_CHART_DOCUMENT_ID_MISSING'
    );
  }

  const document =
    DocumentApp.openById(
      documentId
    );

  const body =
    document.getBody();

  const insertIndex =
    findSummaryChartInsertIndex_(
      body
    );

  if (
    insertIndex < 0
  ) {
    document.saveAndClose();

    throw makeError_(
      'Не удалось найти таблицу «Сводные показатели» для вставки графиков.',
      'FINAL_REPORT_CHART_ANCHOR_MISSING'
    );
  }

  const charts = [];

  const history =
    Array.isArray(
      data.gsc_history
    )
      ? data.gsc_history
      : [];

  const clicksBlob =
    buildSeoLineChartBlob_(
      'Клики Google Search Console — динамика',
      'Клики',
      history,
      'clicks'
    );

  if (clicksBlob) {
    charts.push({
      title:
        'Динамика кликов Google Search Console',
      blob:
        clicksBlob
    });
  }

  const impressionsBlob =
    buildSeoLineChartBlob_(
      'Показы Google Search Console — динамика',
      'Показы',
      history,
      'impressions'
    );

  if (impressionsBlob) {
    charts.push({
      title:
        'Динамика показов Google Search Console',
      blob:
        impressionsBlob
    });
  }

  const positionBlob =
    buildSeoLineChartBlob_(
      'Средняя позиция Google Search Console — динамика',
      'Средняя позиция',
      history,
      'position',
      true
    );

  if (positionBlob) {
    charts.push({
      title:
        'Динамика средней позиции Google Search Console',
      blob:
        positionBlob
    });
  }

  charts.push(...buildMetricaHistoryCharts_(data.metrica_history));

  const topvisorAvailable =
    data.positions_top &&
    data.positions_top.available ===
      true;

  const topvisorRows =
    topvisorAvailable &&
    Array.isArray(
      data.positions_top.rows
    )
      ? data.positions_top.rows
      : [];

  const topvisorBlob =
    topvisorAvailable
      ? buildTopvisorChartBlob_(
          topvisorRows
        )
      : null;

  if (topvisorBlob) {
    charts.push({
      title:
        'Динамика позиций Topvisor',
      blob:
        topvisorBlob
    });
  }

  if (!charts.length) {
    document.saveAndClose();

    return {
      ok: true,
      inserted: 0,
      skipped: true
    };
  }

  let childIndex =
    insertIndex;

  /**
   * Вставляем графики сразу после таблицы
   * «Сводные показатели».
   *
   * Отдельный раздел «Графики» не создаём.
   */
  for (const item of charts) {
    const titleParagraph =
      body.insertParagraph(
        childIndex,
        item.title
      );

    titleParagraph
      .editAsText()
      .setBold(
        true
      );

    childIndex += 1;

    const imageParagraph =
      body.insertParagraph(
        childIndex,
        ''
      );

    const image =
      imageParagraph
        .appendInlineImage(
          item.blob
        );

    image
      .setWidth(
        620
      )
      .setHeight(
        289
      );

    childIndex += 1;

    body.insertParagraph(
      childIndex,
      ''
    );

    childIndex += 1;
  }

  document.saveAndClose();

  return {
    ok: true,
    inserted:
      charts.length,
    skipped:
      false
  };
}

/**
 * Проверка связи с n8n.
 */
function testN8nConnection() {
  try {
    const result =
      getTopvisorProjects();


    SpreadsheetApp
      .getActiveSpreadsheet()
      .toast(
        `Связь с системой работает. Проектов: ${result.count}`,
        SETTINGS.PANEL_TITLE,
        5
      );

  } catch (error) {

    SpreadsheetApp
      .getActiveSpreadsheet()
      .toast(
        error.message,
        'Ошибка',
        7
      );
  }
}

function resolveHistoryProjectName_(payload, result) {
  const source = payload && typeof payload === 'object'
    ? payload
    : {};
  const output = result && typeof result === 'object'
    ? result
    : {};

  // Выход n8n важнее подписи выбранного пользователем источника.
  // Для дочернего отчёта projectName приходит из module_results.
  const candidates = [
    output.projectName,
    output.project_name,
    source.selected_project_name,
    source.profile_name,
    String(source.report_type || '').trim() === 'traffic'
      ? (source.traffic_provider === 'metrica'
        ? `Яндекс Метрика ${source.metrica_counter_id}`
        : source.gsc_property)
      : null
  ];

  for (const candidate of candidates) {
    const name = String(candidate || '').trim();
    if (name) return name;
  }

  // Не подменяем имя техническим tv1:id / profile:id.
  return '';
}

/**
 * Записывает запуск
 * в История отчётов.
 */
function appendReportHistory_({
  startedAt,
  payload,
  result,
  error
}) {
  const lock = LockService.getDocumentLock();

  try {
    if (!lock) {
      throw new Error('Недоступна блокировка документа для истории отчётов.');
    }
    lock.waitLock(30000);

    const selectedIds = payload.report_type === 'positions' && payload.position_configuration_ids;
    const sheet = getHistorySheet_(Boolean(selectedIds));
    const finishedAt = new Date();
    const seconds = Math.round(
      ((finishedAt.getTime() - startedAt.getTime()) / 1000) * 100
    ) / 100;

    const status = error
      ? 'error'
      : (result && result.status ? result.status : 'unknown');

    const message = error
      ? String(error.message || error)
      : String(result && result.message || '');

    const warnings = !error && result && Array.isArray(result.warnings)
      ? result.warnings.join(' | ')
      : '';

    const resultUrl = !error && result
      ? String(result.resultUrl || '')
      : '';

    const executionId = !error && result
      ? String(result.executionId || '')
      : '';

    const errorCode = error
      ? String(error.errorCode || 'REQUEST_FAILED')
      : String(result && result.errorCode || '');

    const selectedMonth = String(
      result && result.selectedMonth || payload.month || ''
    );
    const periodFrom = String(
      result && result.periodFrom || payload.period_from || ''
    );
    const periodTo = String(
      result && result.periodTo || payload.period_to || ''
    );

    const hasCalendarPeriod = Boolean(periodFrom && periodTo);
    const period =
      payload.report_type === 'tasks' && !hasCalendarPeriod
        ? selectedMonth
        : [periodFrom, periodTo].filter(Boolean).join(' → ');
    const projectName = resolveHistoryProjectName_(payload, result);

    const fields = {
      started_at: startedAt,
      finished_at: finishedAt,
      execution_id: executionId,
      report_type: payload.report_type || '',
      project_key: reportHistoryKeyFromPayload_(payload),
      period,
      status,
      message,
      warnings,
      error_code: errorCode,
      result_url: resultUrl,
      sec: seconds,
      // A Weekly project name comes from the source spreadsheet title.
      project_name: payload.report_type === 'weekly' && projectName.startsWith('=')
        ? "'" + projectName
        : projectName
    };
    if (selectedIds) fields.position_configuration_ids = JSON.stringify(selectedIds);

    // Запись по именам заголовков, а не по номеру колонки.
    // Если существующий лист уже расширяли, порядок не ломается.
    const headers = sheet.getRange(
      1, 1, 1, sheet.getLastColumn()
    ).getDisplayValues()[0].map(value =>
      String(value || '').trim().toLowerCase()
    );

    const required = Object.keys(fields);
    const missing = required.filter(name => !headers.includes(name));
    if (missing.length) {
      throw new Error(
        'Схема истории отчётов неполная: ' + missing.join(', ')
      );
    }

    const row = headers.map(name =>
      Object.prototype.hasOwnProperty.call(fields, name)
        ? fields[name]
        : ''
    );
    // Вставляем именно новую строку после заголовка, а не сортируем
    // старую историю по смешанным типам (Date/текст).
    sheet.insertRowsBefore(2, 1);
    sheet.getRange(2, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();

    return { ok: true };
  } catch (historyError) {
    console.error(
      'Не удалось записать историю отчётов:',
      historyError && historyError.stack
        ? historyError.stack
        : historyError
    );
    return {
      ok: false,
      message: historyError && historyError.message
        ? historyError.message
        : String(historyError)
    };
  } finally {
    try {
      if (lock && lock.hasLock()) lock.releaseLock();
    } catch (releaseError) {
      console.error('Не удалось освободить lock истории отчётов:', releaseError);
    }
  }
}


/**
 * Новые записи сверху.
 */
function sortReportHistoryNewestFirst_(
  sheet
) {
  const historySheet =
    sheet ||
    getHistorySheet_();


  const lastRow =
    historySheet
      .getLastRow();


  if (
    lastRow <= 2
  ) {
    return;
  }


  const lastColumn =
    historySheet
      .getLastColumn();


  historySheet
    .getRange(
      2,
      1,
      lastRow - 1,
      lastColumn
    )
    .sort({
      column:
        1,

      ascending:
        false
    });
}


/**
 * Ручная сортировка истории.
 */
function sortReportHistoryNow() {
  sortReportHistoryNewestFirst_(
    getHistorySheet_()
  );
}


/**
 * Создаёт лист истории.
 */
function getHistorySheet_(includePositionConfigurations = false) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(SETTINGS.HISTORY_SHEET_NAME);

  const expectedHeaders = [
    'started_at',
    'finished_at',
    'execution_id',
    'report_type',
    'project_key',
    'period',
    'status',
    'message',
    'warnings',
    'error_code',
    'result_url',
    'sec',
    'project_name'
  ];

  if (!sheet) {
    sheet = spreadsheet.insertSheet(SETTINGS.HISTORY_SHEET_NAME);
    sheet.appendRow(includePositionConfigurations
      ? [...expectedHeaders, 'position_configuration_ids']
      : expectedHeaders);
    sheet.setFrozenRows(1);
    return sheet;
  }

  // Старую миграцию duration_ms -> sec сохраняем.
  migrateHistoryDurationToSeconds_(sheet);

  const lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) {
    throw new Error('У существующего листа истории нет строки заголовков.');
  }

  const headers = sheet.getRange(
    1, 1, 1, lastColumn
  ).getDisplayValues()[0].map(value =>
    String(value || '').trim().toLowerCase()
  );

  const missingBase = expectedHeaders
    .filter(name => name !== 'project_name' && !headers.includes(name));
  if (missingBase.length) {
    throw new Error(
      'Неподдерживаемая схема листа истории. Не найдены поля: ' +
      missingBase.join(', ')
    );
  }

  // Optional columns are appended after existing data, including manual notes.
  const optionalHeaders = includePositionConfigurations
    ? ['project_name', 'position_configuration_ids']
    : ['project_name'];
  let column = lastColumn;
  for (const header of optionalHeaders.filter(name => !headers.includes(name))) {
    column += 1;
    if (column > sheet.getMaxColumns()) {
      sheet.insertColumnAfter(sheet.getMaxColumns());
    }
    sheet.getRange(1, column).setValue(header);
  }

  sheet.setFrozenRows(1);
  return sheet;
}



function normalizeGscPropertyForPanel_(value) {
  const raw = String(value || '').trim();

  if (!raw) {
    return '';
  }

  if (raw.toLowerCase().startsWith('sc-domain:')) {
    const domain = raw.slice('sc-domain:'.length).trim().toLowerCase();

    if (!domain || /\s/.test(domain) || domain.includes('/') || domain.includes(':') || !domain.includes('.')) {
      throw makeError_(
        'Некорректно указан доменный ресурс Google Search Console.',
        'GSC_PROPERTY_INVALID'
      );
    }

    return `sc-domain:${domain}`;
  }

  if (!/^https?:\/\/\S+$/i.test(raw)) {
    throw makeError_(
      'Ресурс GSC должен быть доменным ресурсом sc-domain:<domain> либо корректным ресурсом с префиксом URL',
      'GSC_PROPERTY_INVALID'
    );
  }

  return raw;
}

function normalizeGscPropertySafe_(value) {
  const raw = String(value || '').trim();

  if (!raw) {
    return '';
  }

  try {
    return normalizeGscPropertyForPanel_(raw);
  } catch (error) {
    return raw;
  }
}

function normalizeTrafficHistoryKeySafe_(value) {
  const raw = String(value || '').trim();

  if (!raw.toLowerCase().startsWith('gsc:')) {
    return raw;
  }

  const rawProperty = raw.slice('gsc:'.length).trim();

  if (!rawProperty) {
    return raw;
  }

  return `gsc:${normalizeGscPropertySafe_(rawProperty)}`;
}

function getSeoProjectProfiles() {
  const webhookUrl = getRequiredProperty_(SETTINGS.PROFILES_WEBHOOK_PROPERTY);
  const response = UrlFetchApp.fetch(webhookUrl, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ action: 'list' }),
    muteHttpExceptions: true
  });
  const result = parseN8nResponse_(response);

  if (result.ok === false || !Array.isArray(result.profiles)) {
    throw makeError_(
      result.message || 'Не удалось получить профили проектов.',
      result.error_code || result.errorCode || 'PROFILE_LIST_ERROR'
    );
  }

  return {
    count: result.profiles.length,
    profiles: result.profiles
  };
}

function requestSeoProjectProfile_(action, profileData) {
  const data =
    profileData &&
    typeof profileData === 'object'
      ? profileData
      : {};

  const webhookUrl =
    getRequiredProperty_(
      SETTINGS.PROFILES_WEBHOOK_PROPERTY
    );

  const payload = {
    action:
      String(action || '').trim(),

    profile_id:
      String(data.profile_id || '').trim(),

    profile_name:
      String(data.profile_name || '').trim(),

    topvisor_project_key:
      String(
        data.topvisor_project_key || ''
      ).trim(),

    topvisor_project_name:
      String(
        data.topvisor_project_name || ''
      ).trim(),

    topvisor_project_url:
      String(
        data.topvisor_project_url || ''
      ).trim(),

    gsc_property:
      String(data.gsc_property || '').trim(),

    task_sheet_url:
      String(data.task_sheet_url || '').trim(),

    is_active:
      data.is_active !== false
  };

  if (Object.prototype.hasOwnProperty.call(data, 'traffic_provider') ||
      Object.prototype.hasOwnProperty.call(data, 'metrica_counter_id')) {
    const source = trafficSourceForRequest_(data);
    payload.traffic_provider = source.provider;
    payload.metrica_counter_id = source.counterId;
    payload.gsc_property = source.gscProperty;
  }

  const response =
    UrlFetchApp.fetch(
      webhookUrl,
      {
        method: 'post',
        contentType: 'application/json',
        payload:
          JSON.stringify(payload),
        muteHttpExceptions: true
      }
    );

  const result =
    parseN8nResponse_(response);

  if (result.ok === false) {
    throw makeError_(
      result.message ||
        'Не удалось выполнить действие с профилем проекта.',
      result.error_code ||
        result.errorCode ||
        'PROFILE_ACTION_ERROR'
    );
  }

  return result;
}

function createSeoProjectProfile(profileData) {
  const data =
    profileData &&
    typeof profileData === 'object'
      ? {
          ...profileData,
          profile_id: ''
        }
      : {
          profile_id: ''
        };

  const result =
    requestSeoProjectProfile_(
      'create',
      data
    );

  if (!result.profile) {
    throw makeError_(
      'n8n не вернул созданный профиль.',
      'PROFILE_CREATE_ERROR'
    );
  }

  return result;
}

function updateSeoProjectProfile(profileData) {
  const data =
    profileData &&
    typeof profileData === 'object'
      ? profileData
      : {};

  if (
    !String(data.profile_id || '').trim()
  ) {
    throw makeError_(
      'Не выбран профиль для обновления.',
      'PROFILE_ID_REQUIRED'
    );
  }

  const result =
    requestSeoProjectProfile_(
      'update',
      data
    );

  if (!result.profile) {
    throw makeError_(
      'n8n не вернул обновлённый профиль.',
      'PROFILE_UPDATE_ERROR'
    );
  }

  return result;
}

function deleteSeoProjectProfile(profileId) {
  const id =
    String(profileId || '').trim();

  if (!id) {
    throw makeError_(
      'Не выбран профиль для удаления.',
      'PROFILE_ID_REQUIRED'
    );
  }

  return requestSeoProjectProfile_(
    'delete',
    {
      profile_id: id
    }
  );
}

function getGscProperties() {
  const webhookUrl = getRequiredProperty_(SETTINGS.GSC_PROPERTIES_WEBHOOK_PROPERTY);
  const response = UrlFetchApp.fetch(webhookUrl, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({}),
    muteHttpExceptions: true
  });
  const result = parseN8nResponse_(response);

  if (result.ok === false || !Array.isArray(result.properties)) {
    throw makeError_(
      result.message || 'Не удалось получить каталог Google Search Console.',
      result.error_code || result.errorCode || 'GSC_CATALOG_ERROR'
    );
  }

  const properties = result.properties.map(item => ({
    siteProperty: normalizeGscPropertySafe_(item.site_property),
    propertyType: String(item.property_type || '').trim(),
    permissionLevel: String(item.permission_level || '').trim(),
    displayName: String(item.display_name || item.site_property || '').trim()
  })).filter(item => item.siteProperty);

  return { count: properties.length, properties };
}

function reportHistoryKeyFromPayload_(payload) {
  const type = String(
    payload && payload.report_type || ''
  )
    .trim()
    .toLowerCase();

  if (type === 'traffic') {
    if (payload && payload.traffic_provider === 'metrica') {
      const counterId = normalizeMetricaCounterId_(payload.metrica_counter_id);
      return counterId ? `metrica:${counterId}` : '';
    }
    const property = normalizeGscPropertyForPanel_(
      payload && payload.gsc_property
    );

    return property
      ? `gsc:${property}`
      : '';
  }

  if (type === 'weekly') {
    const taskUrl = String(payload && payload.task_sheet_url || '').trim();
    const sheetId = weeklyTrackerSheetId_(taskUrl);
    return sheetId ? `weekly:tracker:${sheetId}` : 'weekly:tracker';
  }

  if (type === 'tasks') {
    const profileId = String(
      payload && payload.profile_id || ''
    ).trim();

    if (profileId) {
      return `profile:${profileId}`;
    }

    const projectKey = String(
      payload && payload.project_key || ''
    ).trim();

    if (projectKey) {
      return `final:${projectKey}`;
    }

    if (payload && payload.traffic_provider === 'metrica') {
      const counterId = normalizeMetricaCounterId_(payload.metrica_counter_id);
      if (counterId) return `final:metrica:${counterId}`;
    }

    const rawProperty = String(
      payload && payload.traffic_provider !== 'metrica' && payload.gsc_property || ''
    ).trim();

    if (rawProperty) {
      const property = normalizeGscPropertyForPanel_(rawProperty);

      if (property) {
        return `final:gsc:${property}`;
      }
    }

    const taskUrl = String(
      payload && payload.task_sheet_url || ''
    ).trim();

    const sheetMatch =
      /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/i
        .exec(taskUrl);

    if (sheetMatch) {
      return `final:tracker:${sheetMatch[1]}`;
    }

    return 'final:tasks';
  }

  return String(
    payload && payload.project_key || ''
  ).trim();
}

function migrateHistoryDurationToSeconds_(
  sheet
) {
  const lastColumn =
    sheet.getLastColumn();

  if (
    lastColumn < 1
  ) {
    return;
  }


  const headers =
    sheet
      .getRange(
        1,
        1,
        1,
        lastColumn
      )
      .getDisplayValues()[0]
      .map(
        value =>
          String(value || '')
            .trim()
            .toLowerCase()
      );


  const durationMsIndex =
    headers.indexOf(
      'duration_ms'
    );

  if (
    durationMsIndex < 0
  ) {
    return;
  }


  const column =
    durationMsIndex + 1;

  const lastRow =
    sheet.getLastRow();


  if (
    lastRow > 1
  ) {
    const range =
      sheet.getRange(
        2,
        column,
        lastRow - 1,
        1
      );


    const values =
      range
        .getValues()
        .map(([value]) => {
          if (
            value === '' ||
            value === null
          ) {
            return [''];
          }

          const number =
            Number(value);

          if (
            !Number.isFinite(number)
          ) {
            return [value];
          }

          return [
            Math.round(
              (number / 1000) * 100
            ) / 100
          ];
        });


    range
      .setValues(
        values
      )
      .setNumberFormat(
        '0.00'
      );
  }


  sheet
    .getRange(
      1,
      column
    )
    .setValue(
      'sec'
    );
}


/**
 * Получает обязательный
 * Script Property.
 */
function getRequiredProperty_(
  name
) {
  const value =
    PropertiesService
      .getScriptProperties()
      .getProperty(
        name
      );


  if (
    !value
  ) {
    throw makeError_(
      `Не настроено свойство Apps Script: ${name}`,
      'SCRIPT_PROPERTY_MISSING'
    );
  }


  return value;
}


/**
 * Разбор ответа n8n.
 */
function parseN8nResponse_(
  response
) {
  const statusCode =
    response
      .getResponseCode();


  const rawBody =
    response
      .getContentText();


  let body = {};


  try {
    body =
      rawBody
        ? JSON.parse(
            rawBody
          )
        : {};

  } catch (
    error
  ) {

    if (
      statusCode >= 200 &&
      statusCode < 300
    ) {
      throw makeError_(
        rawBody
          ? 'Система вернула некорректный JSON.'
          : 'Система вернула пустой ответ.',

        'N8N_INVALID_JSON'
      );
    }


    body = {
      message:
        rawBody
    };
  }


  if (
    !body ||
    typeof body !==
      'object' ||
    Array.isArray(
      body
    )
  ) {
    if (
      statusCode >= 200 &&
      statusCode < 300
    ) {
      throw makeError_(
        'Система вернула JSON неизвестного формата.',
        'N8N_INVALID_JSON'
      );
    }


    body = {
      message:
        String(
          body ||
          ''
        )
    };
  }


  if (
    statusCode < 200 ||
    statusCode >= 300
  ) {
    throw makeError_(
      body.message ||
        body.error ||
        `n8n вернул HTTP ${statusCode}`,

      body.error_code ||
        body.errorCode ||
        `HTTP_${statusCode}`
    );
  }


  return body;
}

function panelSafeChartError_(error) {
  return humanizeUserText_(
    error && error.message
      ? error.message
      : String(
          error ||
          'неизвестная ошибка визуализации'
        )
  );
}

/**
 * Error с техническим errorCode.
 */
function makeError_(
  message,
  errorCode
) {
  const error =
    new Error(
      humanizeUserText_(
        message ||
        'Неизвестная ошибка.'
      )
    );


  error.errorCode =
    errorCode ||
    'UNKNOWN_ERROR';


  return error;
}
