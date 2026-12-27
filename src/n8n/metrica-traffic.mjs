// Pure Reporting API boundary. No tokens, transport, storage writes or clock defaults.
const METRICA_METRICS = Object.freeze([
  ['visits', 'ym:s:visits'], ['users', 'ym:s:users'], ['pageviews', 'ym:s:pageviews'],
  ['bounce_rate', 'ym:s:bounceRate'], ['page_depth', 'ym:s:pageDepth'],
  ['avg_visit_duration_seconds', 'ym:s:avgVisitDurationSeconds']
]);
const METRICA_ATTRIBUTION = 'cross_device_last_significant';
const METRICA_FILTER = `ym:s:${METRICA_ATTRIBUTION}TrafficSource=='organic'`;
const METRICA_DAY_MS = 86400000;

function metricaFail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function metricaDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return null;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

function metricaWindow(from, to) {
  const start = metricaDate(from), end = metricaDate(to);
  if (start === null || end === null || start > end || (end - start) / METRICA_DAY_MS >= 366) {
    metricaFail('TRAFFIC_PERIOD_INVALID', 'Период Метрики должен содержать от 1 до 366 календарных дней.');
  }
  return { period_from: from, period_to: to, day_count: (end - start) / METRICA_DAY_MS + 1 };
}

function metricaMonth(month, offset = 0) {
  if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) {
    metricaFail('TRAFFIC_MONTH_INVALID', 'Укажите отчётный месяц в формате YYYY-MM.');
  }
  const [year, number] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, number - 1 + offset, 1));
  const end = new Date(Date.UTC(year, number + offset, 0));
  if (start.getUTCFullYear() < 1000 || end.getUTCFullYear() > 9999) metricaFail('TRAFFIC_MONTH_RANGE_INVALID', 'История выходит за границы календаря.');
  return metricaWindow(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
}

function metricaPeriods(input) {
  const mode = input.traffic_period_mode || 'calendar';
  if (!['explicit', 'calendar'].includes(mode)) metricaFail('TRAFFIC_PERIOD_MODE_INVALID', 'Неизвестный режим периода трафика.');
  let current, previous, history;
  if (mode === 'explicit' || input.current_period_from) {
    current = metricaWindow(input.current_period_from ?? input.traffic_period_from, input.current_period_to ?? input.traffic_period_to);
    previous = metricaWindow(input.previous_period_from ?? input.traffic_comparison_from, input.previous_period_to ?? input.traffic_comparison_to);
    if (mode === 'explicit' && (typeof input.traffic_reporting_month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(input.traffic_reporting_month))) {
      metricaFail('TRAFFIC_REPORTING_MONTH_INVALID', 'Укажите отчётный месяц для хранения отчёта.');
    }
    let raw = input.history_periods ?? input.traffic_history_periods ?? input.traffic_history_periods_json ?? [];
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (_) { metricaFail('TRAFFIC_HISTORY_PERIODS_INVALID', 'История должна быть массивом периодов.'); }
    }
    if (!Array.isArray(raw) || raw.length > (input.history_periods ? 121 : 120)) metricaFail('TRAFFIC_HISTORY_PERIODS_INVALID', 'История должна содержать до 120 периодов.');
    history = raw.map(period => {
      if (!period || typeof period !== 'object' || Array.isArray(period)) metricaFail('TRAFFIC_HISTORY_PERIODS_INVALID', 'Каждый период истории должен быть объектом.');
      if (period.label !== undefined && (typeof period.label !== 'string' || period.label.length > 120 || /[\x00-\x1f\x7f]/.test(period.label))) {
        metricaFail('TRAFFIC_HISTORY_LABEL_INVALID', 'Некорректная подпись периода истории.');
      }
      return { ...metricaWindow(period.period_from ?? period.from, period.period_to ?? period.to),
        role: period.role, ...(period.label !== undefined ? { label: period.label } : {}) };
    });
    // A normalized plan includes an independently selected comparison operand.
    // Remove it before validating history, retaining its operator label.
    history = history.filter(period => {
      if (input.history_periods && period.role === 'comparison' && period.period_from === previous.period_from && period.period_to === previous.period_to) {
        if (period.label !== undefined) previous = { ...previous, label: period.label };
        return false;
      }
      return true;
    });
  } else {
    const count = input.traffic_months_count ?? 1;
    if (!/^[1-9]\d*$/.test(String(count)) || Number(count) > 120) metricaFail('TRAFFIC_MONTHS_COUNT_INVALID', 'История должна содержать от 1 до 120 месяцев.');
    current = metricaMonth(input.traffic_month);
    previous = input.traffic_comparison_month ? metricaMonth(input.traffic_comparison_month) : metricaMonth(input.traffic_month, -1);
    history = Array.from({ length: Number(count) }, (_, index) => metricaMonth(input.traffic_month, index + 1 - Number(count)));
  }
  if (previous.period_to >= current.period_from) metricaFail('TRAFFIC_COMPARISON_NOT_EARLIER', 'Период сравнения должен закончиться до начала текущего периода.');
  const key = period => period.period_from + '/' + period.period_to;
  const unique = new Map();
  for (const period of [...history, current]) {
    const old = unique.get(key(period));
    if (old?.label && period.label && old.label !== period.label) metricaFail('TRAFFIC_HISTORY_LABEL_CONFLICT', 'У одного периода истории разные подписи.');
    unique.set(key(period), { ...period, ...(old?.label ? { label: old.label } : {}) });
  }
  history = [...unique.values()].sort((a, b) => a.period_from.localeCompare(b.period_from));
  if (history.length > 120 || history.some((period, index) => period.period_to > current.period_to || (index > 0 && history[index - 1].period_to >= period.period_from))) {
    metricaFail('TRAFFIC_HISTORY_ORDER_INVALID', 'Периоды истории должны идти по времени без пересечений.');
  }
  if (!unique.has(key(previous))) history.push(previous);
  history.sort((a, b) => a.period_from.localeCompare(b.period_from) || a.period_to.localeCompare(b.period_to));
  history = history.map(period => ({ ...period, role: key(period) === key(current) ? 'current' : key(period) === key(previous) ? 'comparison' : 'history' }));
  return { mode, current, previous, history };
}

