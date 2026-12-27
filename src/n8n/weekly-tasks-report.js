'use strict';

const REPORTING_TABS = new Set(['П', 'Трекер']);
const BASIS_LABELS = {
  end_date: 'По дате окончания задачи',
  interval_overlap: 'По пересечению срока задачи с периодом отчёта',
};
const COMPLETED = new Set(['выполнено', 'готово']);
const WAITING = new Set([
  'ожидаем от клиента', 'ожидает согласование', 'ожидает согласования',
  'ожидаем реализации', 'ожидается реализация', 'отправлено клиенту',
  'направлено клиенту', 'передано клиенту', 'отправлен клиенту',
  'направлен клиенту', 'передан клиенту', 'отправлена клиенту',
  'направлена клиенту', 'передана клиенту', 'отправлены клиенту',
  'направлены клиенту', 'переданы клиенту', 'ожидаем данных',
]);

function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function error(code, message) {
  return { status: 'error', error_code: code, message };
}

function date(value) {
  if (typeof value !== 'string') return null;
  const match = /^([1-9]\d{3})-(0[1-9]|1[0-2])-(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate() ? value : null;
}

function normalizeWeeklyPlanBlock(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['heading', 'row', 'source_token'].includes(key)) ||
      typeof input.heading !== 'string' || !clean(input.heading) || clean(input.heading).length > 240 ||
      (Object.hasOwn(input, 'row') && (!Number.isSafeInteger(input.row) || input.row < 1)) ||
      (Object.hasOwn(input, 'source_token') && (typeof input.source_token !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(input.source_token)))) return null;
  return { heading: clean(input.heading),
    ...(Object.hasOwn(input, 'row') ? { row: input.row } : {}),
    ...(Object.hasOwn(input, 'source_token') ? { source_token: input.source_token } : {}) };
}

function validateWeeklyRequest(input) {
  const url = clean(input.task_sheet_url);
  const sheet = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)(?:\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#([^\s]*))?$/i.exec(url);
  if (!sheet) return error('WEEKLY_TASK_SHEET_INVALID', 'Укажите ссылку на таблицу Google Sheets с задачами.');
  const gids = [sheet[2], sheet[3]].flatMap(part => (part || '').split('&'))
    .filter(pair => /^gid(?:=|$)/.test(pair))
    .map(pair => pair.slice(4));
  if (gids.some(gid => !/^\d+$/.test(gid) || !Number.isSafeInteger(Number(gid))) ||
      new Set(gids.map(Number)).size > 1) {
    return error('WEEKLY_TASK_TAB_INVALID', 'В ссылке на таблицу указан некорректный идентификатор вкладки.');
  }
  const source = { status: 'processing', report_type: 'weekly', spreadsheet_id: sheet[1],
    sheet_gid: gids.length ? Number(gids[0]) : null };
  if (clean(input.source).toLowerCase() === 'final_tasks_internal') {
    return error('WEEKLY_SOURCE_INVALID', 'Недельный отчёт запускается отдельно.');
  }
  if (input.weekly_plan_discovery === true) return { ...source, weekly_plan_discovery: true };
  let selection = input.weekly_plan_block;
  let hasSelection = Object.hasOwn(input, 'weekly_plan_block');
  if (Object.hasOwn(input, 'weekly_plan_block_json') && input.weekly_plan_block_json !== '') {
    hasSelection = true;
    try { selection = JSON.parse(input.weekly_plan_block_json); } catch (_) { selection = null; }
  }
  const planBlock = hasSelection ? normalizeWeeklyPlanBlock(selection) : null;
  if (hasSelection && !planBlock) {
    return error('WEEKLY_PLAN_BLOCK_INVALID', 'Укажите заголовок блока плана или обновите список блоков.');
  }
  const from = date(input.period_from);
  const to = date(input.period_to);
  if (!from || !to || from > to) {
    return error('WEEKLY_PERIOD_INVALID', 'Укажите корректные даты начала и окончания отчёта.');
  }
  const basis = input.weekly_task_date_basis;
  if (typeof basis !== 'string' || !Object.hasOwn(BASIS_LABELS, basis)) {
    return error('WEEKLY_DATE_BASIS_REQUIRED', 'Выберите, по каким датам отбирать задачи.');
  }
  const planRequested = Boolean(input.weekly_plan_from || input.weekly_plan_to);
  const planFrom = date(input.weekly_plan_from);
  const planTo = date(input.weekly_plan_to);
  if (planRequested && (!planFrom || !planTo || planFrom > planTo || planFrom <= to)) {
    return error('WEEKLY_PLAN_PERIOD_INVALID', 'Укажите обе даты плана. Период плана должен начинаться после окончания периода отчёта.');
  }
  if (planBlock && planRequested) return error('WEEKLY_PLAN_BLOCK_CONFLICT', 'Выберите блок плана или отбор по датам плана.');
  return {
    ...source,
    ...(planBlock ? { weekly_plan_block: planBlock } : {}),
    period_from: from,
    period_to: to,
    weekly_task_date_basis: basis,
    weekly_plan_from: planFrom,
    weekly_plan_to: planTo,
  };
}

