export function buildCompositeSummary(ctx, { positionsSelected, positionsHasData }, formatDateRu) {
  const unavailable = '—';
  const usesMetrica = ctx.traffic?.traffic_provider === 'metrica' || ctx.metrica?.source_provided === true;
  const fields = usesMetrica
    ? ['visits', 'users', 'pageviews', 'bounce_rate', 'page_depth', 'avg_visit_duration_seconds']
    : ['clicks', 'impressions', 'ctr', 'position'];

  function numeric(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function fmt(value, digits = 0) {
    return value === null ? unavailable : value.toLocaleString('ru-RU', {
      maximumFractionDigits: digits,
      minimumFractionDigits: digits
    });
  }

  function signed(value, digits = 0, suffix = '') {
    return (value > 0 ? '+' : '') + fmt(value, digits) + suffix;
  }

  function roundForDisplay(value, digits) {
    if (value === null) return null;
    return Number(value.toFixed(digits));
  }

  function tone(value) {
    if (value === null || value === 0) return null;
    return value > 0 ? 'improvement' : 'regression';
  }

  function volumeChange(absolute, percent) {
    const absoluteValue = numeric(absolute);
    const percentValue = roundForDisplay(numeric(percent), 2);
    const direction = tone(absoluteValue ?? percentValue);
    const parts = [];
    if (absoluteValue !== null) {
      parts.push(signed(absoluteValue, Number.isInteger(absoluteValue) ? 0 : 2));
    }
    if (percentValue !== null) parts.push(signed(percentValue, 2, '%'));
    const label = direction === 'improvement' ? 'рост'
      : direction === 'regression' ? 'снижение' : 'без изменения';
    return [parts.length ? parts.join(' / ') + ' (' + label + ')' : unavailable, direction];
  }

  function directionalChange(raw, digits, positive, negative, suffix = '', showSign = false) {
    const value = roundForDisplay(numeric(raw), digits);
    const direction = tone(value);
    if (value === null) return [unavailable, null];
    if (value === 0) return ['без изменения', null];
    const label = direction === 'improvement' ? positive : negative;
    const text = showSign ? signed(value, digits, suffix) + ' (' + label + ')'
      : label + ' на ' + fmt(Math.abs(value), digits) + suffix;
    return [text, direction];
  }

  function metric(period, field) {
    if (period?.has_data === false) return null;
    const value = numeric(period?.[field]);
    return field === 'position' && value <= 0 ? null : value;
  }

  function dated(period) {
    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    return isoDay.test(period?.period_from) && isoDay.test(period?.period_to) &&
      period.period_from <= period.period_to;
  }

  const source = (usesMetrica ? ctx.metrica : ctx.gsc) || {};
  const trafficSelected = source.source_provided === true || ctx.traffic?.source_provided === true;
  const trafficPeriods = ctx.period?.source_periods?.traffic || {};
  const summary = source.summary || {};
  const change = summary.change || {};
  const history = trafficSelected && Array.isArray(source.period_history) ? source.period_history : [];

  const bySpan = new Map();
  const key = period => period.period_from + '/' + period.period_to;
  const dateOrder = (a, b) => a.period_from.localeCompare(b.period_from) ||
    a.period_to.localeCompare(b.period_to);

  for (const period of history) {
    if (!dated(period)) continue;
    const slot = key(period);
    const existing = bySpan.get(slot);
    if (!existing || (!fields.some(field => metric(existing, field) !== null) &&
                      fields.some(field => metric(period, field) !== null))) {
      bySpan.set(slot, period);
    }
  }

  const historyColumns = [...bySpan.values()].sort(dateOrder).slice(-5);
  const columns = new Map(historyColumns.map(period => [key(period), period]));

  function useSummaryPeriod(role, from, to, metrics) {
    const selected = { period_from: from, period_to: to };
    // Older contexts already carry the dates for the calendar periods in history.
    const span = dated(selected) && (usesMetrica || metrics || bySpan.has(key(selected))) ? selected
      : history.find(period => dated(period) && (period.role === role ||
        (role === 'current' && !period.role && period.relative_index === 0)));
    if (!span) return;
    const slot = key(span);
    columns.set(slot, { ...(metrics || bySpan.get(slot)), period_from: span.period_from,
      period_to: span.period_to, role });
  }

  // Keep the five-period history window, plus either selected comparison
  // operand if it falls outside that window or was fetched independently.
  if (trafficSelected) {
    useSummaryPeriod('current', trafficPeriods.period_from, trafficPeriods.period_to, summary.current);
    useSummaryPeriod('comparison', trafficPeriods.comparison_from, trafficPeriods.comparison_to, summary.previous);
  }
  const periods = [...columns.values()].sort(dateOrder);

  const tableData = [];
  const tableDeltaTones = [];

  function addRow(label, values, [text, direction]) {
    tableData.push([label, ...values, text]);
    tableDeltaTones.push(direction);
  }

  if (periods.length) {
    addRow('Показатель', periods.map(period => {
      const prefix = period.role === 'comparison' ? 'Сравнение\n'
        : period.role === 'current' ? 'Текущий период\n' : '';
      return prefix + formatDateRu(period.period_from) + '\n' + formatDateRu(period.period_to);
    }), ['Динамика', null]);

    if (usesMetrica) {
      const availableChange = field => metric(summary.current, field) !== null &&
        metric(summary.previous, field) !== null;
      for (const [label, field] of [
        ['Визиты Яндекс Метрика', 'visits'],
        ['Посетители Яндекс Метрика', 'users'],
        ['Просмотры Яндекс Метрика', 'pageviews']
      ]) {
        addRow(label, periods.map(period => fmt(metric(period, field))),
          availableChange(field) ? volumeChange(change[field], change[field + '_percent']) : [unavailable, null]);
      }
      const bounceCells = periods.map(period => {
        const value = metric(period, 'bounce_rate');
        return value === null ? unavailable : fmt(value * 100, 2) + '%';
      });
      const bounceChange = directionalChange(availableChange('bounce_rate') ? change.bounce_rate_pp : null,
        2, 'рост', 'снижение', ' п.п.', true);
      if (bounceChange[1]) bounceChange[1] = bounceChange[1] === 'improvement' ? 'regression' : 'improvement';
      addRow('Доля отказов Яндекс Метрика', bounceCells, bounceChange);
      addRow('Глубина просмотра Яндекс Метрика (стр./визит)',
        periods.map(period => fmt(metric(period, 'page_depth'), 2)),
        directionalChange(availableChange('page_depth') ? change.page_depth : null, 2, 'рост', 'снижение', ' стр./визит', true));
      addRow('Средняя длительность визита Яндекс Метрика (с)',
        periods.map(period => fmt(metric(period, 'avg_visit_duration_seconds'), 2)),
        directionalChange(availableChange('avg_visit_duration_seconds') ? change.avg_visit_duration_seconds : null,
          2, 'рост', 'снижение', ' с', true));
    } else {
      const counts = [
        ['Клики Google Search Console', 'clicks'],
        ['Показы Google Search Console', 'impressions']
      ];
      for (const [label, field] of counts) {
        addRow(label, periods.map(period => fmt(metric(period, field))),
          volumeChange(change[field], change[field + '_percent']));
      }
      const ctrCells = periods.map(period => {
        const value = metric(period, 'ctr');
        return value === null ? unavailable : fmt(value * 100, 2) + '%';
      });
      addRow('Кликабельность (CTR)', ctrCells, directionalChange(change.ctr_pp, 2, 'рост', 'снижение', ' п.п.', true));

      // The normalizer defines position change as previous minus current.
      const positionChange = metric(summary.current, 'position') !== null &&
        metric(summary.previous, 'position') !== null ? change.position : null;
      addRow('Средняя позиция Google Search Console', periods.map(period => fmt(metric(period, 'position'), 2)),
        directionalChange(positionChange, 2, 'улучшение', 'ухудшение', ' позиции'));
    }
  }

  if (positionsSelected) {
    if (!periods.length) addRow('Показатель', ['Начало периода', 'Конец периода'], ['Динамика', null]);
    const aggregate = ctx.positions?.aggregate || {};
    const positionPeriod = ctx.period?.source_periods?.positions || {};
    const dates = positionPeriod.period_from && positionPeriod.period_to
      ? ' (' + formatDateRu(positionPeriod.period_from) + ' → ' + formatDateRu(positionPeriod.period_to) + ')'
      : '';
    const currentColumn = periods.findIndex(period => period.role === 'current');
    const names = [
      ['TOP 1–3', 'top_1_3'],
      ['TOP 1–10', 'top_1_10'],
      ['TOP 1–30', 'top_1_30'],
      ['TOP 100', 'top_100']
    ];
    for (const [label, field] of names) {
      const from = positionsHasData ? numeric(aggregate.from?.[field]) : null;
      const to = positionsHasData ? numeric(aggregate.to?.[field]) : null;
      const values = periods.length
        ? periods.map((_period, index) => index === currentColumn && positionsHasData
          ? fmt(from) + ' → ' + fmt(to) : unavailable)
        : [fmt(from), fmt(to)];
      const description = periods.length ? 'сумма по регионам, начало → конец' : 'сумма по регионам';
      addRow('Topvisor ' + label + ' (' + description + ')' + dates, values,
        directionalChange(positionsHasData ? aggregate.change?.[field] : null, 0, 'рост', 'снижение'));
    }
  }

  return { tableData, tableDeltaTones };
}