export function planMetricaRequests(input = {}) {
  if (input.traffic_provider && input.traffic_provider !== 'metrica') metricaFail('TRAFFIC_PROVIDER_INVALID', 'Ожидался источник Яндекс Метрика.');
  const counter = input.metrica_counter_id;
  if (typeof counter !== 'string' || !/^[1-9]\d*$/.test(counter)) metricaFail('METRICA_COUNTER_INVALID', 'Укажите положительный числовой идентификатор счётчика Метрики.');
  const periods = metricaPeriods(input);
  const context = {
    report_type: 'traffic', traffic_provider: 'metrica', metrica_counter_id: counter,
    project_key: 'metrica:' + counter,
    project_name: typeof input.project_name === 'string' && input.project_name.trim() ? input.project_name.trim() : 'Яндекс Метрика ' + counter,
    project_url: typeof input.project_url === 'string' ? input.project_url.trim() : '',
    traffic_period_mode: periods.mode,
    traffic_reporting_month: input.traffic_reporting_month || periods.current.period_to.slice(0, 7),
    current_period_from: periods.current.period_from, current_period_to: periods.current.period_to, current_period_days: periods.current.day_count,
    previous_period_from: periods.previous.period_from, previous_period_to: periods.previous.period_to, previous_period_days: periods.previous.day_count,
    history_periods: periods.history,
    warnings: Array.isArray(input.warnings) ? input.warnings.filter(value => typeof value === 'string') : []
  };
  const requests = [];
  for (const period of periods.history) {
    const kinds = period.role === 'history' ? ['summary'] : ['summary', 'daily', 'engines'];
    for (const kind of kinds) {
      const query = { ids: counter, date1: period.period_from, date2: period.period_to,
        metrics: METRICA_METRICS.map(([, id]) => id).join(','), filters: METRICA_FILTER,
        attribution: METRICA_ATTRIBUTION, lang: 'ru', accuracy: 'full', limit: 100000, offset: 1 };
      if (kind !== 'summary') {
        query.dimensions = kind === 'daily' ? 'ym:s:date' : `ym:s:${METRICA_ATTRIBUTION}SourceEngine`;
        query.sort = kind === 'daily' ? 'ym:s:date' : '-ym:s:visits';
        if (kind === 'engines') query.include_undefined = true;
      }
      requests.push({ request_id: `${kind}:${period.period_from}:${period.period_to}`, kind,
        period_from: period.period_from, period_to: period.period_to, roles: [period.role],
        method: 'GET', url: 'https://api-metrika.yandex.net/stat/v1/data', query });
    }
  }
  return { ...context, context, requests };
}

