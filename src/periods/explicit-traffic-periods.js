'use strict';

// Candidate opt-in transport contract, not an automatic working-cycle policy.
// Every boundary and the reporting month comes from the caller. Calendar mode
// is handled by the existing product code and receives no new defaults here.
const EXPLICIT_TRAFFIC_PERIODS_VERSION = 'explicit-traffic-periods/1';
// Resource cap for the provisional path: the unchanged normalizer expands a
// daily row per date. This limit does not select any billing-cycle recurrence.
const MAX_WINDOW_DAYS = 366;
const REQUEST_FIELDS = Object.freeze([
  'traffic_period_mode', 'traffic_period_from', 'traffic_period_to',
  'traffic_comparison_from', 'traffic_comparison_to',
  'traffic_history_periods', 'traffic_reporting_month'
]);

function isOptIn(input) {
  const mode = input.traffic_period_mode;
  return mode !== undefined && mode !== null && mode !== '' && mode !== 'calendar';
}

function dateValue(value) {
  if (typeof value !== 'string') return null;
  const raw = value;
  const m = /^([1-9]\d{3})-(0[1-9]|1[0-2])-(\d{2})$/.exec(raw);
  if (!m) return null;
  const [year, month, day] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { value: raw, time: date.getTime() };
}

function normalize(input) {
  const fail = (code, message) => ({ ok: false, code, message });
  const mode = input.traffic_period_mode;
  if (mode === undefined || mode === null || mode === '' || mode === 'calendar') return { ok: true, explicit: false };
  if (mode !== 'explicit') return fail('TRAFFIC_PERIOD_MODE_INVALID', 'Неизвестный режим периодов GSC.');

  function window(from, to, prefix) {
    if (from === undefined || from === null || from === '' || to === undefined || to === null || to === '') {
      return fail(prefix + '_REQUIRED', 'Укажите обе даты периода GSC.');
    }
    const start = dateValue(from), end = dateValue(to);
    if (!start || !end) return fail(prefix + '_FORMAT_INVALID', 'Даты GSC должны существовать в календаре и иметь формат YYYY-MM-DD.');
    if (start.value > end.value) return fail(prefix + '_RANGE_INVALID', 'Начало периода GSC позже окончания.');
    const days = (end.time - start.time) / 86400000 + 1;
    if (days > MAX_WINDOW_DAYS) return fail(prefix + '_TOO_LONG', 'Один явно заданный период GSC не может превышать 366 дней.');
    return { ok: true, from: start.value, to: end.value, days };
  }

  const current = window(input.traffic_period_from, input.traffic_period_to, 'TRAFFIC_PERIOD');
  if (!current.ok) return current;
  const previous = window(input.traffic_comparison_from, input.traffic_comparison_to, 'TRAFFIC_COMPARISON');
  if (!previous.ok) return previous;
  if (previous.to >= current.from) return fail('TRAFFIC_COMPARISON_NOT_EARLIER', 'Период сравнения GSC должен завершаться до начала текущего периода.');

  const month = input.traffic_reporting_month;
  if (month === undefined || month === null || month === '') return fail('TRAFFIC_REPORTING_MONTH_REQUIRED', 'Укажите отчётный месяц для явно заданных периодов GSC.');
  if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) {
    return fail('TRAFFIC_REPORTING_MONTH_INVALID', 'Отчётный месяц должен иметь формат YYYY-MM.');
  }

  let raw = input.traffic_history_periods;
  if (raw === undefined && input.traffic_history_periods_json !== undefined) {
    try { raw = JSON.parse(input.traffic_history_periods_json); }
    catch (_) { return fail('TRAFFIC_HISTORY_PERIODS_INVALID', 'История GSC должна быть JSON-массивом явно заданных периодов.'); }
  }
  if (raw === undefined || raw === null || raw === '') return fail('TRAFFIC_HISTORY_PERIODS_REQUIRED', 'Задайте все периоды истории GSC, включая текущий.');
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 120) return fail('TRAFFIC_HISTORY_PERIODS_INVALID', 'История GSC должна содержать от 1 до 120 периодов.');
  const history = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('TRAFFIC_HISTORY_PERIODS_INVALID', 'Каждый период истории GSC должен содержать from и to.');
    const period = window(item.from, item.to, 'TRAFFIC_HISTORY_PERIOD');
    if (!period.ok) return period;
    if (period.to > current.to || (history.length && history[history.length - 1].to >= period.from)) {
      return fail('TRAFFIC_HISTORY_ORDER_INVALID', 'Периоды истории GSC должны идти по времени без пересечений.');
    }
    if (item.label !== undefined && (typeof item.label !== 'string' || item.label.length > 120 || /[\u0000-\u001f\u007f]/.test(item.label))) {
      return fail('TRAFFIC_HISTORY_LABEL_INVALID', 'Подпись периода GSC должна быть строкой до 120 символов без управляющих знаков.');
    }
    history.push({ from: period.from, to: period.to, days: period.days,
      ...(item.label !== undefined ? { label: item.label } : {}) });
  }
  const last = history[history.length - 1];
  if (last.from !== current.from || last.to !== current.to) {
    return fail('TRAFFIC_HISTORY_CURRENT_REQUIRED', 'Последним периодом истории GSC должен быть явно заданный текущий период.');
  }

  const historyPeriods = history.map((period, index) => ({
    relative_index: index + 1 - history.length,
    role: index === history.length - 1 ? 'current'
      : period.from === previous.from && period.to === previous.to ? 'comparison' : 'history',
    month: null,
    period_from: period.from,
    period_to: period.to,
    day_count: period.days,
    ...(period.label !== undefined ? { label: period.label } : {})
  }));
  return { ok: true, explicit: true, current, previous, fields: {
    traffic_period_mode: 'explicit',
    traffic_period_from: current.from, traffic_period_to: current.to,
    traffic_comparison_from: previous.from, traffic_comparison_to: previous.to,
    traffic_history_periods: history.map(({ days, ...period }) => period),
    traffic_reporting_month: month,
    traffic_month: null, traffic_comparison_month: null, traffic_months_count: history.length,
    current_period_from: current.from, current_period_to: current.to, current_period_days: current.days,
    previous_period_from: previous.from, previous_period_to: previous.to, previous_period_days: previous.days,
    history_periods: historyPeriods,
    gsc_period_model: EXPLICIT_TRAFFIC_PERIODS_VERSION
  } };
}

module.exports = { EXPLICIT_TRAFFIC_PERIODS_VERSION, MAX_WINDOW_DAYS, REQUEST_FIELDS, isOptIn, dateValue, normalize };