function selectWeeklyTracker(request, metadata, links) {
  if (metadata?.error || !Array.isArray(metadata?.sheets)) {
    return error('WEEKLY_TASK_ACCESS_ERROR', 'Не удалось прочитать структуру таблицы задач. Проверьте ссылку и доступ.');
  }
  const tabs = metadata.sheets.map(sheet => sheet?.properties).filter(tab =>
    tab && REPORTING_TABS.has(tab.title) && (request.sheet_gid === null || tab.sheetId === request.sheet_gid));
  if (!tabs.length) {
    return error('WEEKLY_TASK_TAB_UNSUPPORTED', 'Укажите вкладку «П» или «Трекер» в таблице задач.');
  }
  if (tabs.length !== 1) {
    return error('WEEKLY_TASK_TAB_AMBIGUOUS', 'В таблице есть вкладки «П» и «Трекер». Укажите ссылку на нужную вкладку.');
  }
  const { title } = tabs[0];
  return {
    ...request,
    project_name: clean(metadata.properties?.title)
      .replace(/^Трекер\s+задач\s*[_|:–—-]+\s*/i, '') || 'Проект',
    task_sheet_name: title,
    task_values_url: links.trackerGridUrl(request.spreadsheet_id, title, null, null),
  };
}

// null means that the selected columns cannot establish membership.
function inWindow(row, from, to, basis) {
  const start = row.parsed_start_date;
  const end = row.parsed_end_date;
  if (start && end && start > end) return null;
  if (basis === 'end_date') return end ? from <= end && end <= to : null;
  if ((start && start > to) || (end && end < from)) return false;
  return start && end ? true : null;
}

function taskItem(row, schema, metadata, links) {
  function cell(column) {
    const text = String(row.cells[column] ?? '').trim();
    return {
      // Preserve UTF-16 offsets for the links when replacing non-printable characters.
      text: text.replace(/[\u0000-\u001f\u007f\uE000-\uF8FF]/g, ' '),
      links: links.taskReferenceLinks(text, 0, metadata?.[`${column}${row.row_number}`]),
    };
  }
  const task = cell(schema.task_col);
  const reference = cell(schema.deliverable_ref_col);
  return {
    row_number: row.row_number,
    task: task.text,
    task_links: task.links,
    reference: reference.text,
    reference_links: reference.links,
  };
}

function fullDateYears(dates) {
  return [...new Set(dates.filter(Boolean).map(value => value.slice(0, 4)))];
}

function hasInvalidHeadingDates(heading) {
  return heading.date_range_valid === false ||
    heading.ambiguity_codes.some(code => ['HEADING_LABEL_DATE_RANGE_MISMATCH', 'YEAR_OUT_OF_RANGE',
      'INVERTED_EXPLICIT_DATE_RANGE'].includes(code));
}