function metricaNumber(value) {
  if ((typeof value !== 'number' && typeof value !== 'string') || value === '' || (typeof value === 'string' && !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function metricaMetricRow(values, ids) {
  const mapped = {};
  for (let index = 0; index < METRICA_METRICS.length; index++) {
    const [key, id] = METRICA_METRICS[index];
    const position = Array.isArray(ids) ? ids.indexOf(id) : index;
    const number = metricaNumber(position < 0 ? null : values?.[position]);
    if (number === null || (key === 'bounce_rate' && number > 100)) return null;
    mapped[key] = key === 'bounce_rate' ? number / 100 : number;
  }
  return { has_data: true, ...mapped };
}

function metricaUnavailable() {
  return { has_data: false, ...Object.fromEntries(METRICA_METRICS.map(([key]) => [key, null])) };
}

function metricaChanges(current, previous) {
  const changes = {};
  for (const [key] of METRICA_METRICS) {
    changes[key] = current.has_data && previous.has_data ? current[key] - previous[key] : null;
    changes[key + '_percent'] = changes[key] !== null && previous[key] !== 0 ? changes[key] / previous[key] * 100 : null;
  }
  changes.bounce_rate_pp = changes.bounce_rate === null ? null : changes.bounce_rate * 100;
  return changes;
}

export function normalizeMetricaTraffic(input, responses = [], metadata = {}) {
  const plan = Array.isArray(input?.requests) && input.context ? input : planMetricaRequests(input);
  const context = plan.context;
  const warnings = [...context.warnings];
  const counterTimezone = typeof metadata.counter?.time_zone_name === 'string' && metadata.counter.time_zone_name.trim()
    ? metadata.counter.time_zone_name.trim() : typeof metadata.counter_timezone === 'string' && metadata.counter_timezone.trim() ? metadata.counter_timezone.trim() : null;
  if (!counterTimezone) warnings.push('Метрика: часовой пояс счётчика не подтверждён. Даты запрошены без переопределения часового пояса счётчика.');
  const normalizedResponses = Array.isArray(responses) ? responses : Object.entries(responses).map(([request_id, body]) => ({ request_id, body }));
  const responseMetadata = [];
  const coverage = [];
  const outcomes = new Map();
  for (const request of plan.requests) {
    const pages = normalizedResponses.filter(response => response?.request_id === request.request_id);
    let summary = metricaUnavailable();
    const rows = [];
    let state = 'missing', malformed = false, failed = false, failureState = '', totalRows = null, rawRows = 0, rounded = false, bytime = false;
    for (const page of pages) {
      const body = page.body ?? page.response ?? page;
      const status = Number(page.statusCode ?? page.status ?? 200);
      if (page.error || body?.error || (Array.isArray(body?.errors) ? body.errors.length > 0 : body?.errors) || !Number.isFinite(status) || status < 200 || status >= 300) {
        state = status === 401 || status === 403 ? 'authorization_error' : 'api_error';
        if (failureState !== 'authorization_error') failureState = state;
        failed = true;
        continue;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) { malformed = true; continue; }
      const ids = body.query?.metrics;
      const facts = { request_id: request.request_id, endpoint: request.kind === 'daily' && Array.isArray(body.time_intervals) ? 'bytime' : 'data' };
      for (const field of ['sampled', 'sample_share', 'sample_size', 'sample_space', 'data_lag', 'total_rows', 'total_rows_rounded', 'contains_sensitive_data']) {
        if (Object.hasOwn(body, field)) facts[field] = body[field];
      }
      responseMetadata.push(facts);
      if (body.sampled === true || (typeof body.sample_share === 'number' && body.sample_share < 1)) warnings.push('Метрика: выборка содержит семплированные данные (' + request.request_id + ').');
      if (body.data_lag > 0) warnings.push('Метрика сообщает о задержке обновления данных (' + request.request_id + ').');
      if (body.total_rows_rounded === true) warnings.push('Метрика: число строк округлено, полнота детализации не подтверждена (' + request.request_id + ').');
      rounded ||= body.total_rows_rounded === true;
      if (body.contains_sensitive_data === true) warnings.push('Метрика: возможны ограничения чувствительных данных (' + request.request_id + ').');
      if (request.kind === 'summary') {
        if (!Array.isArray(body.totals)) { malformed = true; continue; }
        if (body.totals.length === 0 && Array.isArray(body.data) && body.data.length === 0) { state = 'empty'; continue; }
        const measured = metricaMetricRow(body.totals, ids);
        if (!measured) { malformed = true; continue; }
        if (summary.has_data && METRICA_METRICS.some(([key]) => summary[key] !== measured[key])) {
          malformed = true;
          continue;
        }
        summary = measured;
        state = 'available';
        continue;
      }
      if (!Array.isArray(body.data)) { malformed = true; continue; }
      const count = metricaNumber(body.total_rows);
      if (count !== null) totalRows = Math.max(totalRows ?? 0, count);
      rawRows += body.data.length;
      if (request.kind === 'daily' && Array.isArray(body.time_intervals)) {
        bytime = true;
        const series = body.data[0]?.metrics;
        for (let index = 0; index < body.time_intervals.length; index++) {
          const date = body.time_intervals[index]?.[0];
          const measured = metricaMetricRow(series?.map(metric => metric?.[index]), ids);
          if (!measured || metricaDate(date) === null || date < request.period_from || date > request.period_to) { malformed = true; continue; }
          rows.push({ date, ...measured });
        }
      } else {
        for (const row of body.data) {
          const dimension = row?.dimensions?.[0];
          const label = String(dimension?.name ?? dimension?.id ?? '').trim();
          const measured = metricaMetricRow(row?.metrics, ids);
          if (!measured || !label || (request.kind === 'daily' && (metricaDate(label) === null || label < request.period_from || label > request.period_to))) { malformed = true; continue; }
          rows.push({ [request.kind === 'daily' ? 'date' : 'engine']: label,
            ...(request.kind === 'engines' && dimension.id !== undefined ? { engine_id: String(dimension.id) } : {}), ...measured });
        }
      }
      state = 'available';
    }
    const uniqueRows = new Map();
    for (const row of rows) {
      const key = request.kind === 'daily' ? row.date : row.engine_id ?? row.engine;
      const existing = uniqueRows.get(key);
      if (existing && METRICA_METRICS.some(([metric]) => existing[metric] !== row[metric])) malformed = true;
      else if (!existing) uniqueRows.set(key, row);
    }
    rows.splice(0, rows.length, ...uniqueRows.values());
    if (request.kind === 'daily') rows.sort((a, b) => a.date.localeCompare(b.date));
    const detailRowCount = bytime ? rawRows : rows.length;
    if (totalRows !== null && totalRows > detailRowCount) warnings.push('Метрика: получена неполная детализация (' + request.request_id + ').');
    if (failed || malformed) {
      if (request.kind === 'summary') summary = metricaUnavailable();
      state = failed ? failureState : 'malformed';
    }
    if (state !== 'available') warnings.push(`Метрика: ${request.request_id} - ${state === 'empty' ? 'нет итоговых данных' : state === 'authorization_error' ? 'нет доступа к счётчику' : state === 'api_error' ? 'ошибка API' : state === 'malformed' ? 'некорректный ответ API' : 'ответ не получен'}.`);
    coverage.push({ request_id: request.request_id, status: state,
      returned_rows: request.kind === 'summary' ? null : rows.length, total_rows: totalRows,
      detail_complete: request.kind === 'summary' || totalRows === null ? null : !failed && !malformed && !rounded && detailRowCount >= totalRows });
    outcomes.set(request.request_id, { summary, rows, state });
  }
  const outcome = (kind, from, to) => outcomes.get(`${kind}:${from}:${to}`);
  const currentResult = outcome('summary', context.current_period_from, context.current_period_to);
  const previousResult = outcome('summary', context.previous_period_from, context.previous_period_to);
  const current = currentResult.summary, previous = previousResult.summary;
  const dailyCurrent = outcome('daily', context.current_period_from, context.current_period_to)?.rows || [];
  const dailyPrevious = outcome('daily', context.previous_period_from, context.previous_period_to)?.rows || [];
  const periodHistory = context.history_periods.map(period => ({ ...period, ...outcome('summary', period.period_from, period.period_to).summary }));
  const change = metricaChanges(current, previous);
  const previousAdjusted = previous.has_data ? previous.visits / context.previous_period_days * context.current_period_days : null;
  const adjustedChange = current.has_data && previousAdjusted !== null ? current.visits - previousAdjusted : null;
  return {
    ...context,
    ...(typeof metadata.counter?.name === 'string' && metadata.counter.name.trim() ? { project_name: metadata.counter.name.trim() } : {}),
    ...(typeof metadata.counter?.site2?.site === 'string' && metadata.counter.site2.site.trim() ? { project_url: metadata.counter.site2.site.trim() } : {}),
    summary: { current, previous, change }, period_history: periodHistory,
    status: current.has_data ? 'success' : currentResult.state === 'empty' ? 'empty' : 'error',
    metrica_available: current.has_data || currentResult.state === 'empty',
    metrica_status: currentResult.state,
    ...(currentResult.state === 'authorization_error' ? { error_code: 'METRICA_AUTHORIZATION_ERROR' }
      : !current.has_data && currentResult.state !== 'empty' ? { error_code: 'METRICA_API_UNAVAILABLE' } : {}),
    traffic_comparison: {
      fact: { current_visits: current.visits, previous_visits: previous.visits, change: change.visits, change_percent: change.visits_percent },
      adjusted_by_days: { previous_visits_adjusted: previousAdjusted, change: adjustedChange,
        change_percent: adjustedChange !== null && previousAdjusted !== 0 ? adjustedChange / previousAdjusted * 100 : null }
    },
    daily: dailyCurrent, daily_current: dailyCurrent, daily_previous: dailyPrevious,
    search_engines_current: outcome('engines', context.current_period_from, context.current_period_to)?.rows || [],
    search_engines_previous: outcome('engines', context.previous_period_from, context.previous_period_to)?.rows || [],
    warnings: [...new Set(warnings)],
    source_metadata: {
      provider: 'metrica', counter_id: context.metrica_counter_id, attribution: METRICA_ATTRIBUTION,
      filter: METRICA_FILTER, metric_ids: METRICA_METRICS.map(([, id]) => id),
      counter_timezone: counterTimezone,
      totals_source: 'Reporting API totals per requested window', requests: responseMetadata, coverage
    }
  };
}

const METRICA_LABELS = Object.freeze({ visits: 'Визиты', users: 'Посетители', pageviews: 'Просмотры',
  bounce_rate: 'Отказы', page_depth: 'Глубина просмотра', avg_visit_duration_seconds: 'Время на сайте, сек.' });

export function buildMetricaWorkbook(traffic, runtime = {}) {
  const value = number => number === null || number === undefined ? '' : number;
  const dates = period => `${period.period_from} - ${period.period_to}`;
  const current = traffic.summary.current, previous = traffic.summary.previous, change = traffic.summary.change;
  const summary = [
    ['Яндекс Метрика - органический поиск'], ['Проект', traffic.project_name], ['Счётчик', traffic.metrica_counter_id],
    ['Текущий период', `${traffic.current_period_from} - ${traffic.current_period_to}`, traffic.current_period_days],
    ['Период сравнения', `${traffic.previous_period_from} - ${traffic.previous_period_to}`, traffic.previous_period_days],
    ['Модель атрибуции', traffic.source_metadata.attribution],
    ['Показатель', 'Текущий период', 'Период сравнения', 'Изменение', 'Изменение, %'],
    ...METRICA_METRICS.map(([key]) => [METRICA_LABELS[key], value(current[key]), value(previous[key]),
      value(key === 'bounce_rate' ? change.bounce_rate_pp : change[key]), value(change[key + '_percent'])]),
    ['Визиты с учётом длины периода', value(current.visits), value(traffic.traffic_comparison.adjusted_by_days.previous_visits_adjusted),
      value(traffic.traffic_comparison.adjusted_by_days.change), value(traffic.traffic_comparison.adjusted_by_days.change_percent)],
    [], ['Замечания'], ...(traffic.warnings.length ? traffic.warnings.map(warning => [warning]) : [['Нет дополнительных замечаний']])
  ];
  const history = [['Показатель', ...traffic.period_history.map(period => dates(period) + (period.label ? '\n' + period.label : ''))],
    ...METRICA_METRICS.map(([key]) => [METRICA_LABELS[key], ...traffic.period_history.map(period => value(period[key]))])];
  const detailHeader = ['Дата', ...METRICA_METRICS.map(([key]) => METRICA_LABELS[key])];
  const daily = [detailHeader, ...traffic.daily_current.map(row => [row.date, ...METRICA_METRICS.map(([key]) => value(row[key]))])];
  const engines = [['Период', 'Поисковая система', ...METRICA_METRICS.map(([key]) => METRICA_LABELS[key])],
    ...[['Текущий', traffic.search_engines_current], ['Сравнение', traffic.search_engines_previous]].flatMap(([label, rows]) => rows.map(row => [label, row.engine, ...METRICA_METRICS.map(([key]) => value(row[key]))]))];
  const explanations = [['Пояснение', 'Методика'],
    ['Источник', 'Яндекс Метрика Reporting API, визиты из органического поиска.'],
    ['Посетители', 'Уникальные посетители за каждое окно взяты из итогов API. Посетители по дням и поисковым системам не суммируются.'],
    ['Отказы', 'В исходном API проценты; в отчёте доля с процентным форматом. Абсолютное изменение указано в процентных пунктах. Снижение считается улучшением.'],
    ['Время на сайте', 'Среднее время визита в секундах.'],
    ['Сравнение по дням', 'Только визиты: визиты периода сравнения / число дней сравнения * число дней текущего периода. Исходные итоги сохранены.'],
    ['Недоступные значения', 'Пустая ячейка означает отсутствие доступного значения; измеренный ноль сохраняется числом 0.'],
    ['История', 'Каждая колонка представляет отдельный выбранный период. Период сравнения включён независимо от глубины истории.'],
    ['Полнота', 'Запрошена точность full. Семплирование и неполнота отражаются в замечаниях, если API сообщил о них.'],
    ['Цвет изменений', 'Зелёный фон - улучшение, красный - ухудшение. Для отказов улучшение означает снижение; для остальных показателей - рост. Нулевое изменение не окрашено.']];
  const tabs = [['Итоги', summary, 'metrica_summary'], ['История трафика', history, 'metrica_history'],
    ['По дням', daily, 'metrica_daily'], ['Поисковые системы', engines, 'metrica_engines'], ['Пояснение по отчету', explanations, 'metrica_explanation']];
  const sheetSpecs = tabs.map(([title, rows, type], index) => ({ title, type,
    sheet_id: runtime.sheets?.find(sheet => sheet.properties?.title === title)?.properties?.sheetId ?? index,
    row_count: rows.length, column_count: Math.max(...rows.map(row => row.length)),
    grid_properties: { rowCount: Math.max(100, rows.length), columnCount: Math.max(8, ...rows.map(row => row.length)) } }));
  const requests = [];
  const color = { header: { red: 0.87, green: 0.91, blue: 0.96 }, good: { red: 0.1, green: 0.45, blue: 0.2 }, bad: { red: 0.7, green: 0.15, blue: 0.15 },
    goodFill: { red: 0.85, green: 0.94, blue: 0.87 }, badFill: { red: 0.99, green: 0.86, blue: 0.86 } };
  function repeat(spec, r1, r2, c1, c2, format) {
    requests.push({ repeatCell: { range: { sheetId: spec.sheet_id, startRowIndex: r1, endRowIndex: r2, startColumnIndex: c1, endColumnIndex: c2 },
      cell: { userEnteredFormat: format }, fields: 'userEnteredFormat' } });
  }
  function number(spec, r1, r2, c1, c2, type, pattern) { if (r2 > r1) repeat(spec, r1, r2, c1, c2, { numberFormat: { type, pattern } }); }
  for (const spec of sheetSpecs) {
    requests.push({ updateSheetProperties: { properties: { sheetId: spec.sheet_id, gridProperties: { frozenRowCount: spec.type === 'metrica_summary' ? 7 : 1 } }, fields: 'gridProperties.frozenRowCount' } });
    requests.push({ updateDimensionProperties: { range: { sheetId: spec.sheet_id, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 300 }, fields: 'pixelSize' } });
    repeat(spec, spec.type === 'metrica_summary' ? 6 : 0, spec.type === 'metrica_summary' ? 7 : 1, 0, spec.column_count, { textFormat: { bold: true }, backgroundColor: color.header, wrapStrategy: 'WRAP' });
    if (spec.type === 'metrica_summary') {
      METRICA_METRICS.forEach(([key], index) => {
        const row = index + 7;
        const pattern = key === 'bounce_rate' ? '0.00%' : key === 'page_depth' || key === 'avg_visit_duration_seconds' ? '0.00' : '#,##0';
        number(spec, row, row + 1, 1, 3, key === 'bounce_rate' ? 'PERCENT' : 'NUMBER', pattern);
        number(spec, row, row + 1, 3, 4, 'NUMBER', key === 'bounce_rate' ? '+0.00" п.п.";-0.00" п.п.";0.00" п.п."' : '+0.00;-0.00;0.00');
        number(spec, row, row + 1, 4, 5, 'NUMBER', '+0.00"%";-0.00"%";0.00"%"');
        for (const [type, good] of [['NUMBER_GREATER', key !== 'bounce_rate'], ['NUMBER_LESS', key === 'bounce_rate']]) {
          requests.push({ addConditionalFormatRule: { index: 0, rule: {
            ranges: [{ sheetId: spec.sheet_id, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 3, endColumnIndex: 5 }],
            booleanRule: { condition: { type, values: [{ userEnteredValue: '0' }] },
              format: { backgroundColor: good ? color.goodFill : color.badFill, textFormat: { foregroundColor: good ? color.good : color.bad } } }
          } } });
        }
      });
      number(spec, 13, 14, 1, 4, 'NUMBER', '0.00');
      number(spec, 13, 14, 4, 5, 'NUMBER', '+0.00"%";-0.00"%";0.00"%"');
    } else if (spec.type === 'metrica_history') {
      METRICA_METRICS.forEach(([key], index) => number(spec, index + 1, index + 2, 1, spec.column_count, key === 'bounce_rate' ? 'PERCENT' : 'NUMBER', key === 'bounce_rate' ? '0.00%' : index > 3 ? '0.00' : '#,##0'));
    } else if (spec.type === 'metrica_daily' || spec.type === 'metrica_engines') {
      const start = spec.type === 'metrica_daily' ? 1 : 2;
      number(spec, 1, spec.row_count, start, start + 3, 'NUMBER', '#,##0');
      number(spec, 1, spec.row_count, start + 3, start + 4, 'PERCENT', '0.00%');
      number(spec, 1, spec.row_count, start + 4, start + 6, 'NUMBER', '0.00');
    }
  }
  const spreadsheetTitle = `${traffic.project_name} - Метрика - ${traffic.current_period_from} - ${traffic.current_period_to}`;
  return { ...traffic, spreadsheet_title: spreadsheetTitle, sheet_specs: sheetSpecs,
    spreadsheet_id: runtime.spreadsheet_id || runtime.spreadsheetId || '',
    spreadsheet_url: runtime.spreadsheet_url || runtime.spreadsheetUrl || '',
    create_body: { properties: { title: spreadsheetTitle }, sheets: sheetSpecs.map(spec => ({ properties: { sheetId: spec.sheet_id, title: spec.title, gridProperties: spec.grid_properties } })) },
    write_body: { valueInputOption: 'RAW', data: tabs.map(([title, rows]) => ({ range: `'${title.replaceAll("'", "''")}'!A1`, majorDimension: 'ROWS', values: rows })) },
    format_body: { requests }
  };
}

export function buildMetricaTrafficResponse(traffic, workbook = {}, runtime = {}) {
  const spreadsheetId = String(workbook.spreadsheet_id || workbook.spreadsheetId || runtime.spreadsheet_id || '').trim();
  if (!spreadsheetId) metricaFail('TRAFFIC_SPREADSHEET_ID_MISSING', 'Метрика: не найден spreadsheet_id финального отчёта.');
  const warnings = [...new Set([...(traffic.warnings || []), ...(runtime.warnings || [])].filter(value => typeof value === 'string' && value))];
  const status = traffic.status || (traffic.summary.current.has_data ? 'success' : 'empty');
  const analysisContext = Object.fromEntries(['traffic_provider', 'metrica_counter_id', 'project_key', 'project_name', 'project_url',
    'current_period_from', 'current_period_to', 'current_period_days', 'previous_period_from', 'previous_period_to', 'previous_period_days',
    'summary', 'traffic_comparison', 'period_history', 'source_metadata'].map(key => [key, traffic[key]]));
  Object.assign(analysisContext, { status, warnings, daily: traffic.daily_current.slice(0, 366),
    search_engines_current: traffic.search_engines_current.slice(0, 25), search_engines_previous: traffic.search_engines_previous.slice(0, 25) });
  const storage = runtime.storage || runtime;
  const reportUrl = workbook.spreadsheet_url || workbook.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  return { report_type: 'traffic', stage: 'traffic_report_created', status,
    message: status === 'success' ? 'Отчёт по органическому трафику Яндекс Метрики сформирован.' : status === 'error' ? 'Отчёт создан, но итоговые данные Яндекс Метрики недоступны.' : 'Отчёт создан, но за выбранный период Метрика не вернула итоговые данные.',
    traffic_provider: 'metrica', metrica_counter_id: traffic.metrica_counter_id,
    project_key: traffic.project_key, project_name: traffic.project_name, project_url: traffic.project_url,
    period_from: traffic.current_period_from, period_to: traffic.current_period_to,
    ...Object.fromEntries(['current_period_from', 'current_period_to', 'current_period_days', 'previous_period_from', 'previous_period_to', 'previous_period_days', 'traffic_period_mode', 'traffic_reporting_month', 'traffic_comparison', 'period_history'].map(key => [key, traffic[key]])),
    ...(traffic.error_code ? { error_code: traffic.error_code } : {}),
    has_warnings: warnings.length > 0, warnings, analysis_context: analysisContext,
    module_ai_enabled: runtime.run_module_ai === true,
    module_ai_status: runtime.module_ai_status || (runtime.run_module_ai === true ? 'unavailable' : 'skipped'),
    module_ai_sheet_status: runtime.module_ai_sheet_status || (runtime.run_module_ai === true ? 'unknown' : 'skipped'),
    source_provided: true,
    ...(runtime.execution_id !== undefined ? { execution_id: runtime.execution_id } : {}),
    spreadsheet_id: spreadsheetId, report_url: reportUrl, result_url: reportUrl,
    storage_root_folder_id: storage.root_folder_id || storage.storage_root_folder_id || null,
    storage_month_folder: storage.month_folder_name || storage.storage_month_folder || '',
    storage_month_folder_id: storage.month_folder_id || storage.storage_month_folder_id || null,
    storage_project_folder: storage.project_folder_name || storage.storage_project_folder || '',
    storage_project_folder_id: storage.project_folder_id || storage.storage_project_folder_id || null
  };
}
