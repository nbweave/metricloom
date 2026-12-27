const positionsGscSpecs = [
  ['summary_current', 'current', null, 1],
  ['summary_previous', 'previous', null, 1],
  ['queries_current', 'current', 'query', 1000],
  ['queries_previous', 'previous', 'query', 1000],
  ['pages_current', 'current', 'page', 1000],
  ['pages_previous', 'previous', 'page', 1000],
  ['devices_current', 'current', 'device', 20],
  ['countries_current', 'current', 'country', 250]
];

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function oneJson(node) {
  const items = node.all();
  return items.length === 1 && record(items[0].json) ? items[0].json : null;
}

function exactProperty(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const raw = value.trim();
  if (raw.length > 2048) return null;
  if (/^sc-domain:/i.test(raw)) {
    const domain = raw.slice('sc-domain:'.length).trim().toLowerCase();
    return /^[^\s.%\\/:@?#]+(?:\.[^\s.%\\/:@?#]+)+$/.test(domain) ? `sc-domain:${domain}` : null;
  }
  const prefix = /^https?:\/\/(\[[\da-f:.]+\]|[^/\\\s%:@?#]+)(?::(\d{1,5}))?(?:\/[^\s\\?#]*)?$/i.exec(raw);
  return prefix && (!prefix[2] || Number(prefix[2]) <= 65535) ? raw : null;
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

function selection(serialized) {
  const value = JSON.parse(serialized);
  if (!positionsGscPeriods(value)) return null;
  const siteProperty = exactProperty(value.site_property);
  return siteProperty ? { ...value, site_property: siteProperty } : null;
}

function scopeFor(topvisor, entry, accepted, executionId, request) {
  const id = String(executionId ?? '');
  if (!request || !id || !record(topvisor) || !entry || !accepted ||
      ![topvisor, entry, accepted].every(item => item.report_type === 'positions') ||
      entry.execution_id !== id || accepted.execution_id !== id || accepted.input_valid !== true ||
      typeof entry.request_id !== 'string' || !entry.request_id ||
      accepted.request_id !== entry.request_id ||
      !/^[a-z][a-z0-9_-]*:[1-9]\d*$/.test(entry.project_key) ||
      topvisor.project_key !== entry.project_key || accepted.project_key !== entry.project_key ||
      accepted.positions_gsc_request_json !== entry.positions_gsc_request_json) return null;

  const periods = positionsGscPeriods(request);
  return {
    key: {
      executionId: id,
      requestId: entry.request_id,
      projectKey: entry.project_key,
      siteProperty: request.site_property,
      ...(Object.hasOwn(request, 'calendar_month') ? { calendarMonth: request.calendar_month } : periods)
    },
    periods
  };
}

function baseResult(topvisor, request, snapshot) {
  const json = { ...topvisor };
  delete json.positions_gsc_request;
  delete json.positions_gsc_snapshot;
  delete json._positionsGscBinding;
  if (request !== undefined) json.positions_gsc_request = request;
  if (snapshot !== undefined) json.positions_gsc_snapshot = snapshot;
  return [{ json }];
}

function sameProperties(actual, expected) {
  return record(actual) && Object.entries(expected).every(([key, value]) => actual[key] === value);
}

function expectedDispatch(scope, index) {
  const [requestKey, period, dimension, rowLimit] = requestSpecs(scope)[index];
  const start = scope.periods[`${period}_period_from`];
  const end = scope.periods[`${period}_period_to`];
  return {
    binding: { ...scope.key, index, requestKey, start, end },
    context: {
      ...scope.periods,
      report_type: 'positions',
      project_key: scope.key.projectKey,
      site_property: scope.key.siteProperty,
      request_key: requestKey,
      request_importance: 'core',
      request_url: 'https://www.googleapis.com/webmasters/v3/sites/' +
        encodeURIComponent(scope.key.siteProperty) + '/searchAnalytics/query'
    },
    body: { startDate: start, endDate: end, type: 'web', dataState: 'final', rowLimit },
    dimension
  };
}

function requestSpecs(scope) {
  return scope.periods.previous_period_from ? positionsGscSpecs :
    positionsGscSpecs.filter(([, period]) => period === 'current');
}

function validDispatch(json, expected, bound) {
  if (!sameProperties(json, expected.context) ||
      (bound && !sameProperties(json._positionsGscBinding, expected.binding))) return false;
  const body = json.request_body;
  if (!sameProperties(body, expected.body)) return false;
  if (!expected.dimension) return Object.keys(body).length === 5;
  return Object.keys(body).length === 6 && Array.isArray(body.dimensions) &&
    body.dimensions.length === 1 && body.dimensions[0] === expected.dimension;
}

function preparePositionsGsc(input, entryNode, acceptedNode, executionId, buildRequests) {
  const topvisor = oneJson(input);
  let request;
  try {
    const entry = oneJson(entryNode);
    if (!entry?.positions_gsc_request_json) return baseResult(topvisor);
    request = null;
    request = selection(entry.positions_gsc_request_json);
    const scope = scopeFor(topvisor, entry, oneJson(acceptedNode), executionId, request);
    if (!scope) return baseResult(topvisor, request);

    const inclusiveDays = (from, to) => (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
    const context = {
      ...scope.periods,
      report_type: 'positions',
      project_key: scope.key.projectKey,
      site_property: scope.key.siteProperty,
      traffic_month: scope.periods.current_period_to.slice(0, 7),
      traffic_comparison_month: scope.periods.previous_period_to.slice(0, 7),
      current_period_days: inclusiveDays(scope.periods.current_period_from, scope.periods.current_period_to),
      previous_period_days: scope.periods.previous_period_from
        ? inclusiveDays(scope.periods.previous_period_from, scope.periods.previous_period_to) : 0
    };
    const specs = requestSpecs(scope);
    // The shared Traffic planner requires comparison bounds. The intentional
    // current-only Positions plan has no previous request or fabricated dates.
    const planned = scope.periods.previous_period_from ? buildRequests(context) : specs.map((_, index) => {
      const spec = expectedDispatch(scope, index);
      return { json: {
        ...context, ...spec.context,
        request_body: { ...spec.body, ...(spec.dimension ? { dimensions: [spec.dimension] } : {}) }
      } };
    });
    if (!Array.isArray(planned) || planned.length !== specs.length) {
      return baseResult(topvisor, request);
    }
    const expected = specs.map((_, index) => expectedDispatch(scope, index));
    if (!expected.every((spec, index) => validDispatch(planned[index]?.json, spec, false))) {
      return baseResult(topvisor, request);
    }
    return planned.map(({ json }, index) => ({
      json: { ...json, _positionsGscBinding: expected[index].binding },
      pairedItem: { item: 0 }
    }));
  } catch {
    return baseResult(topvisor, request);
  }
}

function validRows(body, expected) {
  if (!record(body) ||
      Object.keys(body).some(key => !['rows', 'responseAggregationType', 'metadata'].includes(key)) ||
      (Object.hasOwn(body, 'responseAggregationType') && typeof body.responseAggregationType !== 'string') ||
      (Object.hasOwn(body, 'metadata') && !record(body.metadata))) return false;
  if (!Object.hasOwn(body, 'rows')) return true;
  if (!Array.isArray(body.rows) || body.rows.length > expected.body.rowLimit) return false;
  const seen = new Set();
  return body.rows.every(row => {
    if (!record(row) || !Number.isFinite(row.clicks) || row.clicks < 0 ||
        !Number.isFinite(row.impressions) || row.impressions < 0 ||
        !Number.isFinite(row.ctr) || row.ctr < 0 || row.ctr > 1 ||
        !Number.isFinite(row.position) || row.position < 0) return false;
    if (!expected.dimension) return !Object.hasOwn(row, 'keys') ||
      (Array.isArray(row.keys) && row.keys.length === 0);
    if (!Array.isArray(row.keys) || row.keys.length !== 1 || typeof row.keys[0] !== 'string') return false;
    const key = row.keys[0].trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function collectPositionsGsc(input, topvisorNode, entryNode, acceptedNode, plannerNode, executionId, normalize) {
  const topvisor = oneJson(topvisorNode);
  let request = null;
  try {
    const entry = oneJson(entryNode);
    request = selection(entry?.positions_gsc_request_json);
    const scope = scopeFor(topvisor, entry, oneJson(acceptedNode), executionId, request);
    const replies = input.all();
    if (!scope || replies.length !== requestSpecs(scope).length ||
        plannerNode.all().length !== requestSpecs(scope).length) return baseResult(topvisor, request);

    const bodies = [];
    const requests = [];
    let providerFailed = false;
    for (const [index, reply] of replies.entries()) {
      const spec = expectedDispatch(scope, index);
      const pair = reply.pairedItem;
      const linked = plannerNode.itemMatching(index);
      if (!record(pair) || pair.item !== index || (pair.input ?? 0) !== 0 ||
          !validDispatch(linked?.json, spec, true)) return baseResult(topvisor, request);
      requests.push(linked);

      const response = reply.json;
      if (!record(response)) return baseResult(topvisor, request);
      const status = response.statusCode;
      if (Object.hasOwn(response, 'error') ||
          (Number.isInteger(status) && status >= 300 && status <= 599) ||
          (record(response.body) && Object.hasOwn(response.body, 'error'))) {
        providerFailed = true;
      } else if (status !== 200 || !validRows(response.body, spec)) {
        return baseResult(topvisor, request);
      }
      bodies.push({ json: response.body });
    }

    const expected = {
      ...scope.periods,
      report_type: 'positions',
      project_key: scope.key.projectKey,
      site_property: scope.key.siteProperty
    };
    if (providerFailed) {
      return baseResult(topvisor, request, { ...expected, gsc_available: false, gsc_status: 'api_error' });
    }
    const result = normalize(bodies, requests);
    const snapshot = result?.[0]?.json;
    if (result?.length !== 1 || !sameProperties(snapshot, expected) || snapshot.gsc_available !== true) {
      return baseResult(topvisor, request);
    }
    const { gsc_status, summary, queries, queries_current, queries_previous } = snapshot;
    return baseResult(topvisor, request, {
      ...expected, gsc_available: true, gsc_status, summary, queries, queries_current, queries_previous
    });
  } catch {
    return baseResult(topvisor, request);
  }
}