function headingDateEvidence(heading) {
  if (hasInvalidHeadingDates(heading)) return [];
  if (heading.date_range_valid === true) return [heading.explicit_period_from, heading.explicit_period_to];
  return [heading.named_year_month, ...heading.syntactic_year_month_hints];
}

function resolveWeeklyRowDates(row, schema, blockYears, sheetYears, recognizer) {
  const rowYears = fullDateYears([row.parsed_start_date, row.parsed_end_date]);
  function resolve(parsed, column) {
    if (parsed) return parsed;
    const short = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/.exec(clean(row.cells[column]));
    if (!short) return null;
    const [, day, month, suffix] = short;
    // Prefer nearer source evidence, as in monthly Tasks. The requested period
    // is a filter and cannot establish a century for otherwise undated input.
    for (const years of [rowYears, blockYears, sheetYears]) {
      const matches = years.filter(year => year.endsWith(suffix));
      if (!matches.length) continue;
      if (matches.length !== 1) return null;
      return recognizer.validateExplicitCalendarDate(
        `${matches[0]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
      ).iso_date;
    }
    return null;
  }
  return {
    ...row,
    parsed_start_date: resolve(row.parsed_start_date, schema.start_date_col),
    parsed_end_date: resolve(row.parsed_end_date, schema.end_date_col),
  };
}

function hasBlankTaskDates(row, schema) {
  return !clean(row.cells[schema.start_date_col]) && !clean(row.cells[schema.end_date_col]);
}

function isParentTask(row, schema, grayCells) {
  if (!row.has_task_text || row.task_status || row.file_status || !hasBlankTaskDates(row, schema)) return false;
  if (/:\s*$/.test(clean(row.cells[schema.task_col]))) return true;
  return grayCells.has(`${schema.task_col}${row.row_number}`) &&
    Object.entries(row.cells).every(([column, value]) =>
      column === schema.task_col || column === schema.working_month_col || !clean(value));
}

function addTask(section, task, parent) {
  if (!parent) {
    section.push(task);
    return;
  }
  if (section.at(-1)?.row_number !== parent.row_number) {
    section.push({ ...parent, children: [] });
  }
  section.at(-1).children.push(task);
}

function blockBounds(block, rows, explicitFrom) {
  const { heading } = block;
  if (heading.is_substream || heading.is_supplemental || hasInvalidHeadingDates(heading)) return null;
  if (heading.date_range_valid === true) {
    return { from: heading.explicit_period_from, to: heading.explicit_period_to };
  }

  const months = heading.paired_calendar_months || [heading.calendar_month];
  const [first, last = first] = months;
  if (!first || (months.length === 2 && last !== first % 12 + 1)) return null;
  const observed = rows.flatMap(({ parsed_start_date: start, parsed_end_date: end }) =>
    start && end && start > end ? [] : [start, end]).filter(Boolean).map(value => value.slice(0, 7));
  const hints = headingDateEvidence(heading).filter(Boolean);
  const matching = observed.filter(value => months.includes(Number(value.slice(5))));
  const firstYear = value => Number(value.slice(0, 4)) - (Number(value.slice(5)) < first ? 1 : 0);
  const years = new Set([...hints, ...matching].map(firstYear));
  // Compare a yearless heading with the operator's explicit plan window. This
  // does not date any task or establish a year for automatic plan selection.
  if (!years.size && explicitFrom) years.add(firstYear(explicitFrom));
  if (years.size !== 1) return null;
  const [year] = years;
  const endYear = year + (last < first ? 1 : 0);
  if (year < 1000 || endYear > 9999) return null;
  const pad = n => String(n).padStart(2, '0');
  return {
    from: `${year}-${pad(first)}-01`,
    to: `${endYear}-${pad(last)}-${pad(new Date(Date.UTC(endYear, last, 0)).getUTCDate())}`,
  };
}

function findPlanBlock(partition, groups, { from, to }, explicit, recognizer, isParent) {
  const month = from.slice(0, 7);
  const query = month === to.slice(0, 7) ? { requested_month: month } : { period_from: from, period_to: to };
  const inspection = recognizer.inspectPeriodCandidates(partition, query);
  const candidates = new Set(Object.values(inspection.candidates).flat());
  const options = groups.filter(({ block }) => candidates.has(block) &&
    !(block.is_empty_stub_block && block.heading.heading_kind === 'ordinal_month_only'))
    .map(({ block, rows }) => ({ block, bounds: blockBounds(block, rows, explicit ? from : null) }))
    .filter(({ bounds }) => !bounds || (bounds.from <= to && bounds.to >= from));
  const coversWindow = bounds => bounds && bounds.from <= from && bounds.to >= to;
  const possible = explicit ? options.filter(({ bounds }) => !bounds || coversWindow(bounds)) : options;
  const candidateBlocks = new Set(options.map(({ block }) => block));
  const match = possible.length === 1 ? possible[0] : null;
  if (!match || !coversWindow(match.bounds)) return { candidateBlocks, selection: null };

  const { block } = match;
  // Confirmed parent rows do not create monthly plan boundaries.
  const parentRows = new Set(block.content_rows.filter(isParent).map(row => row.row_number));
  const boundaryUnclear = block.adjacent_empty_banner_ambiguity ||
    block.ambiguity_codes.includes('TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE') ||
    block.unverified_a_only_row_numbers.some(number => !parentRows.has(number));
  return { candidateBlocks, selection: boundaryUnclear ? null : match };
}

// Reuse the monthly adapter's host-neutral UTF-8 SHA-256 for source-bound choices.
function weeklySha256(text) {
  var bytes = [];
  for (var i = 0; i < text.length; i += 1) {
    var cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      var low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + low - 0xdc00; i += 1; }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >>> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >>> 12), 0x80 | ((cp >>> 6) & 63), 0x80 | (cp & 63));
    else bytes.push(0xf0 | (cp >>> 18), 0x80 | ((cp >>> 12) & 63), 0x80 | ((cp >>> 6) & 63), 0x80 | (cp & 63));
  }
  var bits = bytes.length * 8;
  bytes.push(128);
  while (bytes.length % 64 !== 56) bytes.push(0);
  var high = Math.floor(bits / 0x100000000);
  for (var hb = 3; hb >= 0; hb -= 1) bytes.push((high >>> (hb * 8)) & 255);
  for (var lb = 3; lb >= 0; lb -= 1) bytes.push((bits >>> (lb * 8)) & 255);
  var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var k = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function rr(n, c) { return (n >>> c) | (n << (32 - c)); }
  for (var offset = 0; offset < bytes.length; offset += 64) {
    var w = [];
    for (var j = 0; j < 16; j += 1) w[j] = (bytes[offset+j*4]<<24)|(bytes[offset+j*4+1]<<16)|(bytes[offset+j*4+2]<<8)|bytes[offset+j*4+3];
    for (var t = 16; t < 64; t += 1) {
      var s0 = rr(w[t-15],7)^rr(w[t-15],18)^(w[t-15]>>>3);
      var s1 = rr(w[t-2],17)^rr(w[t-2],19)^(w[t-2]>>>10);
      w[t] = (w[t-16]+s0+w[t-7]+s1)|0;
    }
    var a=h[0], b=h[1], c=h[2], d=h[3], e=h[4], f=h[5], g=h[6], z=h[7];
    for (var n = 0; n < 64; n += 1) {
      var t1=(z+(rr(e,6)^rr(e,11)^rr(e,25))+((e&f)^(~e&g))+k[n]+w[n])|0;
      var t2=((rr(a,2)^rr(a,13)^rr(a,22))+((a&b)^(a&c)^(b&c)))|0;
      z=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0;
    }
    var out=[a,b,c,d,e,f,g,z];
    for (var q=0;q<8;q+=1) h[q]=(h[q]+out[q])|0;
  }
  return h.map(function (v) { return ('00000000'+(v>>>0).toString(16)).slice(-8); }).join('');
}

function weeklyPlanCatalog(partition, response, request, isParent) {
  const entries = partition.blocks.flatMap(block => {
    if (block.block_kind !== 'recognized_heading') return [];
    const heading = clean(response.values?.[block.banner_row_number - 1]?.[0]);
    const tasks = block.content_rows.filter(row => row.has_task_text && !isParent(row) &&
      !/^еже(?:недельный|месячный)\s+отч[её]т(?:$|[^а-яёa-z0-9])/i.test(clean(row.cells[partition.column_schema.task_col])));
    if (!heading || heading.length > 240 || /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(heading) || !tasks.length) return [];
    return [{ block, option: { heading, row: block.banner_row_number, task_count: tasks.length } }];
  });
  const token = 'sha256:' + weeklySha256(JSON.stringify({
    version: 'weekly-plan/1', spreadsheet_id: request.spreadsheet_id, sheet_gid: request.sheet_gid,
    sheet_name: request.task_sheet_name, values: response.values || [],
    gray_cells: response.tracker_gray_cells || [], links: response.tracker_links || {},
  }));
  return { entries, candidates: { source_token: token, blocks: entries.slice(0, 200).map(entry => entry.option),
    truncated: entries.length > 200 } };
}

function analyzeWeeklyTasks(request, response, recognizer, links) {
  if (response?.sheets) response = links.readTrackerGridValues(response, request.task_sheet_name);
  if (!response) return error('WEEKLY_TASK_READ_ERROR', 'Не удалось прочитать строки выбранной вкладки.');
  const rows = response.values;
  if (response.error || (!Array.isArray(rows) && (rows !== undefined || typeof response.range !== 'string')) ||
      (rows && rows.some(row => !Array.isArray(row)))) {
    return error('WEEKLY_TASK_READ_ERROR', 'Не удалось прочитать строки выбранной вкладки.');
  }

  const partition = recognizer.partitionTrackerSheet({
    source_sheet: request.task_sheet_name,
    rows: rows || [],
    format_metadata_available: false,
  });
  if (partition.status !== 'ok' || partition.row_accounting.silent_row_loss_count !== 0 ||
      (rows?.some(row => row.some(cell => clean(cell))) && !partition.header_rows.length)) {
    return error('WEEKLY_TASK_SCHEMA_AMBIGUOUS', 'Не удалось подтвердить колонки задач и дат. Проверьте заголовки выбранной вкладки.');
  }

  const completed = [];
  const waiting = [];
  const inProgress = [];
  const plan = [];
  let missingDates = 0;
  let unclassified = 0;
  let unclearRows = 0;
  const { period_from: from, period_to: to, weekly_task_date_basis: basis } = request;
  const schema = partition.column_schema;
  const grayCells = new Set(Array.isArray(response.tracker_gray_cells) ? response.tracker_gray_cells : []);
  const isParent = row => isParentTask(row, schema, grayCells);
  const { entries, candidates } = weeklyPlanCatalog(partition, response, request, isParent);
  const withCandidates = result => ({ ...request, ...result, weekly_plan_candidates: candidates });
  if (request.weekly_plan_discovery === true) {
    return withCandidates({ status: 'success', message: entries.length ? 'Блоки плана обновлены.' : 'Блоки плана не найдены. Проверьте заголовки выбранной вкладки.',
      stage: 'weekly_plan_discovered' });
  }
  const selectedBlock = request.weekly_plan_block;
  let namedPlan = null;
  if (selectedBlock) {
    const selector = normalizeWeeklyPlanBlock(selectedBlock);
    if (!selector) return withCandidates(error('WEEKLY_PLAN_BLOCK_INVALID', 'Укажите корректный блок плана.'));
    if (selector.source_token && selector.source_token !== candidates.source_token) {
      return withCandidates(error('WEEKLY_PLAN_BLOCK_STALE', 'Трекер изменился. Выберите блок из обновлённого списка.'));
    }
    const matches = entries.filter(({ option }) => option.heading === selector.heading &&
      (!selector.row || option.row === selector.row));
    if (matches.length !== 1) return withCandidates(error(matches.length ? 'WEEKLY_PLAN_BLOCK_AMBIGUOUS' : 'WEEKLY_PLAN_BLOCK_NOT_FOUND',
      matches.length ? 'Найдено несколько блоков с таким заголовком. Выберите блок из списка или укажите строку заголовка.' :
        'Выбранный блок не найден. Обновите список блоков и повторите выбор.'));
    namedPlan = matches[0];
  }
  const orphanYears = fullDateYears(partition.orphan_rows.filter(row => row.has_task_text)
    .flatMap(row => [row.parsed_start_date, row.parsed_end_date]));
  const blockYears = partition.blocks.map(block =>
    fullDateYears([...block.observed_year_months, ...headingDateEvidence(block.heading)]));
  const sheetYears = [...new Set([...orphanYears, ...blockYears.flat()])];
  const resolveRows = (source, years) => source.filter(row => row.has_task_text)
    .map(row => resolveWeeklyRowDates(row, schema, years, sheetYears, recognizer));
  const groups = partition.blocks.map((block, index) => ({ block, rows: resolveRows(block.content_rows, blockYears[index]) }));
  const explicitPlan = request.weekly_plan_from ? { from: request.weekly_plan_from, to: request.weekly_plan_to } : null;
  const { selection: datePlanBlock, candidateBlocks } = namedPlan ? { selection: null, candidateBlocks: new Set() } : findPlanBlock(
    partition, groups, explicitPlan ?? { from, to }, Boolean(explicitPlan), recognizer, isParent,
  );
  const planBlock = namedPlan ?? datePlanBlock;
  const planPeriod = namedPlan ? null : explicitPlan ?? planBlock?.bounds;
  let unresolvedPlan = false;

  for (const { block, rows: groupRows } of [{ block: null, rows: resolveRows(partition.orphan_rows, []) }, ...groups]) {
    let parent = null;
    for (const row of groupRows) {
      const task = clean(row.cells[schema.task_col]);
      if (/^еже(?:недельный|месячный)\s+отч[её]т(?:$|[^а-яёa-z0-9])/i.test(task)) continue;
      if (isParent(row)) {
        parent = taskItem(row, schema, response.tracker_links, links);
        continue;
      }
      if (block !== namedPlan?.block && ['orphan_note_row', 'in_block_subheading_or_note'].includes(row.row_role) &&
          !row.task_status && !row.file_status && !row.parsed_start_date && !row.parsed_end_date) {
        unclearRows += 1;
        continue;
      }

      const taskStatus = clean(row.task_status).toLowerCase();
      const fileStatus = clean(row.file_status).toLowerCase();
      const current = inWindow(row, from, to, basis);
      const isCompleted = COMPLETED.has(taskStatus);
      const isWaiting = WAITING.has(taskStatus) || WAITING.has(fileStatus);
      const isInProgress = !isWaiting && taskStatus === 'в работе';
      const remaining = !isCompleted && !isWaiting && !isInProgress && taskStatus !== 'отменено';
      const undated = hasBlankTaskDates(row, schema);
      const inPlanBlock = block === planBlock?.block;
      const planned = remaining && (namedPlan ? inPlanBlock : explicitPlan
        ? (inPlanBlock && undated) || inWindow(row, explicitPlan.from, explicitPlan.to, basis)
        : inPlanBlock);
      if ((isCompleted && current === null) || planned === null) missingDates += 1;
      if (current && remaining && !planned && !taskStatus) unclassified += 1;
      if (!namedPlan && remaining && (!planPeriod || (explicitPlan && undated && !planBlock && candidateBlocks.has(block)))) {
        unresolvedPlan = true;
      }

      if (!(isCompleted && current) && !isWaiting && !isInProgress && !planned) continue;
      const item = taskItem(row, schema, response.tracker_links, links);
      if (isCompleted && current) addTask(completed, item, parent);
      if (isWaiting) addTask(waiting, item, parent);
      if (isInProgress) addTask(inProgress, item, parent);
      if (planned) addTask(plan, item, parent);
    }
  }

  const warnings = [
    missingDates && `Не удалось отнести строки к выбранному периоду по датам. Количество таких строк ${missingDates}.`,
    unclassified && `В выбранном периоде есть строки без статуса для разделов отчёта. Количество таких строк ${unclassified}.`,
    unclearRows && `Есть строки с одним названием, которые могут быть задачами или подзаголовками. Количество таких строк ${unclearRows}.`,
    unresolvedPlan && (explicitPlan
      ? 'По выбранным датам плана не удалось определить один блок трекера. Уточните даты плана или укажите сроки задач в трекере.'
      : 'Месячный план по датам отчёта не определён однозначно. Выберите блок плана или укажите даты плана для отбора по срокам задач.'),
  ].filter(Boolean);
  const status = completed.length || waiting.length || inProgress.length || plan.length ? 'success' : 'empty';
  return withCandidates({ status, completed, waiting, in_progress: inProgress, plan, plan_period: planPeriod,
    plan_block: namedPlan?.option || null, unresolved_plan: unresolvedPlan, warnings });
}

function formatDate(iso) {
  return iso.split('-').reverse().join('.');
}

function formatWindow(from, to) {
  return from === to ? formatDate(from) : `${formatDate(from)} - ${formatDate(to)}`;
}

function prepareWeeklyDocument(report) {
  const period = formatWindow(report.period_from, report.period_to);
  const title = `Еженедельный SEO-отчёт ${report.project_name} (${period})`;
  let text = '';
  const format = [];
  function paragraph(line, heading) {
    const startIndex = text.length + 1;
    text += `${line}\n`;
    const range = { startIndex, endIndex: startIndex + line.length };
    if (heading) format.push({ updateParagraphStyle: {
      range, paragraphStyle: { namedStyleType: heading }, fields: 'namedStyleType',
    } });
    return startIndex;
  }
  function taskParagraph(item, prefix) {
    const referencePrefix = item.reference ? ' - ' : '';
    const line = `${prefix}${item.task}${referencePrefix}${item.reference}`;
    const startIndex = paragraph(line);
    const referenceStart = prefix.length + item.task.length + referencePrefix.length;
    const spans = [...item.task_links.map(span => ({ span, offset: prefix.length })),
      ...item.reference_links.map(span => ({ span, offset: referenceStart }))];
    for (const { span: { start, end, url }, offset } of spans) {
      format.push({ updateTextStyle: {
        range: { startIndex: startIndex + offset + start, endIndex: startIndex + offset + end },
        textStyle: { link: { url } }, fields: 'link',
      } });
    }
  }
  function section(heading, items, emptyText) {
    paragraph(heading, 'HEADING_1');
    if (!items.length) paragraph(emptyText);
    for (const item of items) {
      taskParagraph(item, item.children ? '' : '• ');
      for (const child of item.children || []) taskParagraph(child, '    • ');
    }
  }
  paragraph(title, 'TITLE');
  paragraph(`Даты отчёта ${period}. ${BASIS_LABELS[report.weekly_task_date_basis]}.`);
  paragraph('Статусы указаны на момент чтения трекера.');
  section('Выполненные работы', report.completed, 'Подходящих задач с отметкой о выполнении нет.');
  section('Ожидаем от клиента', report.waiting, 'Подходящих задач с отметкой об ожидании клиента нет.');
  section('В работе', report.in_progress, 'Подходящих задач с отметкой о работе нет.');
  const planWindow = report.plan_period && formatWindow(report.plan_period.from, report.plan_period.to);
  section('Запланировано', report.plan, report.unresolved_plan
    ? 'Раздел не заполнен.'
    : 'Подходящих задач плана нет.');
  if (report.plan_block) paragraph(`Блок плана: ${report.plan_block.heading}, строка ${report.plan_block.row}.`);
  if (planWindow) paragraph(`Даты плана ${planWindow}.`);
  for (const warning of report.warnings) paragraph(warning);
  return { title, requests: [{ insertText: { location: { index: 1 }, text } }, ...format] };
}

module.exports = { validateWeeklyRequest, selectWeeklyTracker, analyzeWeeklyTasks, prepareWeeklyDocument };
