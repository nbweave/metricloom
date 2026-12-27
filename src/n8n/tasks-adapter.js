'use strict';

/**
 * Tasks normalization adapter built around the tracker recognition engine.
 *
 * Runtime-neutral, dependency-free JavaScript. It is designed to run unchanged
 * in Node (CommonJS), in node:vm, and inside a lexical factory embedded in an
 * n8n Code node:
 *
 *   (function () { var module = { exports: {} }; var exports = module.exports;
 *     <this source>; return module.exports; })()
 *
 * Contract summary
 * - Input: format-resolution context (`ctx`) and Sheets values HTTP item (`response`,
 *   rows as FORMATTED_VALUE arrays without GridData styles).
 * - Output: one normalized item preserving the success / error envelope. A JSON-safe
 *   local evidence sidecar is attached under TASKS_SIDECAR_FIELD; downstream response
 *   finalizers omit it from the public facade.
 * - Recognition is delegated to the injected recognizer
 *   (resolveTrackerColumnSchema, partitionTrackerSheet, inspectPeriodCandidates,
 *   recognizeTrackerHeading). This module never re-implements recognition.
 * - Default selection uses supported Tracker headings, named or explicitly dated plans,
 *   row-level date evidence and working-month ordinals. Ambiguous input can be
 *   resolved by an operator for one request. Exact reviewed selections remain supported.
 * - Uncertain next periods can retain current tasks with a visible warning.
 *   Raw values, block relationships and row provenance stay in the evidence sidecar.
 * - Public messages never contain task text, raw cells, links or executors.
 */

var TASKS_ADAPTER_VERSION = '1.0.0';
var TASKS_SIDECAR_SCHEMA_VERSION = '1.0';
var TASKS_SIDECAR_FIELD = '_tasks_recognition_evidence';

var TA_HAS_OWN = Object.prototype.hasOwnProperty;

/* ------------------------------------------------------------------------ */
/* Generic helpers                                                          */
/* ------------------------------------------------------------------------ */

function taHasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && TA_HAS_OWN.call(obj, key);
}

function taColLetter(colIdx) {
  var n = colIdx + 1;
  var out = '';
  while (n > 0) {
    var rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function taIsEmptyCell(val) {
  if (val === null || val === undefined) {
    return true;
  }
  if (typeof val === 'string') {
    return val.trim() === '';
  }
  return false;
}

function taIsDateObject(val) {
  return (
    val !== null &&
    typeof val === 'object' &&
    Object.prototype.toString.call(val) === '[object Date]'
  );
}

function taFold(val) {
  if (typeof val !== 'string') {
    return null;
  }
  return val
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е');
}

function taUnique(list) {
  var out = [];
  for (var i = 0; i < list.length; i += 1) {
    if (out.indexOf(list[i]) === -1) {
      out.push(list[i]);
    }
  }
  return out;
}

function taPad2(num) {
  return num < 10 ? '0' + String(num) : String(num);
}

/**
 * Deep JSON-safe copy: Date -> ISO string (invalid -> null), non-finite
 * numbers -> null, undefined array slots -> null, undefined/function/symbol
 * properties dropped, bigint -> string, cycles -> null, '__proto__' keys
 * dropped. The result satisfies JSON.parse(JSON.stringify(x)) deep-equal x.
 */
function taJsonSafe(value, stack) {
  var path = stack || [];
  if (value === null) {
    return null;
  }
  var t = typeof value;
  if (t === 'string' || t === 'boolean') {
    return value;
  }
  if (t === 'number') {
    return isFinite(value) ? value : null;
  }
  if (t === 'bigint') {
    return String(value);
  }
  if (t === 'undefined' || t === 'function' || t === 'symbol') {
    return undefined;
  }
  if (taIsDateObject(value)) {
    var ts = Date.prototype.getTime.call(value);
    return isFinite(ts) ? Date.prototype.toISOString.call(value) : null;
  }
  if (path.indexOf(value) !== -1) {
    return null;
  }
  path.push(value);
  var out;
  if (Array.isArray(value)) {
    out = [];
    for (var i = 0; i < value.length; i += 1) {
      var item = taJsonSafe(value[i], path);
      out.push(item === undefined ? null : item);
    }
  } else {
    out = {};
    var keys = Object.keys(value);
    for (var k = 0; k < keys.length; k += 1) {
      var key = keys[k];
      if (key === '__proto__') {
        continue;
      }
      var v = taJsonSafe(value[key], path);
      if (v !== undefined) {
        out[key] = v;
      }
    }
  }
  path.pop();
  return out;
}

/** Classifies a raw cell that cannot be represented losslessly in JSON. */
function taNonJsonCellKind(val) {
  if (val === undefined) {
    return 'undefined';
  }
  if (typeof val === 'number' && !isFinite(val)) {
    return 'non_finite_number';
  }
  if (typeof val === 'bigint') {
    return 'bigint';
  }
  if (typeof val === 'function' || typeof val === 'symbol') {
    return typeof val;
  }
  if (taIsDateObject(val)) {
    return isFinite(Date.prototype.getTime.call(val)) ? 'date' : 'invalid_date';
  }
  if (val !== null && typeof val === 'object') {
    return Array.isArray(val) ? 'array' : 'object';
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Raw values ledger (CR04-05)                                              */
/* ------------------------------------------------------------------------ */

/**
 * Builds an exact, JSON-safe ledger of the raw node094 response BEFORE any
 * recognition. Row 1 is kept. Short trailing cells are recorded by original
 * row length, separately from recognizer padding.
 *
 * options: { task_sheet_name, task_format } or { context: node092 json }.
 */
function buildRawValuesLedger(response, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var src = opts.context && typeof opts.context === 'object' ? opts.context : opts;
  var sheetName = String(src.task_sheet_name || '').trim() || null;
  var taskFormat = String(src.task_format || '').trim() || null;
  var expectedWidth =
    taskFormat === 'tracker' ? 11 : taskFormat === 'plan' ? 10 : null;

  var hasValuesArray = Boolean(response && Array.isArray(response.values));
  var rawValues = hasValuesArray ? response.values : [];

  var ledger = {
    sheet_name: sheetName,
    task_format: taskFormat,
    expected_column_width: expectedWidth,
    has_values_array: hasValuesArray,
    has_response_error: Boolean(response && response.error),
    total_raw_rows: rawValues.length,
    short_row_numbers: [],
    empty_raw_row_numbers: [],
    col_k_populated_row_numbers: [],
    non_array_row_numbers: [],
    non_json_cell_coordinates: [],
    rows: [],
  };

  for (var i = 0; i < rawValues.length; i += 1) {
    var rawRow = rawValues[i];
    var rowNumber = i + 1;
    var isArray = Array.isArray(rawRow);
    var rawLength = isArray ? rawRow.length : null;
    var isShort = isArray && expectedWidth !== null && rawRow.length < expectedWidth;
    var rawCells = [];
    var populated = [];
    var allEmpty = true;

    if (!isArray) {
      ledger.non_array_row_numbers.push(rowNumber);
      ledger.non_json_cell_coordinates.push({
        row_number: rowNumber,
        a1: null,
        kind: rawRow === null ? 'null_row' : 'non_array_row_' + typeof rawRow,
      });
    } else {
      for (var c = 0; c < rawRow.length; c += 1) {
        var cell = rawRow[c];
        var letter = taColLetter(c);
        var a1 = letter + String(rowNumber);
        var kind = taNonJsonCellKind(cell);
        if (kind !== null) {
          ledger.non_json_cell_coordinates.push({
            row_number: rowNumber,
            a1: a1,
            kind: kind,
          });
        }
        var safe = taJsonSafe(cell);
        if (safe === undefined) {
          safe = null;
        }
        rawCells.push(safe);
        if (!taIsEmptyCell(cell)) {
          allEmpty = false;
          populated.push({
            col_index: c,
            col_letter: letter,
            a1: a1,
            raw_value: safe,
          });
          if (c === 10) {
            ledger.col_k_populated_row_numbers.push(rowNumber);
          }
        }
      }
      if (isShort) {
        ledger.short_row_numbers.push(rowNumber);
      }
      if (rawRow.length === 0 || allEmpty) {
        ledger.empty_raw_row_numbers.push(rowNumber);
      }
    }

    ledger.rows.push({
      array_index: i,
      row_number: rowNumber,
      is_array: isArray,
      raw_length: rawLength,
      is_short_row: Boolean(isShort),
      raw_cells: rawCells,
      populated_coordinates: populated,
    });
  }

  return ledger;
}

/* ------------------------------------------------------------------------ */
/* Characterized tasks-normalize functions (faithful re-implementation)             */
/* ------------------------------------------------------------------------ */

var LEGACY_MONTH_NAMES = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

var LEGACY_PLAN_HEADER_REGEX =
  /план\s+работ\s+на\s+(\d+)\s*[-–—]?\s*(?:й|ый)?\s+месяц\s*\((\d{2}\.\d{2}\.\d{4})\s*[-–—]\s*(\d{2}\.\d{2}\.\d{4})\)/i;

function legacyNorm(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
}

function legacyLower(value) {
  return legacyNorm(value).toLowerCase();
}

function legacyIsoFromRuDate(value) {
  var match = legacyNorm(value).match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return match ? match[3] + '-' + match[2] + '-' + match[1] : null;
}

function legacyAddDays(iso, days) {
  var match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }
  var date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  );
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Arithmetic equivalent of tasks-normalize nextMonth for validated YYYY-MM. */
function legacyNextMonth(yyyyMm) {
  var year = Number(yyyyMm.slice(0, 4));
  var month = Number(yyyyMm.slice(5, 7));
  if (month === 12) {
    return String(year + 1) + '-01';
  }
  return String(year) + '-' + taPad2(month + 1);
}

function legacyIsReportMetaTask(task) {
  return /^еж(?:е|ё)(?:недельный|месячный)\s+отч[её]т/i.test(legacyNorm(task));
}

function isExcludedReportMetaRow(row) {
  return legacyIsReportMetaTask(row.task) && !row.admitted_monthly_report;
}

function hasCompletedTaskStatus(row) {
  var status = legacyLower(row.task_status);
  return status === 'выполнено' || status === 'готово';
}

function isCompletedMonthlyReport(row) {
  return !row.is_parent && hasCompletedTaskStatus(row) &&
    /^ежемесячный\s+отч[её]т(?:$|[^а-яёa-z0-9])/i.test(legacyNorm(row.task));
}

function legacyIsParentTask(task) {
  return /:\s*$/.test(legacyNorm(task));
}

function legacyAttachParentContext(rows) {
  var parentTask = null;
  var previousBanner;
  var list = Array.isArray(rows) ? rows : [];
  var out = [];
  for (var i = 0; i < list.length; i += 1) {
    var row = list[i];
    if (previousBanner !== row.source_block_banner_row_number) {
      parentTask = null;
      previousBanner = row.source_block_banner_row_number;
    }
    if (row.is_parent) {
      parentTask = row.task || null;
      out.push(Object.assign({}, row, { parent_task: null }));
    } else {
      out.push(Object.assign({}, row, { parent_task: parentTask || null }));
    }
  }
  return out;
}

function legacyMeaningfulRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter(function (row) {
    return row.task && !row.is_parent && !isExcludedReportMetaRow(row);
  });
}

/** Client-wait detection (tasks-normalize detectClientWaitReasons). */
function legacyDetectClientWaitReasons(row) {
  var candidates = [
    ['task_status', row.task_status],
    ['file_status', row.file_status],
    ['review_status', row.review_status],
    ['delivery_status', row.delivery_status],
    ['implementation_status', row.implementation_status],
    ['comment', row.comment],
  ];
  var reasons = [];
  var seen = [];

  function addReason(key, label, sourceField, sourceValue, kind) {
    if (!key || seen.indexOf(key) !== -1) {
      return;
    }
    seen.push(key);
    reasons.push({
      key: key,
      label: label,
      kind: kind,
      source_field: sourceField,
      source_value: sourceValue,
    });
  }

  for (var i = 0; i < candidates.length; i += 1) {
    var field = candidates[i][0];
    var value = legacyNorm(candidates[i][1]);
    var normalized = legacyLower(value);

    if (!normalized) {
      continue;
    }

    if (
      normalized === 'ожидает отправки клиенту' ||
      /ожидает\s+отправки\s+клиенту/.test(normalized)
    ) {
      continue;
    }

    if (
      /^(?:отправлено|направлено|передано)\s+клиенту$/.test(normalized) ||
      /^(?:отправлен|направлен|передан)[ао]?\s+клиенту$/.test(normalized)
    ) {
      addReason(
        'waiting_client_response',
        'Отправлено клиенту — ожидается ответ',
        field,
        value,
        'response'
      );
      continue;
    }

    if (
      normalized === 'ожидает согласование' ||
      normalized === 'ожидает согласования' ||
      /ожида(?:ем|ется)\s+согласовани[ея]\s+(?:от\s+)?клиент/.test(normalized) ||
      /на\s+согласовани[ие]\s+у\s+клиент/.test(normalized)
    ) {
      addReason(
        'waiting_approval',
        'Ожидается согласование клиента',
        field,
        value,
        'approval'
      );
      continue;
    }

    if (
      normalized === 'ожидаем реализации' ||
      normalized === 'ожидается реализация' ||
      /ожида(?:ем|ется)\s+реализац.*(?:клиент|заказчик)/.test(normalized)
    ) {
      addReason(
        'waiting_implementation',
        'Ожидается реализация со стороны клиента',
        field,
        value,
        'implementation'
      );
      continue;
    }

    var looksLikeClientWait =
      /ожида(?:ем|ние|ется)\s+от\s+клиент/.test(normalized) ||
      /жд[её]м\s+(?:ответ|согласован|информац).*клиент/.test(normalized) ||
      /(?:ответ|информац|решени[ея])\s+от\s+клиент/.test(normalized);

    if (looksLikeClientWait) {
      addReason('waiting_other:' + normalized, value, field, value, 'other');
    }
  }

  return reasons;
}

function legacyToTaskItem(row, taskFormat) {
  var waitingReasons = legacyDetectClientWaitReasons(row);
  return {
    task: legacyNorm(row.task),
    link: legacyNorm(row.link),
    status: legacyNorm(row.task_status),
    task_status: legacyNorm(row.task_status),
    file_status: legacyNorm(row.file_status),
    review_status: legacyNorm(row.review_status),
    delivery_status: legacyNorm(row.delivery_status),
    implementation_status: legacyNorm(row.implementation_status),
    start_date: legacyNorm(row.start_date),
    end_date: legacyNorm(row.end_date),
    approval_date: legacyNorm(row.approval_date),
    delivery_date: legacyNorm(row.delivery_date),
    implementation_date: legacyNorm(row.implementation_date),
    done_date: legacyNorm(row.done_date),
    date: legacyNorm(row.date),
    executor: legacyNorm(row.executor),
    comment: legacyNorm(row.comment),
    parent_task: row.parent_task || null,
    source_format: row.source_format || taskFormat,
    source_order: Number(row.source_order || 0) || null,
    waiting_reasons: waitingReasons,
    children: [],
  };
}

function legacyTreeFromRows(rows, mode, taskFormat) {
  var items = [];
  var parent = null;
  var previousBanner;
  for (var i = 0; i < rows.length; i += 1) {
    var row = rows[i];
    if (previousBanner !== row.source_block_banner_row_number) {
      parent = null;
      previousBanner = row.source_block_banner_row_number;
    }
    var task = legacyNorm(row.task);
    if (!task || legacyIsReportMetaTask(task)) {
      continue;
    }
    if (row.is_parent) {
      parent = legacyToTaskItem(row, taskFormat);
      items.push(parent);
      continue;
    }
    var entry = legacyToTaskItem(row, taskFormat);
    if (parent) {
      parent.children.push(entry);
    } else {
      items.push(entry);
    }
  }
  return items.filter(function (item) {
    return (
      item.children.length > 0 || mode === 'plan' || !legacyIsParentTask(item.task)
    );
  });
}

function legacyBuildTreeFromAccepted(sourceRows, acceptedRows, taskFormat) {
  var tree = [];
  var parent = null;
  var previousBanner;
  for (var i = 0; i < sourceRows.length; i += 1) {
    var row = sourceRows[i];
    if (previousBanner !== row.source_block_banner_row_number) {
      parent = null;
      previousBanner = row.source_block_banner_row_number;
    }
    if (!row.task || isExcludedReportMetaRow(row)) {
      continue;
    }
    if (row.is_parent) {
      parent = legacyToTaskItem(row, taskFormat);
      continue;
    }
    if (acceptedRows.indexOf(row) === -1) {
      continue;
    }
    var item = legacyToTaskItem(row, taskFormat);
    if (parent) {
      if (tree.indexOf(parent) === -1) {
        tree.push(parent);
      }
      parent.children.push(item);
    } else {
      tree.push(item);
    }
  }
  return tree;
}

function legacyContextTask(row, taskFormat) {
  return {
    task: legacyNorm(row.task),
    link: legacyNorm(row.link),
    parent_task: row.parent_task || null,
    is_parent: Boolean(row.is_parent),
    source_format: row.source_format || taskFormat,
    source_order: Number(row.source_order || 0) || null,
    statuses: {
      task: legacyNorm(row.task_status) || null,
      file: legacyNorm(row.file_status) || null,
      review: legacyNorm(row.review_status) || null,
      delivery: legacyNorm(row.delivery_status) || null,
      implementation: legacyNorm(row.implementation_status) || null,
    },
    dates: {
      start: legacyNorm(row.start_date) || null,
      end: legacyNorm(row.end_date) || null,
      approval: legacyNorm(row.approval_date) || null,
      delivery: legacyNorm(row.delivery_date) || null,
      implementation: legacyNorm(row.implementation_date) || null,
      done: legacyNorm(row.done_date) || null,
    },
    executor: legacyNorm(row.executor) || null,
    comment: legacyNorm(row.comment) || null,
    waiting_reasons: legacyDetectClientWaitReasons(row),
  };
}

function legacyBuildStatusGroups(rows, field, dimension) {
  var keys = [];
  var groups = {};
  var meaningful = legacyMeaningfulRows(rows);
  for (var i = 0; i < meaningful.length; i += 1) {
    var row = meaningful[i];
    var value = legacyNorm(row[field]);
    if (!value) {
      continue;
    }
    var key = legacyLower(value);
    if (keys.indexOf(key) === -1) {
      keys.push(key);
      groups[key] = { status: value, dimension: dimension, count: 0, tasks: [] };
    }
    var group = groups[key];
    group.count += 1;
    group.tasks.push({
      task: row.task,
      link: row.link || '',
      parent_task: row.parent_task || null,
    });
  }
  return keys
    .map(function (key) {
      return groups[key];
    })
    .sort(function (a, b) {
      return a.status.localeCompare(b.status, 'ru', { sensitivity: 'base' });
    });
}

function legacyExtractTrackerYear(value) {
  var text = legacyNorm(value);
  var match = text.match(/^(\d{4})-\d{2}-\d{2}/);
  if (match) {
    return Number(match[1]);
  }
  match = text.match(/^\d{1,2}[./-]\d{1,2}[./-](\d{4})$/);
  return match ? Number(match[1]) : null;
}

/* Row mappers ------------------------------------------------------------ */

function mapTrackerRow(row, index, schema) {
  return {
    source_format: 'tracker',
    source_order: index + 1,
    work_month: legacyNorm(row && row[0]),
    task: legacyNorm(row && row[1]),
    start_date: legacyNorm(row && row[2]),
    end_date: legacyNorm(row && row[3]),
    task_status: legacyNorm(row && row[schema.task_status_col.charCodeAt(0) - 65]),
    link: legacyNorm(row && row[schema.deliverable_ref_col.charCodeAt(0) - 65]),
    file_status: legacyNorm(row && row[6]),
    approval_date: legacyNorm(row && row[7]),
    implementation_status: legacyNorm(row && row[8]),
    implementation_date: legacyNorm(row && row[9]),
    review_status: '',
    delivery_status: '',
    delivery_date: '',
    done_date: '',
    executor: '',
    comment: '',
    date: legacyNorm((row && row[3]) || (row && row[2])),
    is_parent: legacyIsParentTask(row && row[1]),
  };
}

function mapTrackerBlockRows(block, schema) {
  return legacyAttachParentContext(
    block.rows.map(function (row, index) {
      return mapTrackerRow(row, index, schema);
    }).filter(function (row) {
      return row.task;
    })
  );
}

/** Legacy П layout: A task, B link, C task status, ... (tasks-normalize mapPlan). */
function mapLegacyPlanRow(row, index) {
  return {
    source_format: 'plan',
    source_order: index + 1,
    task: legacyNorm(row && row[0]),
    link: legacyNorm(row && row[1]),
    task_status: legacyNorm(row && row[2]),
    review_status: legacyNorm(row && row[3]),
    delivery_status: legacyNorm(row && row[4]),
    delivery_date: legacyNorm(row && row[5]),
    executor: legacyNorm(row && row[6]),
    done_date: legacyNorm(row && row[7]),
    comment: legacyNorm(row && row[8]),
    file_status: '',
    approval_date: '',
    implementation_status: '',
    implementation_date: '',
    start_date: '',
    end_date: '',
    date: legacyNorm((row && row[7]) || (row && row[5])),
    is_parent: legacyIsParentTask(row && row[0]),
  };
}

/** Observed real П layout (header-evidenced task_leading roles). */
function mapObservedPlanRow(row, index, auxiliaryRoles) {
  return {
    source_format: 'plan',
    source_order: index + 1,
    task: legacyNorm(row && row[0]),
    start_date: legacyNorm(row && row[1]),
    end_date: legacyNorm(row && row[2]),
    task_status: legacyNorm(row && row[3]),
    link: legacyNorm(row && row[4]),
    executor: auxiliaryRoles.executor ? legacyNorm(row && row[5]) : '',
    file_status: legacyNorm(row && row[6]),
    approval_date: auxiliaryRoles.approval_date ? legacyNorm(row && row[7]) : '',
    implementation_status: auxiliaryRoles.implementation_status ? legacyNorm(row && row[8]) : '',
    implementation_date: auxiliaryRoles.implementation_date ? legacyNorm(row && row[9]) : '',
    review_status: '',
    delivery_status: '',
    delivery_date: '',
    done_date: '',
    comment: '',
    date: legacyNorm((row && row[2]) || (row && row[1])),
    is_parent: legacyIsParentTask(row && row[0]),
  };
}

/* Business classification (tasks-normalize lines after period selection) -------- */

function sumGroupCounts(groups, kind) {
  var total = 0;
  for (var i = 0; i < groups.length; i += 1) {
    if (groups[i].kind === kind) {
      total += groups[i].count;
    }
  }
  return total;
}

function buildClassifiedTasksItem(ctx, state) {
  var taskFormat = state.task_format;
  var selectedMonth = state.selected_month;
  var warnings = state.warnings;
  var currentRows = state.current_rows;
  var nextRows = state.next_rows;
  if (state.include_completed_monthly_report === true) {
    // Historical reports establish monthly deliverables in completed work.
    currentRows = currentRows.map(function (row) {
      return isCompletedMonthlyReport(row) ? Object.assign({}, row, { admitted_monthly_report: true }) : row;
    });
  }

  var currentBusinessRows = legacyMeaningfulRows(currentRows);
  var nextBusinessRows = legacyMeaningfulRows(nextRows);

  var completedRows = currentBusinessRows.filter(hasCompletedTaskStatus);
  var completed = legacyBuildTreeFromAccepted(currentRows, completedRows, taskFormat);

  var waitingRows = currentBusinessRows.filter(function (row) {
    return !row.admitted_monthly_report && legacyDetectClientWaitReasons(row).length > 0;
  });
  var waitingClient = legacyBuildTreeFromAccepted(currentRows, waitingRows, taskFormat);

  var reasonKeys = [];
  var reasonGroups = {};
  for (var w = 0; w < waitingRows.length; w += 1) {
    var reasons = legacyDetectClientWaitReasons(waitingRows[w]);
    for (var r = 0; r < reasons.length; r += 1) {
      var reason = reasons[r];
      if (reasonKeys.indexOf(reason.key) === -1) {
        reasonKeys.push(reason.key);
        reasonGroups[reason.key] = {
          key: reason.key,
          label: reason.label,
          kind: reason.kind,
          rows: [],
        };
      }
      reasonGroups[reason.key].rows.push(waitingRows[w]);
    }
  }

  var priority = { approval: 1, response: 2, implementation: 3, other: 4 };
  var waitingClientGroups = reasonKeys
    .map(function (key) {
      return reasonGroups[key];
    })
    .sort(function (a, b) {
      var kindDiff = (priority[a.kind] || 99) - (priority[b.kind] || 99);
      if (kindDiff !== 0) {
        return kindDiff;
      }
      return a.label.localeCompare(b.label, 'ru', { sensitivity: 'base' });
    })
    .map(function (group) {
      var uniqueRows = taUnique(group.rows);
      return {
        key: group.key,
        label: group.label,
        kind: group.kind,
        count: uniqueRows.length,
        tasks: legacyBuildTreeFromAccepted(currentRows, uniqueRows, taskFormat),
      };
    });

  var planRows = nextRows.filter(function (row) {
    return row.task && !legacyIsReportMetaTask(row.task);
  });
  var nextPlan = legacyTreeFromRows(planRows, 'plan', taskFormat);

  var statusGroups = {
    task_status: legacyBuildStatusGroups(currentRows, 'task_status', 'task_status'),
    file_status: legacyBuildStatusGroups(currentRows, 'file_status', 'file_status'),
    review_status: legacyBuildStatusGroups(currentRows, 'review_status', 'review_status'),
    delivery_status: legacyBuildStatusGroups(
      currentRows,
      'delivery_status',
      'delivery_status'
    ),
    implementation_status: legacyBuildStatusGroups(
      currentRows,
      'implementation_status',
      'implementation_status'
    ),
  };

  var metrics = {
    current_tasks_total: currentBusinessRows.length,
    completed_tasks: completedRows.length,
    waiting_client_tasks: waitingRows.length,
    waiting_approval: sumGroupCounts(waitingClientGroups, 'approval'),
    waiting_response: sumGroupCounts(waitingClientGroups, 'response'),
    waiting_implementation: sumGroupCounts(waitingClientGroups, 'implementation'),
    waiting_other: sumGroupCounts(waitingClientGroups, 'other'),
    next_plan_tasks: nextBusinessRows.length,
    current_parent_groups: currentRows.filter(function (row) {
      return row.is_parent && !legacyIsReportMetaTask(row.task);
    }).length,
    next_parent_groups: nextRows.filter(function (row) {
      return row.is_parent && !legacyIsReportMetaTask(row.task);
    }).length,
    excluded_meta_rows_current: currentRows.filter(function (row) {
      return isExcludedReportMetaRow(row);
    }).length,
    excluded_meta_rows_next: nextRows.filter(function (row) {
      return legacyIsReportMetaTask(row.task);
    }).length,
  };

  var counts = {
    completed: completedRows.length,
    waiting_client: waitingRows.length,
    next_plan: nextBusinessRows.length,
  };

  var totalMeaningful =
    completedRows.length + waitingRows.length + nextBusinessRows.length;
  var finalStatus = totalMeaningful > 0 ? 'success' : 'empty';

  var toContext = function (row) {
    return legacyContextTask(row, taskFormat);
  };
  var notMeta = function (row) {
    return row.task && !isExcludedReportMetaRow(row);
  };

  var tasksContextV2 = {
    schema_version: '2.0',
    source: {
      format: taskFormat,
      spreadsheet_id: ctx.spreadsheet_id || null,
      spreadsheet_title: ctx.source_spreadsheet_title || '',
      sheet_name: ctx.task_sheet_name || '',
      source_url: ctx.task_sheet_url || null,
    },
    project: {
      name: ctx.project_name || '',
    },
    period: {
      selected_month: selectedMonth,
      current_from: state.current_from,
      current_to: state.current_to,
      next_from: state.next_from,
      next_to: state.next_to,
    },
    counts: counts,
    metrics: metrics,
    status_groups: statusGroups,
    completed: completed,
    waiting_client: waitingClient,
    waiting_client_groups: waitingClientGroups,
    next_plan: nextPlan,
    current_tasks: currentRows.filter(notMeta).map(toContext),
    next_tasks: nextRows.filter(notMeta).map(toContext),
    warnings: warnings.slice(),
  };
  if (state.next_selection) {
    tasksContextV2.period.next_selection = state.next_selection;
  }

  return Object.assign({}, ctx, {
    report_type: 'tasks',
    status: finalStatus,
    stage: 'tasks_normalized',
    error_code: null,
    message:
      finalStatus === 'success'
        ? 'Данные задач обработаны.'
        : 'Источник задач прочитан, но подходящих задач для отчёта не найдено.',
    tasks_ready: true,
    selected_month: selectedMonth,
    task_period_from: state.current_from,
    task_period_to: state.current_to,
    next_period_from: state.next_from,
    next_period_to: state.next_to,
    completed: completed,
    waiting_client: waitingClient,
    waiting_client_groups: waitingClientGroups,
    next_plan: nextPlan,
    counts: counts,
    metrics: metrics,
    status_groups: statusGroups,
    tasks_context_v2: tasksContextV2,
    warnings: warnings,
  });
}

/* ------------------------------------------------------------------------ */
/* Legacy structural slices (tasks-normalize block collection, row-numbered)        */
/* ------------------------------------------------------------------------ */

function isLegacyTrackerMarker(row) {
  return (
    LEGACY_MONTH_NAMES.indexOf(legacyLower(row && row[0])) !== -1 &&
    !legacyNorm(row && row[1])
  );
}

/**
 * tasks-normalize collectTrackerMonthBlocks over values.slice(1), returning absolute
 * 1-based row numbers. end_row_exclusive is the next marker row or total+1.
 */
function collectLegacyTrackerBlocks(values, monthName) {
  var blocks = [];
  for (var marker = 1; marker < values.length; marker += 1) {
    var mRow = values[marker];
    if (legacyLower(mRow && mRow[0]) !== monthName || legacyNorm(mRow && mRow[1])) {
      continue;
    }
    var end = values.length;
    for (var i = marker + 1; i < values.length; i += 1) {
      if (isLegacyTrackerMarker(values[i])) {
        end = i;
        break;
      }
    }
    var rows = values.slice(marker + 1, end);
    var years = [];
    var yearEvidence = [];
    for (var r = 0; r < rows.length; r += 1) {
      var cols = [2, 3, 7, 9];
      for (var c = 0; c < cols.length; c += 1) {
        var cell = rows[r] && rows[r][cols[c]];
        var rowYear = legacyExtractTrackerYear(cell);
        if (rowYear) {
          if (years.indexOf(rowYear) === -1) {
            years.push(rowYear);
          }
          yearEvidence.push({
            row_number: marker + 2 + r,
            a1: taColLetter(cols[c]) + String(marker + 2 + r),
            year: rowYear,
            strict_calendar_date_valid: isStrictCalendarDateText(legacyNorm(cell)),
          });
        }
      }
    }
    blocks.push({
      marker_row_number: marker + 1,
      first_slice_row_number: marker + 2,
      end_row_exclusive: end + 1,
      rows: rows,
      years: years,
      year_evidence: yearEvidence,
    });
  }
  return blocks;
}

/** tasks-normalize П block collection over values.slice(1) (header regex on A). */
function collectLegacyPlanBlocks(values) {
  var blocks = [];
  for (var i = 1; i < values.length; i += 1) {
    var task = legacyNorm(values[i] && values[i][0]);
    var match = task.match(LEGACY_PLAN_HEADER_REGEX);
    if (!match) {
      continue;
    }
    var end = values.length;
    for (var j = i + 1; j < values.length; j += 1) {
      if (LEGACY_PLAN_HEADER_REGEX.test(legacyNorm(values[j] && values[j][0]))) {
        end = j;
        break;
      }
    }
    blocks.push({
      marker_row_number: i + 1,
      first_slice_row_number: i + 2,
      end_row_exclusive: end + 1,
      work_month_number: Number(match[1]),
      period_from: legacyIsoFromRuDate(match[2]),
      period_to: legacyIsoFromRuDate(match[3]),
      rows: values.slice(i + 1, end),
    });
  }
  return blocks;
}

/** Strict DD.MM.YYYY / YYYY-MM-DD (optionally ISO-prefixed) calendar check. */
function isStrictCalendarDateText(text) {
  var y;
  var m;
  var d;
  var dot = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  var iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (dot) {
    d = Number(dot[1]);
    m = Number(dot[2]);
    y = Number(dot[3]);
  } else if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else {
    return false;
  }
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) {
    return false;
  }
  var dim = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  if (m === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0)) {
    dim = 29;
  }
  return d <= dim;
}

function summarizeLegacyBlock(block) {
  var out = {
    marker_row_number: block.marker_row_number,
    first_slice_row_number: block.first_slice_row_number,
    last_slice_row_number: block.end_row_exclusive - 1,
    slice_row_count: block.rows.length,
  };
  if (taHasOwn(block, 'years')) {
    out.years = block.years.slice();
    out.year_evidence = block.year_evidence.slice();
  }
  if (taHasOwn(block, 'period_from')) {
    out.work_month_number = block.work_month_number;
    out.period_from = block.period_from;
    out.period_to = block.period_to;
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Recognizer-evidence checks                                               */
/* ------------------------------------------------------------------------ */

function blockHasValuesOnlyNoteRows(block) {
  var rows = Array.isArray(block.content_rows) ? block.content_rows : [];
  for (var i = 0; i < rows.length; i += 1) {
    if (rows[i] && rows[i].row_role === 'in_block_subheading_or_note') {
      return true;
    }
  }
  return false;
}

function findBlockByBannerRow(partition, rowNumber) {
  for (var i = 0; i < partition.blocks.length; i += 1) {
    if (partition.blocks[i].banner_row_number === rowNumber) {
      return partition.blocks[i];
    }
  }
  return null;
}

function isBareMonthBlock(block, calendarMonth) {
  var h = block && block.heading;
  return Boolean(
    h &&
      h.heading_kind === 'named_month_without_year' &&
      h.ambiguity_codes.indexOf('BARE_MONTH_HEADING') !== -1 &&
      h.calendar_month === calendarMonth
  );
}

/**
 * Proves that a legacy tasks-normalize row slice equals one recognizer block and that
 * the block carries no newly recognized boundary, style or row-policy hazard.
 */
function verifyLegacySliceAgainstPartition(legacyBlock, partition, taskFormat) {
  var block = findBlockByBannerRow(partition, legacyBlock.marker_row_number);
  var base = {
    ok: false,
    reason_code: null,
    unresolved_decisions: [],
    marker_row_number: legacyBlock.marker_row_number,
    recognizer_block_index: block ? block.block_index : null,
  };
  if (!block) {
    base.reason_code = 'LEGACY_SLICE_MISMATCH';
    base.unresolved_decisions = ['POLICY-02'];
    return base;
  }
  var legacyLast = legacyBlock.end_row_exclusive - 1;
  if (block.block_end_row < legacyLast) {
    base.reason_code = 'LEGACY_SLICE_WOULD_ABSORB_NEW_BOUNDARY';
    base.unresolved_decisions = ['POLICY-02'];
    return base;
  }
  if (block.block_end_row > legacyLast) {
    base.reason_code = 'LEGACY_SLICE_MISMATCH';
    base.unresolved_decisions = ['POLICY-02'];
    return base;
  }
  var following = partition.blocks[block.block_index + 1] || null;
  if (following) {
    var followingIsLegacyBoundary =
      following.banner_row_number === legacyBlock.end_row_exclusive &&
      (taskFormat === 'plan'
        ? following.heading.matches_oct9_diagnostic_regex === true
        : following.heading.heading_kind === 'named_month_without_year');
    if (!followingIsLegacyBoundary) {
      base.reason_code = 'LEGACY_SLICE_WOULD_ABSORB_NEW_BOUNDARY';
      base.unresolved_decisions = ['POLICY-02'];
      return base;
    }
  }
  if (
    block.style_boundary_uncertainty === true ||
    block.adjacent_empty_banner_ambiguity === true ||
    blockHasValuesOnlyNoteRows(block)
  ) {
    base.reason_code = 'STYLE_BOUNDARY_UNCERTAIN';
    base.unresolved_decisions = ['POLICY-02'];
    return base;
  }
  if (block.row_anomalies.length > 0 || block.cross_month_row_numbers.length > 0) {
    base.reason_code = 'SELECTED_BLOCK_HAS_UNRESOLVED_ROW_POLICY';
    base.unresolved_decisions = ['POLICY-03'];
    return base;
  }
  base.ok = true;
  return base;
}

var TA_STYLE_ONLY_AMBIGUITY_CODES = [
  'MISSING_STYLE_METADATA_VALUES_ONLY',
  'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER',
];

var TA_BLOCKING_AMBIGUITY_CODES = [
  'TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE',
  'EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER',
];

/**
 * Characterized legacy П parent rows (R1b). Returns the parent row numbers when
 * the ONLY source of a block's values-only style uncertainty is A-only rows
 * that tasks-normalize treats as parent groups: colon-terminated (tasks-normalize
 * isParentTask) and not recognized as any heading by the accepted recognizer
 * (so substream / supplemental banners still act as boundaries). Otherwise
 * returns null. This is not an owner-approved rule; it preserves tasks-normalize.
 */
function characterizedParentRowsForBlock(block, values, recognizer) {
  if (!block || block.style_boundary_uncertainty !== true) {
    return null;
  }
  if (block.block_kind !== 'recognized_heading' || block.adjacent_empty_banner_ambiguity) {
    return null;
  }
  for (var b = 0; b < TA_BLOCKING_AMBIGUITY_CODES.length; b += 1) {
    if (block.ambiguity_codes.indexOf(TA_BLOCKING_AMBIGUITY_CODES[b]) !== -1) {
      return null;
    }
  }
  var noteRows = [];
  var rows = Array.isArray(block.content_rows) ? block.content_rows : [];
  for (var i = 0; i < rows.length; i += 1) {
    if (rows[i] && rows[i].row_role === 'in_block_subheading_or_note') {
      noteRows.push(rows[i].row_number);
    }
  }
  if (noteRows.length === 0 || !sameNumberSets(noteRows, block.unverified_a_only_row_numbers)) {
    return null;
  }
  for (var n = 0; n < noteRows.length; n += 1) {
    var raw = values[noteRows[n] - 1];
    if (!Array.isArray(raw) || typeof raw[0] !== 'string') {
      return null;
    }
    for (var c = 1; c < raw.length; c += 1) {
      if (!taIsEmptyCell(raw[c])) {
        return null;
      }
    }
    if (!legacyIsParentTask(raw[0])) {
      return null;
    }
    if (recognizer.recognizeTrackerHeading(raw[0], { format: 'plan' }).recognized !== false) {
      return null;
    }
  }
  return noteRows;
}

/**
 * Builds a partition view in which qualifying blocks have their parent-row
 * style uncertainty marked as characterized (role
 * 'characterized_legacy_parent_row'). The original partition is untouched and
 * remains the primary evidence. Returns null when no block qualifies.
 */
function buildCharacterizedParentView(partition, values, recognizer) {
  var qualifying = [];
  var viewBlocks = partition.blocks.map(function (block) {
    var parentRows = characterizedParentRowsForBlock(block, values, recognizer);
    if (parentRows === null) {
      return block;
    }
    qualifying.push({
      block_index: block.block_index,
      banner_row_number: block.banner_row_number,
      parent_row_numbers: parentRows.slice(),
    });
    var clone = Object.assign({}, block);
    clone.style_boundary_uncertainty = false;
    clone.unverified_a_only_row_numbers = [];
    clone.ambiguity_codes = block.ambiguity_codes.filter(function (code) {
      return TA_STYLE_ONLY_AMBIGUITY_CODES.indexOf(code) === -1;
    });
    clone.unresolved_fields = block.unresolved_fields.filter(function (field) {
      return field !== 'style_boundary_verification';
    });
    clone.content_rows = block.content_rows.map(function (row) {
      if (parentRows.indexOf(row.row_number) === -1) {
        return row;
      }
      return Object.assign({}, row, { row_role: 'characterized_legacy_parent_row' });
    });
    return clone;
  });
  if (qualifying.length === 0) {
    return null;
  }
  return {
    partition: Object.assign({}, partition, { blocks: viewBlocks }),
    qualifying_blocks: qualifying,
  };
}

function parentRowsForBanner(view, bannerRow) {
  if (!view) {
    return [];
  }
  for (var i = 0; i < view.qualifying_blocks.length; i += 1) {
    if (view.qualifying_blocks[i].banner_row_number === bannerRow) {
      return view.qualifying_blocks[i].parent_row_numbers.slice();
    }
  }
  return [];
}

/** Candidate buckets other than `yearless` that compete with a bare month. */
var TA_NON_YEARLESS_BUCKETS = [
  'primary',
  'supplemental',
  'substream',
  'unnumbered_substream_neighbors',
  'styled_subbanner_neighbors',
  'unanchored_ordinal',
  'cross_month_explicit_overlap',
  'invalid_date_headings',
];

function trackerCompetingCandidateRows(inspection, calendarMonth) {
  var rows = [];
  var cands = inspection && inspection.candidates ? inspection.candidates : {};
  for (var b = 0; b < TA_NON_YEARLESS_BUCKETS.length; b += 1) {
    var bucket = cands[TA_NON_YEARLESS_BUCKETS[b]] || [];
    for (var i = 0; i < bucket.length; i += 1) {
      rows.push(bucket[i].banner_row_number);
    }
  }
  var yearless = cands.yearless || [];
  for (var y = 0; y < yearless.length; y += 1) {
    if (!isBareMonthBlock(yearless[y], calendarMonth)) {
      rows.push(yearless[y].banner_row_number);
    }
  }
  return taUnique(rows).sort(function (a, b) {
    return a - b;
  });
}

function bareMonthBannerRows(partition, calendarMonth) {
  var rows = [];
  for (var i = 0; i < partition.blocks.length; i += 1) {
    if (isBareMonthBlock(partition.blocks[i], calendarMonth)) {
      rows.push(partition.blocks[i].banner_row_number);
    }
  }
  return rows;
}

function sameNumberSets(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  var sa = a.slice().sort(function (x, y) {
    return x - y;
  });
  var sb = b.slice().sort(function (x, y) {
    return x - y;
  });
  for (var i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates the characterized bare-month Tracker compatibility for one month
 * name. Returns legacy candidates plus the first hazard found (if any).
 */
function evaluateTrackerMonthCompatibility(values, partition, inspection, monthNum) {
  var monthName = LEGACY_MONTH_NAMES[monthNum - 1];
  var legacyBlocks = collectLegacyTrackerBlocks(values, monthName);
  var recognizerRows = bareMonthBannerRows(partition, monthNum);
  var legacyRows = legacyBlocks.map(function (b) {
    return b.marker_row_number;
  });
  var competing = trackerCompetingCandidateRows(inspection, monthNum);
  var result = {
    month_name: monthName,
    legacy_blocks: legacyBlocks,
    legacy_marker_rows: legacyRows,
    recognizer_bare_month_rows: recognizerRows,
    competing_candidate_banner_rows: competing,
    verifications: [],
    hazard: null,
  };
  if (competing.length > 0) {
    result.hazard = {
      reason_code: 'COMPETING_NEWLY_RECOGNIZED_CANDIDATES',
      unresolved_decisions: ['POLICY-02'],
    };
    return result;
  }
  if (!sameNumberSets(legacyRows, recognizerRows)) {
    result.hazard = {
      reason_code: 'LEGACY_CANDIDATE_SET_MISMATCH',
      unresolved_decisions: ['POLICY-02'],
    };
    return result;
  }
  for (var i = 0; i < legacyBlocks.length; i += 1) {
    var v = verifyLegacySliceAgainstPartition(legacyBlocks[i], partition, 'tracker');
    result.verifications.push(v);
    if (!v.ok && result.hazard === null) {
      result.hazard = {
        reason_code: v.reason_code,
        unresolved_decisions: v.unresolved_decisions.slice(),
      };
    }
    for (var e = 0; e < legacyBlocks[i].year_evidence.length; e += 1) {
      if (
        !legacyBlocks[i].year_evidence[e].strict_calendar_date_valid &&
        result.hazard === null
      ) {
        result.hazard = {
          reason_code: 'LEGACY_YEAR_EVIDENCE_INVALID_DATE',
          unresolved_decisions: ['POLICY-03'],
        };
      }
    }
  }
  return result;
}

/** tasks-normalize selectTrackerMonthBlock on verified legacy candidates. */
function selectLegacyTrackerBlock(legacyBlocks, targetYear) {
  if (legacyBlocks.length === 0) {
    return { status: 'not_found', block: null };
  }
  var exact = legacyBlocks.filter(function (b) {
    return b.years.indexOf(targetYear) !== -1;
  });
  if (exact.length === 1) {
    return { status: 'ok', block: exact[0] };
  }
  if (exact.length > 1) {
    return { status: 'ambiguous', block: null };
  }
  if (legacyBlocks.length === 1 && legacyBlocks[0].years.length === 0) {
    return { status: 'fallback', block: legacyBlocks[0] };
  }
  return { status: 'not_found', block: null };
}

/* Source-evidenced Tracker selection ------------------------------------ */

function isEmptyOrdinalTrackerBlock(block) {
  return block.heading.heading_kind === 'ordinal_month_only' && block.is_empty_stub_block;
}

function trackerWorkingOrdinal(block) {
  var headingOrdinal = block.heading.ordinal_month;
  var rows = block.content_rows.filter(function (row) { return row.has_task_text; });
  var rowOrdinal = rows.length ? rows[0].working_month_ordinal : null;
  if (headingOrdinal !== null) {
    return rows.every(function (row) {
      return row.working_month_ordinal === null || row.working_month_ordinal === headingOrdinal;
    }) ? headingOrdinal : null;
  }
  return rowOrdinal !== null && rows.every(function (row) {
    return row.working_month_ordinal === rowOrdinal;
  }) ? rowOrdinal : null;
}

function trackerCalendarMonths(heading) {
  if (heading.is_substream || heading.is_supplemental) return [];
  if (heading.ambiguity_codes.indexOf('YEAR_OUT_OF_RANGE') !== -1 ||
      heading.ambiguity_codes.indexOf('INVERTED_EXPLICIT_DATE_RANGE') !== -1) return [];
  if (heading.calendar_month !== null &&
      (heading.heading_kind === 'named_month_with_year' || heading.heading_kind === 'named_month_without_year')) {
    return [heading.calendar_month];
  }
  var pair = heading.paired_calendar_months;
  return pair && pair.length === 2 && pair[1] === pair[0] % 12 + 1 ? pair : [];
}

function trackerFullYears(block) {
  var years = block.observed_year_months.map(function (ym) { return Number(ym.slice(0, 4)); });
  var heading = block.heading;
  if (!trackerCalendarMonths(heading).length && heading.date_range_valid !== true) return taUnique(years);
  return taUnique(years.concat(heading.syntactic_year_month_hints.map(function (ym) {
    return Number(ym.slice(0, 4));
  }), heading.calendar_year === null ? [] : [heading.calendar_year]));
}

function trackerBlockDates(block, sheetYears) {
  var localYears = trackerFullYears(block);
  var observed = block.observed_year_months.slice();
  var resolved = [];
  var unresolved = [];
  var rows = new Map(block.content_rows.map(function (row) { return [row.row_number, row]; }));
  block.row_anomalies.forEach(function (anomaly) {
    var row = rows.get(anomaly.row_number);
    var shortDate = /^(\d{2}\.\d{2}\.)(\d{2})$/.exec(legacyNorm(row.cells[anomaly.column]));
    if (!shortDate) {
      unresolved.push(Object.assign({}, anomaly));
      return;
    }
    var hasYearSuffix = function (year) { return year % 100 === Number(shortDate[2]); };
    var localMatches = localYears.filter(hasYearSuffix);
    var matches = localMatches.length ? localMatches : sheetYears.filter(hasYearSuffix);
    var expanded = matches.length === 1 ? shortDate[1] + matches[0] : null;
    if (!expanded || !isStrictCalendarDateText(expanded)) {
      unresolved.push(Object.assign({}, anomaly, {
        code: expanded ? 'INVALID_CALENDAR_DATE_CELL' : 'TRACKER_SHORT_YEAR_NEEDS_SOURCE_EVIDENCE',
      }));
      return;
    }
    var isoDate = legacyIsoFromRuDate(expanded);
    observed.push(isoDate.slice(0, 7));
    resolved.push({ row_number: row.row_number, column: anomaly.column, iso_date: isoDate });
  });
  return { observed_months: taUnique(observed), resolved: resolved, unresolved: unresolved };
}

function trackerStartYears(block, calendarMonths, dateEvidence) {
  if (!calendarMonths.length) return [];
  var heading = block.heading;
  var absoluteHints = heading.syntactic_year_month_hints.slice();
  if (!absoluteHints.length && heading.calendar_year !== null) {
    absoluteHints.push(String(heading.calendar_year) + '-' + taPad2(calendarMonths[0]));
  }
  function startYear(ym) {
    var month = Number(ym.slice(5, 7));
    return Number(ym.slice(0, 4)) - (month < calendarMonths[0] ? 1 : 0);
  }
  var matchingRowMonths = dateEvidence.observed_months.filter(function (ym) {
    return calendarMonths.indexOf(Number(ym.slice(5, 7))) !== -1;
  });
  var anchored = taUnique(absoluteHints.concat(matchingRowMonths).map(startYear));
  if (anchored.length || calendarMonths.length !== 1) return anchored;
  // Some single-month blocks contain only carryover dates from other months.
  // A December/January carryover alone cannot pin the heading's year.
  var boundaryMonth = calendarMonths[0] === 1 ? 12 : calendarMonths[0] === 12 ? 1 : null;
  if (dateEvidence.observed_months.some(function (ym) { return Number(ym.slice(5, 7)) === boundaryMonth; })) return [];
  return taUnique(dateEvidence.observed_months.map(function (ym) { return Number(ym.slice(0, 4)); }));
}

function trackerAutomaticBlocks(partition) {
  var blocks = partition.blocks.filter(function (block) { return !isEmptyOrdinalTrackerBlock(block); });
  var sheetYears = taUnique(blocks.flatMap(trackerFullYears));
  var ordinalCounts = new Map();
  var entries = blocks.map(function (block, index) {
    var months = trackerCalendarMonths(block.heading);
    var dates = trackerBlockDates(block, sheetYears);
    var ordinal = trackerWorkingOrdinal(block);
    if (ordinal !== null) ordinalCounts.set(ordinal, (ordinalCounts.get(ordinal) || 0) + 1);
    return {
      block: block,
      position: index,
      ordinal: ordinal,
      months: months,
      years: trackerStartYears(block, months, dates),
      dates: dates,
    };
  });
  entries.forEach(function (entry) { entry.unique_ordinal = ordinalCounts.get(entry.ordinal) === 1; });
  return entries;
}

function trackerAutomaticCandidates(blocks, inspection, requestedMonth) {
  var month = Number(requestedMonth.slice(5, 7));
  var rows = trackerCompetingCandidateRows(inspection, month).concat(
    blocks.filter(function (entry) { return entry.months.indexOf(month) !== -1; })
      .map(function (entry) { return entry.block.banner_row_number; })
  );
  return blocks.filter(function (entry) {
    if (rows.indexOf(entry.block.banner_row_number) === -1) return false;
    if (entry.months.indexOf(month) === -1) return !entry.months.length;
    var year = Number(requestedMonth.slice(0, 4)) - (month < entry.months[0] ? 1 : 0);
    return !entry.years.length || entry.years.indexOf(year) !== -1;
  });
}

function trackerOrdinalNeighbor(first, second, difference) {
  return first.ordinal !== null && second.ordinal === first.ordinal + difference &&
    Math.abs(first.position - second.position) === 1;
}

function trackerBlockHazard(entry) {
  var block = entry.block;
  if (block.style_boundary_uncertainty || block.adjacent_empty_banner_ambiguity || blockHasValuesOnlyNoteRows(block)) {
    return 'STYLE_BOUNDARY_UNCERTAIN';
  }
  if (entry.dates.unresolved.some(function (anomaly) { return anomaly.code === 'TRACKER_SHORT_YEAR_NEEDS_SOURCE_EVIDENCE'; })) {
    return 'TRACKER_SHORT_YEAR_NEEDS_SOURCE_EVIDENCE';
  }
  if (entry.dates.unresolved.length) return 'SELECTED_BLOCK_HAS_UNRESOLVED_ROW_POLICY';
  if (entry.years.length > 1) return 'TRACKER_PERIOD_YEAR_CONFLICT';
  if (block.observed_row_ordinals.length > 1 ||
    (block.heading.ordinal_month !== null && block.observed_row_ordinals.length && entry.ordinal === null)) {
    return 'TRACKER_WORKING_ORDINAL_CONFLICT';
  }
  return null;
}

function selectAutomaticTrackerCurrent(candidates, legacyFallbackRow) {
  var dated = candidates.filter(function (entry) { return entry.months.length && entry.years.length === 1; });
  if (dated.length === 1) {
    // A neighboring pure ordinal can be recognized as a different working
    // block without projecting the requested calendar month onto its heading.
    candidates = candidates.filter(function (entry) {
      return entry.block.heading.heading_kind !== 'ordinal_month_only' ||
        (!trackerOrdinalNeighbor(dated[0], entry, 1) && !trackerOrdinalNeighbor(dated[0], entry, -1));
    });
  }
  if (!candidates.length) return { status: 'not_found', reason_code: 'NO_MATCHING_CANDIDATES', candidates: candidates };
  if (candidates.length !== 1 || !candidates[0].months.length) {
    return { status: 'unresolved', reason_code: 'TRACKER_CURRENT_BLOCK_AMBIGUOUS', candidates: candidates };
  }
  var candidate = candidates[0];
  var hazard = trackerBlockHazard(candidate);
  var fallback = candidate.block.banner_row_number === legacyFallbackRow;
  if (hazard || (!candidate.years.length && !fallback)) {
    return { status: 'unresolved', reason_code: hazard || 'TRACKER_CURRENT_YEAR_NEEDS_SOURCE_EVIDENCE', candidates: candidates };
  }
  return { status: 'ok', entry: candidate, fallback: fallback, candidates: candidates };
}

function selectAutomaticTrackerNext(current, candidates, requestedMonth, legacyFallbackRow) {
  candidates = candidates.filter(function (entry) {
    return entry !== current && (entry.block.heading.heading_kind !== 'ordinal_month_only' ||
      !trackerOrdinalNeighbor(current, entry, -1));
  });
  if (!candidates.length) return { status: 'not_found', reason_code: 'TRACKER_NEXT_BLOCK_NOT_FOUND', candidates: candidates };
  var byOrdinal = candidates.filter(function (entry) { return trackerOrdinalNeighbor(current, entry, 1); });
  var ordinalSelects = byOrdinal.length === 1 && candidates.every(function (entry) {
    return entry.ordinal !== null && (entry.months.length || entry.block.heading.heading_kind === 'ordinal_month_only') &&
      (entry === byOrdinal[0] || entry.ordinal !== byOrdinal[0].ordinal);
  });
  var candidate = ordinalSelects ? byOrdinal[0] : candidates.length === 1 ? candidates[0] : null;
  var hazard = candidate ? trackerBlockHazard(candidate) : null;
  var month = Number(requestedMonth.slice(5, 7));
  var monthsAgree = candidate && (candidate.months.indexOf(month) !== -1 ||
    (ordinalSelects && candidate.block.heading.heading_kind === 'ordinal_month_only'));
  if (monthsAgree && current.months.length === 2 && candidate.months.length === 2) {
    monthsAgree = candidate.months[0] === current.months[1];
  }
  // For a single explicitly dated calendar-month block, the dates and
  // heading identify the plan even if working ordinals reset, skip or are
  // separated by blocks for another year.
  var ordinalRequired = candidate && (candidate.months.length !== 1 || current.months.length === 2 ||
    (!candidate.years.length && candidate.ordinal !== null && current.ordinal !== null));
  if (!candidate || !monthsAgree || (ordinalRequired && !ordinalSelects) || hazard) {
    return { status: 'unresolved', reason_code: hazard || 'TRACKER_NEXT_BLOCK_AMBIGUOUS', candidates: candidates };
  }
  if (candidate.months.length === 2 && !candidate.years.length && candidate.dates.observed_months.length) {
    return { status: 'unresolved', reason_code: 'TRACKER_NEXT_PERIOD_DATE_CONFLICT', candidates: candidates };
  }
  var ordinalDateEvidence = false;
  if (!candidate.months.length && candidate.dates.observed_months.length) {
    var ordinalMonths = candidate.dates.observed_months;
    ordinalDateEvidence = ordinalMonths.indexOf(requestedMonth) !== -1 && !ordinalMonths.some(function (ym) {
      return Number(ym.slice(5, 7)) === month && ym !== requestedMonth;
    });
    if (!ordinalDateEvidence) {
      return { status: 'unresolved', reason_code: 'TRACKER_NEXT_ORDINAL_DATE_CONFLICT', candidates: candidates };
    }
  }
  var hasYearEvidence = candidate.years.length > 0 || ordinalDateEvidence || (ordinalSelects && current.years.length === 1 &&
    current.unique_ordinal && candidate.unique_ordinal);
  if (!hasYearEvidence && (ordinalRequired || candidate.block.banner_row_number !== legacyFallbackRow)) {
    return { status: 'unresolved', reason_code: 'TRACKER_NEXT_YEAR_NEEDS_SOURCE_EVIDENCE', candidates: candidates };
  }
  return {
    status: 'ok', entry: candidate,
    via_ordinal: ordinalSelects && (ordinalRequired || candidates.length > 1),
    fallback: !hasYearEvidence, candidates: candidates,
  };
}

function summarizeAutomaticTrackerSelection(selection) {
  var entry = selection.entry;
  return {
    status: selection.status,
    reason_code: selection.reason_code || null,
    marker_row_number: entry ? entry.block.banner_row_number : null,
    working_month_ordinal: entry ? entry.ordinal : null,
    via_ordinal: selection.via_ordinal === true,
    candidate_banner_rows: selection.candidates.map(function (candidate) { return candidate.block.banner_row_number; }),
  };
}

function mapAutomaticTrackerBlock(entry, values, schema) {
  var coordinates = [];
  var rows = entry.block.content_rows.filter(function (row) { return row.has_task_text; })
    .map(function (row) {
      var raw = values[row.row_number - 1];
      coordinates.push({ source_order: row.row_number, row_number: row.row_number, raw_length: raw.length });
      return mapTrackerRow(raw, row.row_number - 1, schema);
    });
  return { rows: legacyAttachParentContext(rows), coordinates: coordinates };
}

/* ------------------------------------------------------------------------ */
/* Header discrimination helpers                                            */
/* ------------------------------------------------------------------------ */

var TA_WORKING_MONTH_LABELS = ['месяц работы', 'месяц работ', 'рабочий месяц'];
var TA_TRACKER_TASK_LABELS = [
  'задача',
  'задачи',
  'наименование задачи',
  'название задачи',
  'работа',
  'работы',
];
var TA_LEGACY_PLAN_HEADER_LABELS = [
  ['задача', 'задачи', 'наименование задачи', 'название задачи'],
  ['ссылка', 'ссылка на документ'],
  ['статус', 'статус по задаче', 'статус задачи'],
  ['статус проверки', 'проверка', 'ревью'],
  ['статус сдачи', 'доставка'],
  ['дата сдачи'],
  ['исполнитель'],
  ['дата выполнения'],
  ['комментарий', 'примечание'],
];

function firstNonEmptyRowIndex(values) {
  for (var i = 0; i < values.length; i += 1) {
    var row = values[i];
    if (!Array.isArray(row)) {
      continue;
    }
    for (var c = 0; c < row.length; c += 1) {
      if (!taIsEmptyCell(row[c])) {
        return i;
      }
    }
  }
  return -1;
}

function cellFoldIn(row, idx, labels) {
  var folded = taFold(row[idx]);
  return folded !== null && labels.indexOf(folded) !== -1;
}

/** Strict 2-column legacy Tracker header: A working month, B task, rest empty. */
function isShortTwoColumnTrackerHeader(row) {
  if (!Array.isArray(row) || row.length < 2) {
    return false;
  }
  if (!cellFoldIn(row, 0, TA_WORKING_MONTH_LABELS)) {
    return false;
  }
  if (!cellFoldIn(row, 1, TA_TRACKER_TASK_LABELS)) {
    return false;
  }
  for (var c = 2; c < row.length; c += 1) {
    if (!taIsEmptyCell(row[c])) {
      return false;
    }
  }
  return true;
}

/** Unambiguous legacy П header: A task, B link, C status, optional D..I. */
function isUnambiguousLegacyPlanHeader(row) {
  if (!Array.isArray(row) || row.length < 3) {
    return false;
  }
  for (var c = 0; c < row.length; c += 1) {
    var empty = taIsEmptyCell(row[c]);
    if (c <= 2) {
      if (empty || !cellFoldIn(row, c, TA_LEGACY_PLAN_HEADER_LABELS[c])) {
        return false;
      }
    } else if (c < TA_LEGACY_PLAN_HEADER_LABELS.length) {
      if (!empty && !cellFoldIn(row, c, TA_LEGACY_PLAN_HEADER_LABELS[c])) {
        return false;
      }
    } else if (!empty) {
      return false;
    }
  }
  return true;
}

function toObjectRows(values, startIdx) {
  var out = [];
  for (var i = startIdx; i < values.length; i += 1) {
    var raw = values[i];
    var cells = {};
    if (Array.isArray(raw)) {
      for (var c = 0; c < raw.length; c += 1) {
        cells[taColLetter(c)] = raw[c] === undefined ? null : raw[c];
      }
    }
    out.push({ row_number: i + 1, cells: cells });
  }
  return out;
}

function schemaRolesEqual(schema, roles) {
  if (!schema) {
    return false;
  }
  var keys = Object.keys(roles);
  for (var i = 0; i < keys.length; i += 1) {
    if (schema[keys[i]] !== roles[keys[i]]) {
      return false;
    }
  }
  return true;
}

var TA_WORKING_MONTH_ROLES = {
  working_month_col: 'A',
  task_col: 'B',
  start_date_col: 'C',
  end_date_col: 'D',
  task_status_col: 'E',
  deliverable_ref_col: 'F',
  file_status_col: 'G',
};

var TA_LINK_FIRST_TRACKER_ROLES = Object.assign({}, TA_WORKING_MONTH_ROLES, {
  task_status_col: 'F',
  deliverable_ref_col: 'E',
});

function isHeaderEvidencedLinkFirstTrackerSchema(schemaRes, sheetInput, recognizer) {
  if (!schemaRolesEqual(schemaRes.column_schema, TA_LINK_FIRST_TRACKER_ROLES)) {
    return false;
  }
  if (schemaRes.detection_mode === 'header_detected') {
    return true;
  }
  if (schemaRes.detection_mode !== 'explicit_and_header_confirmed') {
    return false;
  }
  // Explicit custom maps may allow omitted labels. Require independent
  // header evidence before admitting the link-first layout to this lane.
  var auto = recognizer.resolveTrackerColumnSchema(
    Object.assign({}, sheetInput, { column_schema: 'auto' })
  );
  return schemaRolesEqual(auto.column_schema, TA_LINK_FIRST_TRACKER_ROLES);
}

var TA_TASK_LEADING_ROLES = {
  working_month_col: null,
  task_col: 'A',
  start_date_col: 'B',
  end_date_col: 'C',
  task_status_col: 'D',
  deliverable_ref_col: 'E',
  file_status_col: 'G',
};

/* The recognizer's core schema does not certify these additional roles. */
var TA_OBSERVED_PLAN_AUXILIARY_ROLES = [
  { field: 'executor', index: 5, label: 'исполнитель' },
  { field: 'approval_date', index: 7, label: 'дата согласования файла' },
  {
    field: 'implementation_status',
    index: 8,
    label: 'реализация (задачи связанные с реализацией)',
  },
  { field: 'implementation_date', index: 9, label: 'дата реализации' },
];

function inspectObservedPlanAuxiliaryRoles(values, headerRowNumber, blocks) {
  var header = headerRowNumber === null ? null : values[headerRowNumber - 1];
  var confirmed = {};
  var unsupported = [];
  for (var i = 0; i < TA_OBSERVED_PLAN_AUXILIARY_ROLES.length; i += 1) {
    var role = TA_OBSERVED_PLAN_AUXILIARY_ROLES[i];
    confirmed[role.field] = Array.isArray(header) && taFold(header[role.index]) === role.label;
    if (!confirmed[role.field]) {
      for (var b = 0; b < blocks.length; b += 1) {
        if (blocks[b] && blocks[b].rows.some(function (row) {
          return Array.isArray(row) && !taIsEmptyCell(row[role.index]);
        })) {
          unsupported.push(taColLetter(role.index));
          break;
        }
      }
    }
  }
  return {
    header_row_number: headerRowNumber,
    confirmed_roles: confirmed,
    unsupported_populated_columns: unsupported,
  };
}

function namedPlanMonth(block) {
  var heading = block && block.heading;
  return heading && heading.heading_kind === 'named_month_with_year'
    ? heading.named_year_month : null;
}

function surroundingPlanHeadings(blocks, index) {
  function nearest(direction) {
    for (var i = index + direction; i >= 0 && i < blocks.length; i += direction) {
      if (!blocks[i].heading.is_substream) return blocks[i];
    }
    return null;
  }
  return [nearest(-1), nearest(1)].filter(Boolean);
}

function isNamedPlanTaskRow(row) {
  return row.has_task_text && row.row_role === 'task_row';
}

// Short formatted dates can corroborate a nearby dated heading. Their
// century comes from that heading and is never written back to task data.
function namedPlanDateEvidence(row, schema, month) {
  var evidence = [];
  var dates = [
    [row.parsed_start_date, schema.start_date_col],
    [row.parsed_end_date, schema.end_date_col],
  ];
  dates.forEach(function (entry) {
    var raw = legacyNorm(row.cells[entry[1]]);
    if (!raw && !entry[0]) return;
    var short = /^(\d{2}\.\d{2}\.)\d{2}$/.exec(raw);
    var expanded = short ? short[1] + month.slice(0, 2) + raw.slice(-2) : null;
    var date = entry[0] || (expanded && isStrictCalendarDateText(expanded)
      ? legacyIsoFromRuDate(expanded) : null);
    if (date === null) {
      evidence.push('unverified');
    } else if (date.slice(0, 7) === month) {
      evidence.push('match');
    } else {
      evidence.push(date.slice(5, 7) === month.slice(5, 7) ? 'competing_year' : 'outside');
    }
  });
  return evidence;
}

function namedPlanBlockDateEvidence(block, schema, month) {
  var dates = [];
  block.content_rows.filter(isNamedPlanTaskRow).forEach(function (row) {
    dates.push.apply(dates, namedPlanDateEvidence(row, schema, month));
  });
  return dates;
}

function hasConflictingPlanGroupDates(block, schema, month) {
  var dates = namedPlanBlockDateEvidence(block, schema, month);
  return dates.indexOf('competing_year') !== -1 ||
    (dates.indexOf('outside') !== -1 && dates.indexOf('match') === -1);
}

function hasUnverifiedPlanBoundary(block) {
  return block.adjacent_empty_banner_ambiguity || TA_BLOCKING_AMBIGUITY_CODES.some(function (code) {
    return block.ambiguity_codes.indexOf(code) !== -1;
  });
}

function selectAutomaticNamedPlan(partition, inspection, month) {
  var candidates = inspection.candidates;
  var blocks = partition.blocks;
  var primary = candidates.primary.filter(function (block) {
    return namedPlanMonth(block) === month;
  });
  var namedSupplements = candidates.supplemental.filter(function (block) {
    return namedPlanMonth(block) === month;
  });
  if (!primary.length && !namedSupplements.length) return null;

  var competingPeriods = candidates.primary.concat(candidates.yearless,
    candidates.cross_month_explicit_overlap, candidates.invalid_date_headings);
  if (primary.length !== 1 || competingPeriods.length !== 1) {
    return {
      status: 'unresolved',
      reason_code: 'NAMED_PLAN_PERIOD_NOT_UNIQUE',
      candidate_banner_rows: taUnique(competingPeriods.concat(namedSupplements).map(function (block) {
        return block.banner_row_number;
      })).sort(function (a, b) { return a - b; }),
    };
  }

  var main = primary[0];
  var selected = [];
  var unresolved = [];
  var ordinal = main.heading.ordinal_month;
  var anchors = ordinal === null ? [] : blocks.filter(function (block) {
    return !block.heading.is_substream && block.heading.ordinal_month === ordinal &&
      (!block.is_empty_stub_block || namedPlanMonth(block) !== null || block.heading.date_range_valid === true);
  });
  var surfacedCandidates = candidates.supplemental.concat(candidates.styled_subbanner_neighbors,
    candidates.unnumbered_substream_neighbors, candidates.unanchored_ordinal);
  var groupedSupplements = namedSupplements.filter(function (block) {
    return ordinal !== null && block.heading.ordinal_month === ordinal &&
      !hasUnverifiedPlanBoundary(block) &&
      !hasConflictingPlanGroupDates(block, partition.column_schema, month) &&
      surroundingPlanHeadings(blocks, block.block_index).indexOf(main) !== -1;
  });
  var ordinalUnique = anchors.length > 0 && anchors.every(function (block) {
    return block === main || groupedSupplements.indexOf(block) !== -1;
  });

  blocks.forEach(function (block, index) {
    var h = block.heading;
    var basis = null;
    var hazard = null;
    if (block === main) {
      basis = 'explicit_named_month';
    } else if (namedSupplements.indexOf(block) !== -1) {
      // A detached supplement names its month, leaving its scope unresolved.
      if (groupedSupplements.indexOf(block) !== -1) {
        basis = 'adjacent_named_supplement_in_same_group';
      } else {
        hazard = 'SUPPLEMENT_GROUP_UNRESOLVED';
      }
    } else if (h.heading_kind === 'substream_numbered' && h.ordinal_month === ordinal) {
      if (ordinalUnique) {
        if (hasConflictingPlanGroupDates(block, partition.column_schema, month)) {
          hazard = 'SUBSTREAM_DATES_CONFLICT_WITH_ORDINAL';
        } else {
          basis = 'unique_named_month_for_substream_ordinal';
        }
      } else {
        hazard = 'SUBSTREAM_ORDINAL_NOT_UNIQUE';
      }
    } else if (h.heading_kind === 'substream_unnumbered') {
      var neighbors = surroundingPlanHeadings(blocks, index);
      var neighborMonths = taUnique(neighbors.map(namedPlanMonth).filter(Boolean));
      var matchingMonths = neighborMonths.filter(function (candidateMonth) {
        var dates = namedPlanBlockDateEvidence(block, partition.column_schema, candidateMonth);
        return dates.indexOf('match') !== -1 && dates.indexOf('outside') === -1 &&
          dates.indexOf('competing_year') === -1;
      });
      if (matchingMonths.length === 1 && matchingMonths[0] === month) {
        if (neighbors.indexOf(main) !== -1 || neighbors.some(function (neighbor) {
          return groupedSupplements.indexOf(neighbor) !== -1;
        })) {
          basis = 'adjacent_group_corroborated_by_task_dates';
        } else {
          hazard = 'SUBSTREAM_GROUP_UNRESOLVED';
        }
      } else if ((matchingMonths.length === 0 && (neighborMonths.indexOf(month) !== -1 ||
          surfacedCandidates.indexOf(block) !== -1)) ||
          (matchingMonths.length > 1 && matchingMonths.indexOf(month) !== -1)) {
        hazard = 'SUBSTREAM_GROUP_UNRESOLVED';
      }
    } else if (surfacedCandidates.indexOf(block) !== -1) {
      hazard = 'PLAN_BLOCK_GROUP_UNRESOLVED';
    }

    if (basis && hasUnverifiedPlanBoundary(block)) {
      basis = null;
      hazard = 'STYLE_BOUNDARY_UNCERTAIN';
    }
    if (basis) selected.push({ block: block, selection_basis: basis });
    if (hazard && (!block.is_empty_stub_block || block === main)) {
      unresolved.push({ banner_row_number: block.banner_row_number, reason_code: hazard });
    }
  });

  if (!selected.some(function (entry) { return entry.block === main; })) {
    return {
      status: 'unresolved', reason_code: 'STYLE_BOUNDARY_UNCERTAIN',
      candidate_banner_rows: [main.banner_row_number],
    };
  }
  return {
    status: 'ok',
    primary_banner_row_number: main.banner_row_number,
    selected_blocks: selected,
    unresolved_blocks: unresolved,
  };
}

function namedPlanBounds(month) {
  var lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return { from: month + '-01', to: month + '-' + taPad2(lastDay) };
}

// A sheet can use both named months and the established date-range markers.
// The mixed path admits a range only with exact calendar bounds and the same
// structural and date safeguards as the characterized range lane.
function selectFullCalendarPlanRange(inspection, month) {
  var block = inspection.selected_block;
  if (inspection.resolution_state !== 'single_unambiguous_candidate' || !block ||
      inspection.unresolved_decisions.length) return null;
  var heading = block.heading;
  var bounds = namedPlanBounds(month);
  if (heading.heading_kind !== 'explicit_date_range' ||
      heading.matches_oct9_diagnostic_regex !== true || heading.date_range_valid !== true ||
      heading.explicit_period_from !== bounds.from || heading.explicit_period_to !== bounds.to ||
      block.style_boundary_uncertainty || hasUnverifiedPlanBoundary(block) || blockHasValuesOnlyNoteRows(block) ||
      block.row_anomalies.length || block.cross_month_row_numbers.length) return null;
  return {
    status: 'ok',
    primary_banner_row_number: block.banner_row_number,
    selected_blocks: [{ block: block, selection_basis: 'explicit_full_calendar_range' }],
    unresolved_blocks: [],
  };
}

function collectNamedPlanRows(selection, values, schema, month, recognizer) {
  var evidence = {
    status: 'ok',
    primary_banner_row_number: selection.primary_banner_row_number,
    selected_blocks: [],
    unresolved_blocks: selection.unresolved_blocks,
    unresolved_row_numbers: [],
    cross_period_task_row_numbers: [],
    unverified_date_row_numbers: [],
  };
  var sourceRows = [];
  selection.selected_blocks.forEach(function (entry) {
    var block = entry.block;
    var concealedSubstream = false;
    evidence.selected_blocks.push({
      banner_row_number: block.banner_row_number,
      block_end_row: block.block_end_row,
      selection_basis: entry.selection_basis,
    });
    block.content_rows.forEach(function (row) {
      var parent = row.row_role === 'characterized_legacy_parent_row';
      if (parent || row.row_role === 'in_block_subheading_or_note') {
        // Values-only reads can conceal a shorthand stream banner.
        // Quarantine the resulting span until the next recognized boundary.
        var shorthand = recognizer.recognizeTrackerHeading('План работ по ' + legacyNorm(row.cells[schema.task_col]), {
          format: 'plan',
        });
        concealedSubstream = concealedSubstream || shorthand.heading_kind === 'substream_numbered' ||
          (shorthand.heading_kind === 'substream_unnumbered' && shorthand.substream_kind !== 'other');
      }
      if (concealedSubstream || (!parent && !isNamedPlanTaskRow(row))) {
        evidence.unresolved_row_numbers.push(row.row_number);
        return;
      }
      var dates = namedPlanDateEvidence(row, schema, month);
      if (dates.indexOf('outside') !== -1 || dates.indexOf('competing_year') !== -1) {
        evidence.cross_period_task_row_numbers.push(row.row_number);
      }
      if (dates.indexOf('unverified') !== -1) evidence.unverified_date_row_numbers.push(row.row_number);
      sourceRows.push({
        row_number: row.row_number,
        banner_row_number: block.banner_row_number,
        raw: values[row.row_number - 1],
        is_parent: parent,
      });
    });
  });
  return { evidence: evidence, source_rows: sourceRows };
}

function mapNamedPlanRows(sourceRows, mapper) {
  return legacyAttachParentContext(sourceRows.map(function (source) {
    return Object.assign(mapper(source.raw, source.row_number - 1), {
      is_parent: source.is_parent,
      source_block_banner_row_number: source.banner_row_number,
    });
  }));
}

function namedPlanCoordinates(sourceRows, schema) {
  return sourceRows.map(function (source) {
    return {
      source_order: source.row_number,
      row_number: source.row_number,
      banner_row_number: source.banner_row_number,
      raw_length: source.raw.length,
      source_coordinate: schema.task_col + source.row_number,
      link_coordinate: schema.deliverable_ref_col + source.row_number,
    };
  });
}

/** Legacy П body schema: no date columns exist, so dates point at empty K/L. */
var TA_LEGACY_PLAN_PARTITION_SCHEMA = {
  task_col: 'A',
  start_date_col: 'K',
  end_date_col: 'L',
  task_status_col: 'C',
  deliverable_ref_col: 'B',
};

function isExplicitSchemaValue(value) {
  return value !== undefined && value !== null && value !== 'auto';
}

/* ------------------------------------------------------------------------ */
/* Main adapter                                                             */
/* ------------------------------------------------------------------------ */

function assertRecognizer(recognizer) {
  var required = [
    'resolveTrackerColumnSchema',
    'recognizeTrackerHeading',
    'partitionTrackerSheet',
    'inspectPeriodCandidates',
  ];
  if (!recognizer || typeof recognizer !== 'object') {
    throw new TypeError('TasksAdapter: recognizer object is required');
  }
  for (var i = 0; i < required.length; i += 1) {
    if (typeof recognizer[required[i]] !== 'function') {
      throw new TypeError('TasksAdapter: recognizer.' + required[i] + ' is required');
    }
  }
}

function headingScanOnSchemaError(values, recognizer, sheetName, taskFormat) {
  var scan = [];
  for (var i = 0; i < values.length; i += 1) {
    var row = values[i];
    if (!Array.isArray(row) || row.length === 0 || typeof row[0] !== 'string') {
      continue;
    }
    if (taIsEmptyCell(row[0])) {
      continue;
    }
    var siblingsEmpty = true;
    for (var c = 1; c < row.length; c += 1) {
      if (!taIsEmptyCell(row[c])) {
        siblingsEmpty = false;
        break;
      }
    }
    if (!siblingsEmpty) {
      continue;
    }
    scan.push({
      row_number: i + 1,
      a1: 'A' + String(i + 1),
      heading: recognizer.recognizeTrackerHeading(row[0], {
        source_sheet: sheetName,
        format: taskFormat,
        row_number: i + 1,
      }),
    });
  }
  return scan;
}

function sliceCoordinates(legacyBlock) {
  var out = [];
  for (var i = 0; i < legacyBlock.rows.length; i += 1) {
    var raw = legacyBlock.rows[i];
    out.push({
      source_order: i + 1,
      row_number: legacyBlock.first_slice_row_number + i,
      raw_length: Array.isArray(raw) ? raw.length : null,
    });
  }
  return out;
}

/**
 * Pure adapter. adapterInput = { context, response, column_schema? }.
 * Returns { tasks_item, sidecar } where tasks_item already contains the
 * sidecar under TASKS_SIDECAR_FIELD.
 */
/* Explicit per-run resolution. No default business policy is selected here. */
function taStableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(taStableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ':' + taStableJson(value[key]);
    }).join(',') + '}';
  }
  return JSON.stringify(value);
}

/* SHA-256 over UTF-8; kept host-neutral for the Code-node lexical factory. */
function taSha256(text) {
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

function buildTasksSourceFingerprint(response, context) {
  var ctx = context && typeof context === 'object' ? context : {};
  var ledger = buildRawValuesLedger(response, ctx);
  return 'sha256:' + taSha256(taStableJson({
    fingerprint_version: 'tasks-source/1',
    spreadsheet_id: ctx.spreadsheet_id || null,
    task_sheet_url: ctx.task_sheet_url || null,
    sheet_name: ledger.sheet_name,
    task_format: ledger.task_format,
    response_range: response && typeof response.range === 'string' ? response.range : null,
    column_schema: taJsonSafe(ctx.column_schema === undefined ? null : ctx.column_schema),
    rows: ledger.rows.map(function (row) { return { is_array: row.is_array, raw_length: row.raw_length, raw_cells: row.raw_cells }; }),
    non_json_cell_coordinates: ledger.non_json_cell_coordinates,
  }));
}

function taResolutionObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function taResolutionKeys(value, allowed) {
  return taResolutionObject(value) && Object.keys(value).every(function (key) { return allowed.indexOf(key) !== -1; });
}

var TA_BLOCK_SELECTION_LIMIT = 40;
var TA_BLOCK_SELECTION_HEADING_LIMIT = 240;

function taSelectedBlockDateEvidence(block, schema, recognizer) {
  var evidence = new Set();
  block.content_rows.forEach(function (row) {
    if (!row.has_task_text) return;
    [
      { parsed: row.parsed_start_date, column: schema.start_date_col },
      { parsed: row.parsed_end_date, column: schema.end_date_col },
    ].forEach(function (date) {
      if (date.parsed) {
        evidence.add(date.parsed.slice(0, 7));
        return;
      }
      var shortDate = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/.exec(legacyNorm(row.cells[date.column]));
      if (!shortDate) return;
      var checked = recognizer.validateExplicitCalendarDate(
        '20' + shortDate[3] + '-' + taPad2(Number(shortDate[2])) + '-' + taPad2(Number(shortDate[1]))
      );
      if (checked.valid) evidence.add(checked.iso_date.slice(2, 7));
    });
  });
  return Array.from(evidence);
}

function taMonthHasDateEvidence(month, evidence) {
  return evidence.indexOf(month) !== -1 || evidence.indexOf(month.slice(2)) !== -1;
}

function taWorkingMonthOfBlock(block) {
  if (block.heading.ordinal_month !== null) return block.heading.ordinal_month;
  return block.observed_row_ordinals.length === 1 ? block.observed_row_ordinals[0] : null;
}

function taBlockSelectionHeading(heading) {
  function monthLabel(month) {
    var name = LEGACY_MONTH_NAMES[month - 1];
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  var workingMonth = heading.ordinal_month === null ? '' : heading.ordinal_month + ' месяц';
  var details = '';
  var label;
  if (heading.is_substream) {
    var streams = {
      local: 'Local', serm: 'SERM', technical: 'Технические работы',
      content: 'Контент', links: 'Линкбилдинг',
    };
    label = 'Подблок' + (taHasOwn(streams, heading.substream_kind) ? ' ' + streams[heading.substream_kind] : '');
    if (workingMonth) label += ': ' + workingMonth;
  } else {
    if (heading.date_range_valid === true) {
      details = heading.explicit_period_from + ' - ' + heading.explicit_period_to;
    } else if (heading.paired_calendar_months) {
      details = heading.paired_calendar_months.map(function (month) {
        var name = monthLabel(month);
        var hint = heading.syntactic_year_month_hints.find(function (yearMonth) {
          return yearMonth.endsWith('-' + taPad2(month));
        });
        return hint ? name + ' ' + hint.slice(0, 4) : name;
      }).join(' - ');
    } else if (heading.calendar_month !== null) {
      details = monthLabel(heading.calendar_month);
      if (heading.calendar_year !== null) details += ' ' + heading.calendar_year;
    }
    label = workingMonth && details ? workingMonth + ' (' + details + ')' : workingMonth || details;
  }
  return heading.is_supplemental ? label + ' (дополнительный)' : label;
}

function taOperatorSelectionToken(response, ctx, selectedMonth) {
  return 'sha256:' + taSha256(JSON.stringify([
    'tasks-block-selection/1',
    selectedMonth,
    buildTasksSourceFingerprint(response, ctx),
  ]));
}

function taOperatorBlockCatalog(partition, values, selectedMonth, recognizer) {
  var currentNumber = Number(selectedMonth.slice(5));
  var nextMonth = selectedMonth === '9999-12' ? null : legacyNextMonth(selectedMonth);
  var entries = [];
  var previousMain = null;
  partition.blocks.forEach(function (block) {
    var heading = block.heading;
    if (block.block_kind !== 'recognized_heading') return;
    var adjacentMain = previousMain;
    if (!heading.is_substream) previousMain = null;
    if (heading.heading_kind === 'invalid_explicit_date_range' ||
        heading.ambiguity_codes.some(function (code) {
          return code === 'YEAR_OUT_OF_RANGE' || code === 'INVERTED_EXPLICIT_DATE_RANGE' ||
            code === 'HEADING_LABEL_DATE_RANGE_MISMATCH';
        })) return;
    var rawHeading = values[block.banner_row_number - 1][0];
    if (typeof rawHeading !== 'string') return;
    var label = taBlockSelectionHeading(heading);
    if (!label) return;
    var taskCount = 0;
    var completedMonthlyReportCount = 0;
    block.content_rows.forEach(function (row) {
      var task = row.cells[partition.column_schema.task_col];
      if (!row.has_task_text || row.row_role !== 'task_row' || legacyIsParentTask(task)) return;
      if (!legacyIsReportMetaTask(task)) {
        taskCount += 1;
      } else if (isCompletedMonthlyReport({ task: task, task_status: row.task_status })) {
        completedMonthlyReportCount += 1;
      }
    });
    if (!taskCount && !completedMonthlyReportCount) return;
    var entry = {
      block: block,
      option: { heading: label, row: block.banner_row_number, task_count: taskCount },
      raw_heading: rawHeading,
      working_month: taWorkingMonthOfBlock(block),
      date_evidence: null,
      adjacent_main: heading.is_substream ? adjacentMain : null,
      completed_monthly_report_count: completedMonthlyReportCount,
    };
    if (entry.working_month !== null) entry.option.working_month = entry.working_month;
    entries.push(entry);
    if (!heading.is_substream && taskCount > 0) previousMain = entry;
  });
  function matchesMonth(entry, month, monthNumber) {
    var heading = entry.block.heading;
    if (heading.named_year_month) return heading.named_year_month === month;
    if (heading.date_range_valid === true) return heading.period_end_year_month === month;
    if (heading.syntactic_year_month_hints.length) {
      return heading.syntactic_year_month_hints.indexOf(month) !== -1;
    }
    var pair = heading.paired_calendar_months;
    if (pair && pair.indexOf(monthNumber) === -1) return false;
    if (heading.calendar_month !== null && heading.calendar_month !== monthNumber) return false;
    if (entry.date_evidence === null) {
      entry.date_evidence = taSelectedBlockDateEvidence(entry.block, partition.column_schema, recognizer);
    }
    var dates = entry.date_evidence;
    if (heading.is_substream || heading.heading_kind === 'ordinal_month_only') {
      if (dates.length) return taMonthHasDateEvidence(month, dates);
      if (!heading.is_substream) return entry.working_month !== null;
      var main = entry.adjacent_main;
      return Boolean(main && (entry.working_month === null || entry.working_month === main.working_month) &&
        matchesMonth(main, month, monthNumber));
    }
    // A yearless heading can be assigned for a run unless dated rows belonging
    // to its named month(s) are exclusively from a conflicting year.
    var namedMonths = pair || [monthNumber];
    var year = Number(month.slice(0, 4));
    return namedMonths.every(function (namedMonth) {
      var monthSuffix = '-' + taPad2(namedMonth);
      if (!dates.some(function (date) { return date.endsWith(monthSuffix); })) return true;
      var monthYear = year;
      if (pair && pair[0] > pair[1] && namedMonth !== monthNumber) {
        monthYear += monthNumber === pair[0] ? 1 : -1;
      }
      return taMonthHasDateEvidence(String(monthYear) + monthSuffix, dates);
    });
  }
  return {
    current: entries.filter(function (entry) { return matchesMonth(entry, selectedMonth, currentNumber); })
      .map(function (entry) {
        if (!entry.completed_monthly_report_count) return entry;
        var option = Object.assign({}, entry.option, {
          task_count: entry.option.task_count + entry.completed_monthly_report_count,
        });
        return Object.assign({}, entry, { option: option });
      }),
    next: nextMonth === null ? [] : entries.filter(function (entry) {
      return entry.option.task_count > 0 && matchesMonth(entry, nextMonth, Number(nextMonth.slice(5)));
    }),
  };
}

function taBlockSelectionOptions(catalog, sourceToken) {
  return {
    source_token: sourceToken,
    current: catalog.current.slice(0, TA_BLOCK_SELECTION_LIMIT).map(function (entry) { return entry.option; }),
    next: catalog.next.slice(0, TA_BLOCK_SELECTION_LIMIT).map(function (entry) { return entry.option; }),
  };
}

function taValidBlockSelector(selector) {
  if (!taResolutionKeys(selector, ['heading', 'row', 'working_month'])) return false;
  var hasHeading = taHasOwn(selector, 'heading');
  var hasOrdinal = taHasOwn(selector, 'working_month');
  return (hasHeading || hasOrdinal) &&
    (!hasHeading || (typeof selector.heading === 'string' && legacyNorm(selector.heading) &&
      selector.heading.length <= TA_BLOCK_SELECTION_HEADING_LIMIT)) &&
    (!hasOrdinal || (Number.isSafeInteger(selector.working_month) && selector.working_month > 0)) &&
    (!taHasOwn(selector, 'row') || (hasHeading && Number.isSafeInteger(selector.row) && selector.row > 0));
}

function taSelectedBlockBounds(entries, month) {
  if (!entries.length) return null;
  var ranges = taUnique(entries.filter(function (entry) {
    return entry.block.heading.date_range_valid === true;
  }).map(function (entry) {
    return entry.block.heading.explicit_period_from + '/' + entry.block.heading.explicit_period_to;
  }));
  if (ranges.length > 1) return null;
  if (ranges.length === 1) {
    var upperAndLower = ranges[0].split('/');
    return { from: upperAndLower[0], to: upperAndLower[1] };
  }
  var nextMonth = legacyNextMonth(month);
  return {
    from: month + '-01',
    to: month === '9999-12' ? '9999-12-31' : legacyAddDays(nextMonth + '-01', -1),
  };
}

function taMapOperatorBlocks(entries, values, partition, layoutKind, taskFormat, headerRowNumber) {
  var schema = partition.column_schema;
  var auxiliaryLabels = {
    executor: 'исполнитель',
    approval_date: 'дата согласования файла',
    implementation_status: 'реализация (задачи связанные с реализацией)',
    implementation_date: 'дата реализации',
  };
  var auxiliary = {};
  var header = values[headerRowNumber - 1] || [];
  Object.keys(auxiliaryLabels).forEach(function (field) {
    var matching = [];
    header.forEach(function (cell, index) {
      if (taFold(cell) === auxiliaryLabels[field]) matching.push(taColLetter(index));
    });
    if (matching.length === 1 && Object.keys(schema).every(function (key) {
      return !/_col$/.test(key) || schema[key] !== matching[0];
    })) auxiliary[field] = matching[0];
  });
  var rows = [];
  var skippedNotes = [];
  entries.forEach(function (entry) {
    var block = entry.block;
    var mapped = [];
    block.content_rows.forEach(function (raw) {
      if (!raw.has_task_text) return;
      function cell(column) { return column ? legacyNorm(raw.cells[column]) : ''; }
      var task = cell(schema.task_col);
      var isParent = legacyIsParentTask(task);
      if (raw.row_role !== 'task_row' && !isParent) {
        skippedNotes.push(raw.row_number);
        return;
      }
      var row;
      if (layoutKind === 'legacy_plan_b_link_c_status') {
        row = mapLegacyPlanRow(values[raw.row_number - 1], raw.row_number - 1);
      } else {
        row = {
          task: task,
          task_status: legacyNorm(raw.task_status),
          file_status: legacyNorm(raw.file_status),
          link: cell(schema.deliverable_ref_col),
          start_date: cell(schema.start_date_col),
          end_date: cell(schema.end_date_col),
          source_format: taskFormat,
          source_order: raw.row_number,
          is_parent: isParent,
        };
        Object.keys(auxiliary).forEach(function (field) { row[field] = cell(auxiliary[field]); });
        row.date = row.end_date || row.start_date;
      }
      row.source_block_banner_row_number = block.banner_row_number;
      mapped.push(row);
    });
    rows = rows.concat(legacyAttachParentContext(mapped));
  });
  return { rows: rows, skipped_note_rows: skippedNotes };
}

function applyTasksBlockSelection(config, catalog, selectedMonth, values, partition, layoutKind, taskFormat, headerRowNumber, getSourceToken) {
  function reject(code) { return { ok: false, reason_code: code }; }
  if (!taResolutionKeys(config, ['current', 'next', 'source_token']) || !Array.isArray(config.current) ||
      !Array.isArray(config.next) || !config.current.length ||
      config.current.length > TA_BLOCK_SELECTION_LIMIT || config.next.length > TA_BLOCK_SELECTION_LIMIT ||
      !Array.from(config.current.concat(config.next)).every(taValidBlockSelector)) {
    return reject('BLOCK_SELECTION_INVALID');
  }
  var hasToken = taHasOwn(config, 'source_token');
  if (hasToken && (typeof config.source_token !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(config.source_token))) {
    return reject('BLOCK_SELECTION_INVALID');
  }
  if (hasToken && config.source_token !== getSourceToken()) return reject('BLOCK_SELECTION_STALE_SOURCE');
  var periods = { current: [], next: [] };
  var seen = new Set();
  var names = ['current', 'next'];
  for (var p = 0; p < names.length; p += 1) {
    var name = names[p];
    for (var s = 0; s < config[name].length; s += 1) {
      var selector = config[name][s];
      var matches = catalog[name].filter(function (entry) {
        var sourceHeading = hasToken ? entry.option.heading : entry.raw_heading;
        return (!taHasOwn(selector, 'heading') || legacyLower(selector.heading) === legacyLower(sourceHeading)) &&
          (!taHasOwn(selector, 'working_month') || selector.working_month === entry.working_month) &&
          (!taHasOwn(selector, 'row') || selector.row === entry.option.row);
      });
      if (!matches.length) return reject('BLOCK_SELECTION_UNKNOWN_OR_WRONG_PERIOD');
      if (matches.length > 1) return reject('BLOCK_SELECTION_NON_UNIQUE');
      var chosen = matches[0];
      if (seen.has(chosen.option.row)) return reject('BLOCK_SELECTION_DUPLICATE');
      seen.add(chosen.option.row);
      periods[name].push(chosen);
    }
    periods[name].sort(function (a, b) { return a.option.row - b.option.row; });
  }
  var current = taSelectedBlockBounds(periods.current, selectedMonth);
  var next = taSelectedBlockBounds(periods.next, legacyNextMonth(selectedMonth));
  if (!current || (periods.next.length && !next) || (next && next.from <= current.to)) {
    return reject('BLOCK_SELECTION_PERIODS_OVERLAP_OR_CONFLICT');
  }
  return {
    ok: true,
    periods: periods,
    current_bounds: current,
    next_bounds: next,
    current: taMapOperatorBlocks(periods.current, values, partition, layoutKind, taskFormat, headerRowNumber),
    next: taMapOperatorBlocks(periods.next, values, partition, layoutKind, taskFormat, headerRowNumber),
  };
}

function applyExplicitTasksResolution(config, response, ctx, partition, schemaRes, recognizer) {
  function reject(code) { return { ok: false, reason_code: code }; }
  if (!taResolutionKeys(config, ['schema_version','source_fingerprint','requested_month','current','next','excluded_blocks','excluded_rows','classification','auxiliary_columns']) || config.schema_version !== '1') return reject('EXPLICIT_RESOLUTION_INVALID');
  if ((!ctx.spreadsheet_id && !ctx.task_sheet_url) || (ctx.spreadsheet_id && typeof ctx.spreadsheet_id !== 'string') || (ctx.task_sheet_url && typeof ctx.task_sheet_url !== 'string')) return reject('EXPLICIT_SOURCE_ID_REQUIRED');
  if (typeof config.source_fingerprint !== 'string' || config.source_fingerprint !== buildTasksSourceFingerprint(response, ctx)) return reject('EXPLICIT_RESOLUTION_STALE_SOURCE');
  if (typeof ctx.requested_month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(ctx.requested_month) || config.requested_month !== ctx.requested_month) return reject('EXPLICIT_RESOLUTION_MONTH_MISMATCH');
  if (!schemaRes || schemaRes.status !== 'ok' || !partition.column_schema) return reject('EXPLICIT_RESOLUTION_SCHEMA_UNRESOLVED');
  var ledger = buildRawValuesLedger(response, ctx);
  if (ledger.non_array_row_numbers.length || ledger.non_json_cell_coordinates.length) return reject('EXPLICIT_RESOLUTION_NON_JSON_SOURCE');
  if (!Array.isArray(config.excluded_blocks) || !Array.isArray(config.excluded_rows)) return reject('EXPLICIT_RESOLUTION_EXCLUSIONS_REQUIRED');
  var blocks = partition.blocks;
  var seenBlocks = {};
  var selected = [];
  var bounds = {};
  function addPeriod(spec, name) {
    if (!taResolutionKeys(spec, ['period_from','period_to','block_rows']) || !Array.isArray(spec.block_rows) || (name === 'current' && !spec.block_rows.length)) return 'EXPLICIT_PERIOD_INVALID';
    var from = recognizer.validateExplicitCalendarDate(spec.period_from);
    var to = recognizer.validateExplicitCalendarDate(spec.period_to);
    if (!from.valid || from.format !== 'YYYY-MM-DD' || !to.valid || to.format !== 'YYYY-MM-DD' || from.iso_date > to.iso_date) return 'EXPLICIT_PERIOD_INVALID';
    bounds[name] = { period_from: from.iso_date, period_to: to.iso_date };
    for (var i = 0; i < spec.block_rows.length; i += 1) {
      var row = spec.block_rows[i];
      if (!Number.isInteger(row) || seenBlocks[row]) return 'EXPLICIT_BLOCK_DUPLICATE_OR_INVALID';
      var block = findBlockByBannerRow(partition, row);
      if (!block || block.is_empty_stub_block || !block.content_rows.some(function (r) { return r.has_task_text; })) return 'EXPLICIT_BLOCK_NOT_CONTENT_BEARING';
      seenBlocks[row] = name;
      selected.push({ block: block, period: name });
    }
    return null;
  }
  var err = addPeriod(config.current, 'current');
  if (err) return reject(err);
  if (!taHasOwn(config, 'next')) return reject('EXPLICIT_NEXT_DECISION_REQUIRED');
  if (config.next !== null) {
    err = addPeriod(config.next, 'next');
    if (err) return reject(err);
    if (bounds.next.period_from <= bounds.current.period_to) return reject('EXPLICIT_PERIODS_OVERLAP');
  }
  for (var eb = 0; eb < config.excluded_blocks.length; eb += 1) {
    var exclusion = config.excluded_blocks[eb];
    if (!taResolutionKeys(exclusion, ['banner_row_number','reason']) || !Number.isInteger(exclusion.banner_row_number) || typeof exclusion.reason !== 'string' || !exclusion.reason.trim() || seenBlocks[exclusion.banner_row_number] || !findBlockByBannerRow(partition, exclusion.banner_row_number)) return reject('EXPLICIT_BLOCK_EXCLUSION_INVALID');
    seenBlocks[exclusion.banner_row_number] = 'excluded';
  }
  if (blocks.some(function (block) { return !seenBlocks[block.banner_row_number]; })) return reject('EXPLICIT_BLOCK_COVERAGE_INCOMPLETE');
  var orphanNumbers = partition.orphan_rows.map(function (row) { return row.row_number; });
  var excludedOrphans = {};
  for (var oe = 0; oe < config.excluded_rows.length; oe += 1) {
    var orphan = config.excluded_rows[oe];
    if (!taResolutionKeys(orphan, ['row_number','reason']) || orphanNumbers.indexOf(orphan.row_number) === -1 || excludedOrphans[orphan.row_number] || typeof orphan.reason !== 'string' || !orphan.reason.trim()) return reject('EXPLICIT_ORPHAN_EXCLUSION_INVALID');
    excludedOrphans[orphan.row_number] = true;
  }
  if (orphanNumbers.some(function (row) { return !excludedOrphans[row]; })) return reject('EXPLICIT_ORPHAN_COVERAGE_INCOMPLETE');
  var classification = config.classification;
  if (!taResolutionKeys(classification, ['rules','row_overrides']) || !Array.isArray(classification.rules) || !Array.isArray(classification.row_overrides)) return reject('EXPLICIT_CLASSIFICATION_INVALID');
  var sections = ['completed','waiting_client','next_plan'];
  function validDecision(decision) {
    return Array.isArray(decision.sections) && decision.sections.every(function (s, i) { return sections.indexOf(s) !== -1 && decision.sections.indexOf(s) === i; }) && typeof decision.reason === 'string' && decision.reason.trim().length > 0;
  }
  for (var ri = 0; ri < classification.rules.length; ri += 1) {
    var rule = classification.rules[ri];
    if (!taResolutionKeys(rule, ['match','sections','reason']) || !validDecision(rule) || !taResolutionKeys(rule.match, ['task_status','file_status','period']) || Object.keys(rule.match).some(function (key) { return typeof rule.match[key] !== 'string'; }) || (taHasOwn(rule.match, 'period') && ['current','next'].indexOf(rule.match.period) === -1)) return reject('EXPLICIT_CLASSIFICATION_RULE_INVALID');
  }
  var overrides = {};
  for (var oi = 0; oi < classification.row_overrides.length; oi += 1) {
    var override = classification.row_overrides[oi];
    if (!taResolutionKeys(override, ['row_number','sections','reason']) || !Number.isInteger(override.row_number) || overrides[override.row_number] || !validDecision(override)) return reject('EXPLICIT_ROW_OVERRIDE_INVALID');
    overrides[override.row_number] = override;
  }
  var rows = { current: [], next: [] };
  var sectionRows = { completed: [], waiting_client: [], next_plan: [] };
  var rowDecisions = [];
  var usedOverrides = {};
  var schema = partition.column_schema;
  var auxiliary = taHasOwn(config, 'auxiliary_columns') ? config.auxiliary_columns : {};
  var auxiliaryFields = ['executor','approval_date','implementation_status','implementation_date','comment','review_status','delivery_status','delivery_date','done_date'];
  if (!taResolutionKeys(auxiliary, auxiliaryFields)) return reject('EXPLICIT_AUXILIARY_SCHEMA_INVALID');
  var usedColumns = Object.keys(schema).filter(function (key) { return /_col$/.test(key) && schema[key]; }).map(function (key) { return schema[key]; });
  for (var af = 0; af < Object.keys(auxiliary).length; af += 1) {
    var auxiliaryColumn = auxiliary[Object.keys(auxiliary)[af]];
    if (typeof auxiliaryColumn !== 'string' || !/^[A-Z]{1,2}$/.test(auxiliaryColumn) || usedColumns.indexOf(auxiliaryColumn) !== -1) return reject('EXPLICIT_AUXILIARY_SCHEMA_INVALID');
    usedColumns.push(auxiliaryColumn);
  }
  // Only exact known header labels establish auxiliary semantics without config.
  var headerNumber = partition.header_rows[0];
  var headerValues = Number.isInteger(headerNumber) ? response.values[headerNumber - 1] : [];
  var headerCells = {};
  if (Array.isArray(headerValues)) headerValues.forEach(function (value, index) { headerCells[taColLetter(index)] = value; });
  var auxiliaryLabels = { executor: 'исполнитель', approval_date: 'дата согласования файла', implementation_status: 'реализация (задачи связанные с реализацией)', implementation_date: 'дата реализации' };
  auxiliary = Object.assign({}, auxiliary);
  Object.keys(auxiliaryLabels).forEach(function (field) {
    if (taHasOwn(auxiliary, field)) return;
    Object.keys(headerCells).forEach(function (column) {
      if (taFold(headerCells[column]) === auxiliaryLabels[field] && usedColumns.indexOf(column) === -1) {
        auxiliary[field] = column;
        usedColumns.push(column);
      }
    });
  });
  function cell(row, column) { return column ? legacyNorm(row.cells[column]) : ''; }
  selected.sort(function (a,b) { return a.block.banner_row_number - b.block.banner_row_number; });
  for (var si = 0; si < selected.length; si += 1) {
    var entry = selected[si];
    for (var cr = 0; cr < entry.block.content_rows.length; cr += 1) {
      var raw = entry.block.content_rows[cr];
      var decision = overrides[raw.row_number];
      var ruleIndex = null;
      if (decision) usedOverrides[raw.row_number] = true;
      else {
        var matches = [];
        for (var mr = 0; mr < classification.rules.length; mr += 1) {
          var match = classification.rules[mr].match;
          if ((!taHasOwn(match,'period') || match.period === entry.period) && (!taHasOwn(match,'task_status') || legacyLower(match.task_status) === legacyLower(raw.task_status)) && (!taHasOwn(match,'file_status') || legacyLower(match.file_status) === legacyLower(raw.file_status))) matches.push(mr);
        }
        if (matches.length !== 1) return reject(matches.length ? 'EXPLICIT_CLASSIFICATION_CONFLICT' : 'EXPLICIT_CLASSIFICATION_UNCOVERED_ROW');
        ruleIndex = matches[0];
        decision = classification.rules[ruleIndex];
      }
      if (!raw.has_task_text && decision.sections.length) return reject('EXPLICIT_CLASSIFICATION_TASK_TEXT_REQUIRED');
      var row = {
        task: cell(raw,schema.task_col), link: cell(raw,schema.deliverable_ref_col),
        task_status: legacyNorm(raw.task_status), file_status: legacyNorm(raw.file_status),
        start_date: cell(raw,schema.start_date_col), end_date: cell(raw,schema.end_date_col),
        is_parent: false, parent_task: null, source_format: ctx.task_format,
        source_order: raw.row_number, source_coordinate: schema.task_col + raw.row_number,
      };
      Object.keys(auxiliary).forEach(function (field) { row[field] = cell(raw, auxiliary[field]); });
      rowDecisions.push({ row_number: raw.row_number, source_coordinate: row.source_coordinate, period: entry.period, sections: decision.sections.slice(), reason: decision.reason, rule_index: ruleIndex });
      if (!decision.sections.length) continue;
      rows[entry.period].push(row);
      decision.sections.forEach(function (section) { sectionRows[section].push(row); });
    }
  }
  if (Object.keys(overrides).some(function (row) { return !usedOverrides[row]; })) return reject('EXPLICIT_ROW_OVERRIDE_NOT_SELECTED');
  if (sectionRows.next_plan.length && !bounds.next) return reject('EXPLICIT_NEXT_BOUNDS_REQUIRED');
  return {
    ok: true, current_rows: rows.current, next_rows: rows.next,
    section_rows: sectionRows, bounds: bounds,
    evidence: {
      schema_version: '1', source_fingerprint: config.source_fingerprint,
      requested_month: config.requested_month, owner_approved_rule: false, auxiliary_columns: auxiliary,
      selected_blocks: selected.map(function (entry) { return { banner_row_number: entry.block.banner_row_number, block_end_row: entry.block.block_end_row, period: entry.period }; }),
      excluded_blocks: taJsonSafe(config.excluded_blocks), excluded_rows: taJsonSafe(config.excluded_rows),
      current: bounds.current, next: bounds.next || null, row_decisions: rowDecisions,
    },
  };
}

function buildExplicitTasksItem(ctx, result, warnings) {
  function taskItem(row) {
    var item = legacyToTaskItem(row, ctx.task_format);
    item.waiting_reasons = [];
    item.source_coordinate = row.source_coordinate;
    return item;
  }
  function contextTask(row) {
    var item = legacyContextTask(row, ctx.task_format);
    item.waiting_reasons = [];
    item.source_coordinate = row.source_coordinate;
    return item;
  }
  var completed = result.section_rows.completed.map(taskItem);
  var waiting = result.section_rows.waiting_client.map(taskItem);
  var next = result.section_rows.next_plan.map(taskItem);
  var counts = { completed: completed.length, waiting_client: waiting.length, next_plan: next.length };
  var metrics = { current_tasks_total: result.current_rows.length, completed_tasks: completed.length, waiting_client_tasks: waiting.length, waiting_approval: 0, waiting_response: 0, waiting_implementation: 0, waiting_other: waiting.length, next_plan_tasks: next.length, current_parent_groups: 0, next_parent_groups: 0, excluded_meta_rows_current: 0, excluded_meta_rows_next: 0 };
  var status = completed.length + waiting.length + next.length ? 'success' : 'empty';
  function explicitGroups(field) {
    var grouped = Object.create(null);
    result.current_rows.forEach(function (row) {
      var value = legacyNorm(row[field]);
      if (!value) return;
      var key = legacyLower(value);
      if (!grouped[key]) grouped[key] = { status: value, dimension: field, count: 0, tasks: [] };
      grouped[key].count += 1;
      grouped[key].tasks.push({ task: row.task, link: row.link || '', parent_task: null });
    });
    return Object.keys(grouped).map(function (key) { return grouped[key]; }).sort(function (a,b) { return a.status.localeCompare(b.status, 'ru', { sensitivity: 'base' }); });
  }
  var groups = { task_status: explicitGroups('task_status'), file_status: explicitGroups('file_status'), review_status: explicitGroups('review_status'), delivery_status: explicitGroups('delivery_status'), implementation_status: explicitGroups('implementation_status') };
  var waitingGroups = waiting.length ? [{ key: 'explicit_waiting_client', label: 'Ожидаем от клиента', kind: 'other', count: waiting.length, tasks: waiting }] : [];
  var current = result.bounds.current;
  var future = result.bounds.next || { period_from: null, period_to: null };
  var taskContext = {
    schema_version: '2.0', source: { format: ctx.task_format, spreadsheet_id: ctx.spreadsheet_id || null, spreadsheet_title: ctx.source_spreadsheet_title || '', sheet_name: ctx.task_sheet_name || '', source_url: ctx.task_sheet_url || null },
    project: { name: ctx.project_name || '' },
    period: { selected_month: ctx.requested_month, current_from: current.period_from, current_to: current.period_to, next_from: future.period_from, next_to: future.period_to },
    counts: counts, metrics: metrics, status_groups: groups, completed: completed,
    waiting_client: waiting, waiting_client_groups: waitingGroups, next_plan: next,
    current_tasks: result.current_rows.map(contextTask), next_tasks: result.next_rows.map(contextTask), warnings: warnings.slice(),
  };
  return Object.assign({}, ctx, {
    report_type: 'tasks', status: status, stage: 'tasks_normalized', error_code: null,
    message: status === 'success' ? 'Данные задач обработаны.' : 'Явные правила не включили задачи в разделы отчёта.', tasks_ready: true,
    selected_month: ctx.requested_month, task_period_from: current.period_from, task_period_to: current.period_to,
    next_period_from: future.period_from, next_period_to: future.period_to,
    completed: completed, waiting_client: waiting, waiting_client_groups: waitingGroups, next_plan: next,
    counts: counts, metrics: metrics, status_groups: groups, tasks_context_v2: taskContext, warnings: warnings.slice(),
  });
}

function adaptTasksSheetRead(adapterInput, recognizer, options) {
  assertRecognizer(recognizer);
  var input = adapterInput && typeof adapterInput === 'object' ? adapterInput : {};
  var ctx = input.context && typeof input.context === 'object' ? input.context : {};
  var response = input.response;
  var opts = options && typeof options === 'object' ? options : {};

  var sheetName = String(ctx.task_sheet_name || '').trim() || null;
  var taskFormat = String(ctx.task_format || '').trim();
  var selectedMonth = String(ctx.requested_month || '').trim();
  var warnings = Array.isArray(ctx.warnings) ? ctx.warnings.slice() : [];

  var ledger = buildRawValuesLedger(response, {
    task_sheet_name: ctx.task_sheet_name,
    task_format: ctx.task_format,
  });

  var sidecar = {
    sidecar_schema_version: TASKS_SIDECAR_SCHEMA_VERSION,
    adapter_version: TASKS_ADAPTER_VERSION,
    recognizer_versions: {
      tracker_recognition:
        typeof recognizer.TRACKER_RECOGNITION_VERSION === 'string'
          ? recognizer.TRACKER_RECOGNITION_VERSION
          : null,
      real_schema_candidate:
        typeof recognizer.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION === 'string'
          ? recognizer.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION
          : null,
    },
    format_metadata_available: false,
    outcome_kind: null,
    selected_month: selectedMonth,
    task_format: taskFormat || null,
    raw_ledger: ledger,
    explicit_column_schema: { context: null, adapter_input: null, options: null },
    schema_resolution: null,
    plan_layout_kind: null,
    legacy_plan_header_row_number: null,
    tracker_schema_source: null,
    tracker_header_row_number: null,
    partition_input: null,
    partition: null,
    heading_scan_on_schema_error: null,
    period_inspection: null,
    next_period_inspection: null,
    legacy_characterization: null,
    characterized_parent_view: null,
    characterized_legacy_parent_rows: [],
    compatibility_decision: {
      lane: null,
      allowed: false,
      selection_basis: null,
      owner_approved_rule: false,
      reason_code: null,
      unresolved_decisions: [],
    },
    mapped_row_coordinates: { current: [], next: [] },
  };

  var effectiveInspection = null;
  var getOperatorCatalog = null;
  var operatorSourceToken = null;

  function getOperatorSourceToken() {
    if (operatorSourceToken === null) operatorSourceToken = taOperatorSelectionToken(response, ctx, selectedMonth);
    return operatorSourceToken;
  }

  function finish(item) {
    var period = item.tasks_context_v2 && item.tasks_context_v2.period;
    var nextSelection = period && period.next_selection;
    if (getOperatorCatalog && (item.error_code === 'TASK_PERIOD_AMBIGUOUS' || (nextSelection && nextSelection.status === 'unresolved'))) {
      var availableBlocks = getOperatorCatalog();
      if (availableBlocks.current.length) {
        item.tasks_block_candidates = taBlockSelectionOptions(availableBlocks, getOperatorSourceToken());
      }
    }
    var safeSidecar = taJsonSafe(sidecar);
    item[TASKS_SIDECAR_FIELD] = safeSidecar;
    return { tasks_item: item, sidecar: safeSidecar };
  }

  function fail(errorCode, message, outcomeKind, reasonCode, decisions) {
    sidecar.outcome_kind = outcomeKind;
    sidecar.compatibility_decision.allowed = false;
    sidecar.compatibility_decision.reason_code = reasonCode || null;
    var inherited =
      effectiveInspection && Array.isArray(effectiveInspection.unresolved_decisions)
        ? effectiveInspection.unresolved_decisions
        : [];
    sidecar.compatibility_decision.unresolved_decisions = taUnique(
      (decisions || []).concat(inherited)
    ).sort();
    return finish(
      Object.assign({}, ctx, {
        report_type: 'tasks',
        status: 'error',
        stage: 'tasks_normalization',
        error_code: errorCode,
        message: message,
        report_url: null,
        tasks_ready: false,
      })
    );
  }

  /* 1. Existing tasks-normalize read / empty / format guards ---------------------- */
  if (response && response.error) {
    return fail(
      'TASK_SHEET_READ_ERROR',
      'Не удалось прочитать данные листа задач. Проверьте доступ и структуру таблицы.',
      'read_error',
      'SHEET_READ_ERROR',
      []
    );
  }

  var values = response && Array.isArray(response.values) ? response.values : [];
  if (values.length < 2) {
    return fail(
      'TASK_SHEET_EMPTY',
      'Лист задач пуст или не содержит строк с задачами.',
      'sheet_empty',
      'SHEET_EMPTY',
      []
    );
  }

  if (taskFormat !== 'tracker' && taskFormat !== 'plan') {
    return fail(
      'TASK_FORMAT_UNSUPPORTED',
      'Неизвестный формат таблицы задач.',
      'unsupported_format',
      'UNSUPPORTED_FORMAT',
      []
    );
  }

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)) {
    return fail(
      'TASK_MONTH_INVALID',
      'Месяц отчёта по задачам должен быть в формате YYYY-MM.',
      'month_invalid',
      'MONTH_INVALID',
      []
    );
  }

  var sheetLabel = taskFormat === 'tracker' ? '«Трекер»' : '«П»';
  var year = Number(selectedMonth.slice(0, 4));
  var monthNum = Number(selectedMonth.slice(5, 7));
  var currentMonthName = LEGACY_MONTH_NAMES[monthNum - 1];

  var ambiguousMessage =
    taskFormat === 'tracker'
      ? 'В листе «Трекер» не удалось однозначно определить блок за ' +
        currentMonthName +
        ' ' +
        year +
        '. Требуется уточнение структуры листа.'
      : 'В листе «П» не удалось однозначно определить рабочий период для ' +
        selectedMonth +
        '. Требуется уточнение структуры листа.';
  var schemaMessage =
    'Не удалось однозначно определить структуру колонок листа задач ' +
    sheetLabel +
    '. Требуется заголовок листа или явное описание колонок.';

  function failAmbiguous(reasonCode, decisions, message) {
    return fail(
      'TASK_PERIOD_AMBIGUOUS',
      message || ambiguousMessage,
      'period_ambiguous',
      reasonCode,
      decisions
    );
  }

  function failSchema(reasonCode) {
    return fail(
      'TASK_PERIOD_AMBIGUOUS',
      schemaMessage,
      'schema_unresolved',
      reasonCode,
      ['POLICY-02', 'POLICY-03']
    );
  }

  if (ledger.non_array_row_numbers.length > 0) {
    return failSchema('NON_ARRAY_RAW_ROWS');
  }

  /* 2. Column-schema discrimination -------------------------------------- */
  var hasCtxSchema = taHasOwn(ctx, 'column_schema');
  var hasInputSchema = taHasOwn(input, 'column_schema');
  var hasOptSchema = taHasOwn(opts, 'column_schema');
  function declaredSchema(present, value) {
    if (!present) {
      return null;
    }
    var safe = taJsonSafe(value);
    return { declared: true, value: safe === undefined ? null : safe };
  }
  sidecar.explicit_column_schema = {
    context: declaredSchema(hasCtxSchema, ctx.column_schema),
    adapter_input: declaredSchema(hasInputSchema, input.column_schema),
    options: declaredSchema(hasOptSchema, opts.column_schema),
  };

  var hasSheetSchema = hasInputSchema || hasCtxSchema;
  var sheetSchemaValue = hasInputSchema ? input.column_schema : ctx.column_schema;
  if (hasCtxSchema && hasInputSchema) {
    /* Reuse the accepted parser for neutral auto/null and semantic equality.
     * Empty rows isolate declaration merging from actual header validation. */
    var mergedSchema = recognizer.resolveTrackerColumnSchema(
      { rows: [], column_schema: ctx.column_schema },
      { column_schema: input.column_schema }
    );
    if (mergedSchema.status !== 'ok') {
      sidecar.schema_resolution = mergedSchema;
      sidecar.heading_scan_on_schema_error = headingScanOnSchemaError(
        values,
        recognizer,
        sheetName,
        taskFormat
      );
      return failSchema('COLUMN_SCHEMA_UNRESOLVED');
    }
    if (isExplicitSchemaValue(ctx.column_schema) || isExplicitSchemaValue(input.column_schema)) {
      sheetSchemaValue = mergedSchema.column_schema;
    }
  }
  var anyExplicit =
    (hasSheetSchema && isExplicitSchemaValue(sheetSchemaValue)) ||
    (hasOptSchema && isExplicitSchemaValue(opts.column_schema));

  var sheetInput = {
    source_sheet: sheetName,
    format: taskFormat,
    rows: values,
    format_metadata_available: false,
  };
  if (hasSheetSchema) {
    sheetInput.column_schema = sheetSchemaValue;
  }
  var schemaOptions = hasOptSchema ? { column_schema: opts.column_schema } : {};

  var schemaRes = recognizer.resolveTrackerColumnSchema(sheetInput, schemaOptions);
  sidecar.schema_resolution = schemaRes;

  var partitionSheetInput = sheetInput;
  var partitionOptions = schemaOptions;
  var layoutKind = null;
  var pendingFailure = null;
  var headerIdx = firstNonEmptyRowIndex(values);
  sidecar.partition_input = {
    mode: 'all_raw_rows',
    stripped_row_numbers: [],
    explicit_partition_schema: null,
  };

  function stripTo(schemaValue, mode) {
    var stripped = [];
    for (var s = 0; s <= headerIdx; s += 1) {
      stripped.push(s + 1);
    }
    partitionSheetInput = {
      source_sheet: sheetName,
      format: taskFormat,
      rows: toObjectRows(values, headerIdx + 1),
      format_metadata_available: false,
      column_schema: schemaValue,
    };
    partitionOptions = {};
    sidecar.partition_input = {
      mode: mode,
      stripped_row_numbers: stripped,
      explicit_partition_schema: schemaValue,
    };
  }

  var schemaDiagCodes = Array.isArray(schemaRes.diagnostics)
    ? schemaRes.diagnostics.map(function (d) {
        return d && d.code;
      })
    : [];

  if (schemaRes.status !== 'ok') {
    var headerRow = headerIdx >= 0 ? values[headerIdx] : null;
    if (
      taskFormat === 'plan' &&
      !anyExplicit &&
      schemaRes.error_code === 'AMBIGUOUS_COLUMN_SCHEMA' &&
      isUnambiguousLegacyPlanHeader(headerRow)
    ) {
      layoutKind = 'legacy_plan_b_link_c_status';
      sidecar.legacy_plan_header_row_number = headerIdx + 1;
      stripTo(TA_LEGACY_PLAN_PARTITION_SCHEMA, 'legacy_plan_header_stripped_object_rows');
    } else if (
      taskFormat === 'tracker' &&
      !anyExplicit &&
      schemaRes.error_code === 'AMBIGUOUS_COLUMN_SCHEMA' &&
      schemaDiagCodes.indexOf('PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER') !== -1 &&
      isShortTwoColumnTrackerHeader(headerRow)
    ) {
      sidecar.tracker_schema_source = 'short_two_col_working_month_header';
      sidecar.tracker_header_row_number = headerIdx + 1;
      stripTo('working_month_leading', 'short_tracker_header_stripped_object_rows');
    } else {
      sidecar.heading_scan_on_schema_error = headingScanOnSchemaError(
        values,
        recognizer,
        sheetName,
        taskFormat
      );
      return failSchema('COLUMN_SCHEMA_UNRESOLVED');
    }
  } else if (taskFormat === 'plan') {
    if (schemaRes.detection_mode === 'default_task_leading') {
      layoutKind = 'headerless_plan_unresolved';
      pendingFailure = {
        reason_code: 'PLAN_SCHEMA_REQUIRES_HEADER_OR_EXPLICIT_DECLARATION',
        decisions: ['POLICY-02', 'POLICY-03'],
        allow_not_found: true,
      };
    } else if (anyExplicit) {
      layoutKind = 'explicit_column_schema';
      if (!schemaRolesEqual(schemaRes.column_schema, TA_TASK_LEADING_ROLES)) {
        pendingFailure = {
          reason_code: 'EXPLICIT_PLAN_SCHEMA_MAPPING_UNSUPPORTED',
          decisions: ['POLICY-02', 'POLICY-03'],
          allow_not_found: false,
        };
      }
    } else if (schemaRolesEqual(schemaRes.column_schema, TA_TASK_LEADING_ROLES)) {
      layoutKind = 'observed_plan_task_leading';
    } else {
      layoutKind = 'plan_with_non_plan_header';
      pendingFailure = {
        reason_code: 'PLAN_HEADER_LAYOUT_UNSUPPORTED',
        decisions: ['POLICY-02', 'POLICY-03'],
        allow_not_found: false,
      };
    }
  } else {
    if (schemaRes.detection_mode === 'default_task_leading') {
      sidecar.tracker_schema_source = 'headerless_default';
      pendingFailure = {
        reason_code: 'TRACKER_HEADERLESS_REQUIRES_EXPLICIT_SCHEMA',
        decisions: ['POLICY-02', 'POLICY-03'],
        allow_not_found: false,
      };
    } else {
      sidecar.tracker_schema_source = anyExplicit ? 'explicit_column_schema' : 'header_detected';
      if (
        !schemaRolesEqual(schemaRes.column_schema, TA_WORKING_MONTH_ROLES) &&
        !isHeaderEvidencedLinkFirstTrackerSchema(schemaRes, sheetInput, recognizer)
      ) {
        pendingFailure = {
          reason_code: 'TRACKER_SCHEMA_NOT_LEGACY_COMPATIBLE',
          decisions: ['POLICY-02', 'POLICY-03'],
          allow_not_found: false,
        };
      }
    }
  }
  sidecar.plan_layout_kind = layoutKind;

  /* 3. Partition + candidate inspection ---------------------------------- */
  var partition = recognizer.partitionTrackerSheet(partitionSheetInput, partitionOptions);
  sidecar.partition = partition;
  if (!partition || partition.status !== 'ok') {
    sidecar.heading_scan_on_schema_error = headingScanOnSchemaError(
      values,
      recognizer,
      sheetName,
      taskFormat
    );
    return failSchema('PARTITION_ERROR');
  }

  var inspection = recognizer.inspectPeriodCandidates(partition, {
    requested_month: selectedMonth,
  });
  sidecar.period_inspection = inspection;
  effectiveInspection = inspection;

  if (partition.column_schema && pendingFailure === null && year >= 1000 && !ledger.non_json_cell_coordinates.length) {
    var operatorCatalog = null;
    getOperatorCatalog = function () {
      if (operatorCatalog === null) operatorCatalog = taOperatorBlockCatalog(partition, values, selectedMonth, recognizer);
      return operatorCatalog;
    };
  }

  if (taHasOwn(ctx, 'tasks_block_selection')) {
    var operatorMessage = 'Не удалось применить выбор блоков задач. Проверьте месяц отчёта и заново выберите блоки из трекера.';
    if (taHasOwn(ctx, 'tasks_resolution') || ctx.tasks_resolution_opt_in === true) {
      return failAmbiguous('BLOCK_SELECTION_CONFLICT', ['POLICY-02', 'POLICY-03'], operatorMessage);
    }
    if (!getOperatorCatalog) {
      return failAmbiguous('BLOCK_SELECTION_SCHEMA_UNRESOLVED', ['POLICY-02', 'POLICY-03'], operatorMessage);
    }
    var chosenBlocks = applyTasksBlockSelection(
      ctx.tasks_block_selection, getOperatorCatalog(), selectedMonth, values,
      partition, layoutKind, taskFormat, headerIdx + 1, getOperatorSourceToken
    );
    if (!chosenBlocks.ok) {
      if (chosenBlocks.reason_code === 'BLOCK_SELECTION_STALE_SOURCE') {
        operatorMessage = 'Данные трекера или месяц отчёта изменились. Выберите блоки задач заново.';
      }
      return failAmbiguous(chosenBlocks.reason_code, ['POLICY-02'], operatorMessage);
    }
    var selectedPeriods = chosenBlocks.periods.current.concat(chosenBlocks.periods.next);
    if (selectedPeriods.some(function (entry) { return entry.block.heading.heading_kind === 'paired_named_months_without_year'; })) {
      warnings.push('Для блоков с двумя месяцами без года месяц и год отчёта определены по вашему выбору. Даты задач сохранены из трекера.');
    }
    if (chosenBlocks.current.skipped_note_rows.length || chosenBlocks.next.skipped_note_rows.length) {
      warnings.push('В выбранных блоках есть строки с одним названием без полей задачи. Они пропущены.');
    }
    if (!chosenBlocks.next_bounds) warnings.push('План на следующий месяц пропущен по выбору пользователя.');
    sidecar.operator_block_selection = {
      current: chosenBlocks.periods.current.map(function (entry) { return entry.option; }),
      next: chosenBlocks.periods.next.map(function (entry) { return entry.option; }),
      skipped_note_rows: chosenBlocks.current.skipped_note_rows.concat(chosenBlocks.next.skipped_note_rows),
    };
    sidecar.compatibility_decision = {
      lane: 'operator_block_selection',
      allowed: true,
      selection_basis: 'per_run_named_or_ordinal_block_selection',
      owner_approved_rule: false,
      reason_code: null,
      unresolved_decisions: ['POLICY-02', 'POLICY-03'],
    };
    function coordinates(rows) {
      return rows.map(function (row) {
        return {
          source_order: row.source_order,
          row_number: row.source_order,
          raw_length: values[row.source_order - 1].length,
          source_coordinate: partition.column_schema.task_col + row.source_order,
        };
      });
    }
    sidecar.mapped_row_coordinates = {
      mapping: partition.column_schema.schema_id,
      current: coordinates(chosenBlocks.current.rows),
      next: coordinates(chosenBlocks.next.rows),
    };
    sidecar.outcome_kind = 'classified';
    sidecar.monthly_report_classification = {
      rule: 'automatic_current_completed_monthly_report',
      basis: 'historical_report_examples',
      owner_approved_rule: false,
    };
    return finish(buildClassifiedTasksItem(ctx, {
      task_format: taskFormat,
      selected_month: selectedMonth,
      warnings: warnings,
      current_rows: chosenBlocks.current.rows,
      next_rows: chosenBlocks.next.rows,
      current_from: chosenBlocks.current_bounds.from,
      current_to: chosenBlocks.current_bounds.to,
      next_from: chosenBlocks.next_bounds ? chosenBlocks.next_bounds.from : null,
      next_to: chosenBlocks.next_bounds ? chosenBlocks.next_bounds.to : null,
      include_completed_monthly_report: true,
    }));
  }

  // Opt-in resolution is validated against this exact source before legacy admission.
  // Recognition evidence stays unresolved: explicit test configuration is not approval.
  if (taHasOwn(ctx, 'tasks_resolution')) {
    if ((hasInputSchema && isExplicitSchemaValue(input.column_schema)) || (hasOptSchema && isExplicitSchemaValue(opts.column_schema))) {
      return failAmbiguous('EXPLICIT_SCHEMA_MUST_BE_IN_CONTEXT', ['POLICY-02','POLICY-03']);
    }
    var explicitResult = applyExplicitTasksResolution(ctx.tasks_resolution, response, ctx, partition, schemaRes, recognizer);
    if (!explicitResult.ok) return failAmbiguous(explicitResult.reason_code, ['POLICY-02','POLICY-03']);
    sidecar.explicit_resolution = explicitResult.evidence;
    sidecar.compatibility_decision = {
      lane: 'explicit_source_bound_resolution', allowed: true,
      selection_basis: 'explicit_per_run_configuration', owner_approved_rule: false,
      reason_code: null, unresolved_decisions: ['POLICY-02','POLICY-03'],
    };
    sidecar.mapped_row_coordinates = {
      mapping: partition.column_schema.schema_id,
      current: explicitResult.current_rows.map(function (row) { return { source_order: row.source_order, row_number: row.source_order, raw_length: values[row.source_order - 1].length, source_coordinate: row.source_coordinate }; }),
      next: explicitResult.next_rows.map(function (row) { return { source_order: row.source_order, row_number: row.source_order, raw_length: values[row.source_order - 1].length, source_coordinate: row.source_coordinate }; }),
    };
    sidecar.outcome_kind = 'explicitly_classified';
    return finish(buildExplicitTasksItem(ctx, explicitResult, warnings));
  }

  var invalidHeadings =
    inspection && inspection.candidates && Array.isArray(inspection.candidates.invalid_date_headings)
      ? inspection.candidates.invalid_date_headings
      : [];
  if (invalidHeadings.length > 0) {
    return failAmbiguous('INVALID_OR_INVERTED_DATE_HEADING', ['POLICY-02']);
  }

  if (pendingFailure !== null) {
    if (
      pendingFailure.allow_not_found &&
      inspection.resolution_state === 'no_matching_candidates'
    ) {
      return fail(
        'TASK_PERIOD_NOT_FOUND',
        'В листе «П» не найден рабочий период, заканчивающийся в ' + selectedMonth + '.',
        'period_not_found',
        pendingFailure.reason_code,
        pendingFailure.decisions
      );
    }
    return failAmbiguous(pendingFailure.reason_code, pendingFailure.decisions);
  }

  var currentRows = [];
  var nextRows = [];
  var currentFrom = null;
  var currentTo = null;
  var nextFrom = null;
  var nextTo = null;
  var decision = sidecar.compatibility_decision;

  var trackerNextAvailability = null;

  /* 4a. Tracker: source-evidenced and characterized legacy selection ------ */
  if (taskFormat === 'tracker') {
    var nextYm = legacyNextMonth(selectedMonth);
    var nextMonthNum = Number(nextYm.slice(5, 7));
    var nextYear = Number(nextYm.slice(0, 4));
    var nextMonthName = LEGACY_MONTH_NAMES[nextMonthNum - 1];

    var nextInspection = recognizer.inspectPeriodCandidates(partition, {
      requested_month: nextYm,
    });
    sidecar.next_period_inspection = nextInspection;

    var cur = evaluateTrackerMonthCompatibility(values, partition, inspection, monthNum);
    var fut = evaluateTrackerMonthCompatibility(values, partition, nextInspection, nextMonthNum);
    sidecar.legacy_characterization = {
      kind: 'legacy_tracker_bare_month',
      current: {
        month_name: cur.month_name,
        legacy_candidates: cur.legacy_blocks.map(summarizeLegacyBlock),
        recognizer_bare_month_rows: cur.recognizer_bare_month_rows,
        competing_candidate_banner_rows: cur.competing_candidate_banner_rows,
        verifications: cur.verifications,
        hazard: cur.hazard,
      },
      next: {
        month_name: fut.month_name,
        legacy_candidates: fut.legacy_blocks.map(summarizeLegacyBlock),
        recognizer_bare_month_rows: fut.recognizer_bare_month_rows,
        competing_candidate_banner_rows: fut.competing_candidate_banner_rows,
        verifications: fut.verifications,
        hazard: fut.hazard,
      },
    };
    var legacyCurrent = selectLegacyTrackerBlock(cur.legacy_blocks, year);
    var legacyNextTracker = selectLegacyTrackerBlock(fut.legacy_blocks, nextYear);
    var calendarBannerRows = cur.recognizer_bare_month_rows.concat(fut.recognizer_bare_month_rows);
    var hasNumberedTrackerBlock = partition.blocks.some(function (block) {
      return calendarBannerRows.indexOf(block.banner_row_number) !== -1 && block.observed_row_ordinals.length > 0;
    });
    var useLegacyTracker = !cur.hazard && !fut.hazard && fut.legacy_blocks.length <= 1 &&
      !hasNumberedTrackerBlock && legacyCurrent.block;

    if (useLegacyTracker) {
      decision.lane = 'characterized_legacy_tracker';
      var legacyTrackerNext = legacyNextTracker.block;
      currentRows = mapTrackerBlockRows(legacyCurrent.block, partition.column_schema);
      nextRows = legacyTrackerNext ? mapTrackerBlockRows(legacyTrackerNext, partition.column_schema) : [];
      sidecar.mapped_row_coordinates = {
        mapping: 'working_month_leading',
        current_marker_row_number: legacyCurrent.block.marker_row_number,
        current: sliceCoordinates(legacyCurrent.block),
        next_marker_row_number: legacyTrackerNext ? legacyTrackerNext.marker_row_number : null,
        next: legacyTrackerNext ? sliceCoordinates(legacyTrackerNext) : [],
      };
      sidecar.legacy_characterization.current_selection = {
        status: legacyCurrent.status, marker_row_number: legacyCurrent.block.marker_row_number,
      };
      sidecar.legacy_characterization.next_selection = {
        status: legacyNextTracker.status, marker_row_number: legacyTrackerNext ? legacyTrackerNext.marker_row_number : null,
      };
      if (legacyCurrent.status === 'fallback') {
        warnLegacyTrackerYear(currentMonthName, year);
      }
      if (legacyNextTracker.status === 'fallback') {
        warnLegacyTrackerYear(nextMonthName, nextYear);
      }
      decision.selection_basis = legacyCurrent.status === 'fallback'
        ? 'legacy_tracker_bare_month_dateless_fallback' : 'legacy_tracker_bare_month_row_year';
      if (!legacyTrackerNext) {
        trackerNextAvailability = summarizeAutomaticTrackerSelection({
          status: 'not_found', reason_code: 'TRACKER_NEXT_BLOCK_NOT_FOUND', candidates: [],
        });
      }
    } else {
      decision.lane = 'source_evidenced_tracker';
      var automaticBlocks = trackerAutomaticBlocks(partition);
      var selectedCurrent = selectAutomaticTrackerCurrent(
        trackerAutomaticCandidates(automaticBlocks, inspection, selectedMonth),
        !cur.hazard && legacyCurrent.status === 'fallback' ? legacyCurrent.block.marker_row_number : null
      );
      sidecar.automatic_tracker_selection = {
        current: summarizeAutomaticTrackerSelection(selectedCurrent),
        next: null,
        ignored_empty_ordinal_banner_rows: partition.blocks.filter(isEmptyOrdinalTrackerBlock)
          .map(function (block) { return block.banner_row_number; }),
      };
      if (selectedCurrent.status === 'not_found') {
        return fail(
          'TASK_PERIOD_NOT_FOUND',
          'В листе «Трекер» не найден блок за ' + currentMonthName + ' ' + year + '.',
          'period_not_found',
          selectedCurrent.reason_code,
          []
        );
      }
      if (selectedCurrent.status !== 'ok') {
        var currentReason = selectedCurrent.reason_code;
        var selectionHint = currentReason === 'TRACKER_SHORT_YEAR_NEEDS_SOURCE_EVIDENCE' ||
          currentReason === 'TRACKER_CURRENT_YEAR_NEEDS_SOURCE_EVIDENCE' ||
          currentReason === 'TRACKER_PERIOD_YEAR_CONFLICT'
          ? ' Укажите год полностью в заголовке или датах блока.'
          : ' Уточните границы периода в заголовках листа или выберите нужный блок.';
        var datePolicyIssue = currentReason === 'SELECTED_BLOCK_HAS_UNRESOLVED_ROW_POLICY';
        return failAmbiguous(currentReason, [datePolicyIssue ? 'POLICY-03' : 'POLICY-02'], ambiguousMessage + selectionHint);
      }
      if (selectedCurrent.fallback) warnLegacyTrackerYear(currentMonthName, year);

      var selectedNext = selectAutomaticTrackerNext(
        selectedCurrent.entry,
        trackerAutomaticCandidates(automaticBlocks, nextInspection, nextYm),
        nextYm,
        !fut.hazard && legacyNextTracker.status === 'fallback' ? legacyNextTracker.block.marker_row_number : null
      );
      if (selectedNext.fallback) warnLegacyTrackerYear(nextMonthName, nextYear);
      sidecar.automatic_tracker_selection.next = summarizeAutomaticTrackerSelection(selectedNext);
      sidecar.legacy_characterization.current_selection = sidecar.automatic_tracker_selection.current;
      sidecar.legacy_characterization.next_selection = sidecar.automatic_tracker_selection.next;

      var mappedCurrent = mapAutomaticTrackerBlock(selectedCurrent.entry, values, partition.column_schema);
      var mappedNext = selectedNext.entry
        ? mapAutomaticTrackerBlock(selectedNext.entry, values, partition.column_schema)
        : { rows: [], coordinates: [] };
      currentRows = mappedCurrent.rows;
      nextRows = mappedNext.rows;
      sidecar.mapped_row_coordinates = {
        mapping: 'working_month_leading',
        current_marker_row_number: selectedCurrent.entry.block.banner_row_number,
        current: mappedCurrent.coordinates,
        next_marker_row_number: selectedNext.entry ? selectedNext.entry.block.banner_row_number : null,
        next: mappedNext.coordinates,
      };
      sidecar.automatic_tracker_selection.resolved_short_dates = {
        current: selectedCurrent.entry.dates.resolved,
        next: selectedNext.entry ? selectedNext.entry.dates.resolved : [],
      };
      decision.selection_basis = selectedCurrent.fallback
        ? 'legacy_tracker_bare_month_dateless_fallback' : 'tracker_heading_and_source_dates';
      if (selectedNext.status !== 'ok') trackerNextAvailability = sidecar.automatic_tracker_selection.next;
    }

    if (trackerNextAvailability) {
      var unresolvedNext = trackerNextAvailability.status === 'unresolved';
      warnings.push(
        'В листе «Трекер» ' + (unresolvedNext ? 'не удалось однозначно определить' : 'не найден') +
        ' блок плана за ' + nextYm + '. Укажите следующий рабочий месяц в заголовке или выберите нужный блок.'
      );
    }

    function warnLegacyTrackerYear(monthName, calendarYear) {
      warnings.push(
        'В блоке «' + monthName + '» нет дат, по которым можно проверить год ' + calendarYear +
        '. Использован единственный найденный блок этого месяца.'
      );
    }

    warnings.push(
      'Источник «Трекер» не содержит явных границ рабочего периода. ' +
        'Для выбора используется месяц отчёта из панели.'
    );
  } else {
    /* 4b. П: named-month and legacy selection ---------------------------- */
    var planPartition = partition;
    var planInspection = inspection;
    var parentView = buildCharacterizedParentView(partition, values, recognizer);
    if (parentView !== null) {
      planPartition = parentView.partition;
      planInspection = recognizer.inspectPeriodCandidates(planPartition, {
        requested_month: selectedMonth,
      });
      effectiveInspection = planInspection;
      sidecar.characterized_parent_view = {
        applied: true,
        rule: 'legacy_colon_parent_rows_in_values_only_mode',
        owner_approved_rule: false,
        format_metadata_available: false,
        qualifying_blocks: parentView.qualifying_blocks,
        period_inspection: planInspection,
      };
    }
    var namedCurrent = selectAutomaticNamedPlan(planPartition, planInspection, selectedMonth);
    var namedNextMonth = legacyNextMonth(selectedMonth);
    var namedNextInspection = null;
    var namedNext = null;
    if (namedCurrent !== null || planPartition.blocks.some(function (block) {
      return namedPlanMonth(block) === namedNextMonth;
    })) {
      namedNextInspection = recognizer.inspectPeriodCandidates(planPartition, {
        requested_month: namedNextMonth,
      });
      namedNext = selectAutomaticNamedPlan(planPartition, namedNextInspection, namedNextMonth);
    }
    if (namedCurrent === null && namedNext && namedNext.status === 'ok') {
      namedCurrent = selectFullCalendarPlanRange(planInspection, selectedMonth);
    }
    if (namedCurrent !== null) {
      decision.lane = 'automatic_named_plan';
      decision.selection_basis = 'named_calendar_month_and_structural_group';
      var namedEvidence = { current: namedCurrent, next: null, orphan_row_numbers: [] };
      sidecar.automatic_plan_selection = namedEvidence;
      if (namedCurrent.status !== 'ok') {
        return failAmbiguous(namedCurrent.reason_code, ['POLICY-02']);
      }

      sidecar.next_period_inspection = namedNextInspection;
      namedNext = namedNext || selectFullCalendarPlanRange(namedNextInspection, namedNextMonth);
      if (namedNext === null) {
        var noNextCandidates = namedNextInspection.resolution_state === 'no_matching_candidates';
        namedNext = {
          status: noNextCandidates ? 'not_found' : 'unresolved',
          reason_code: noNextCandidates ? 'NEXT_NAMED_PLAN_NOT_FOUND' : 'NEXT_NAMED_PLAN_UNRESOLVED',
          candidate_banner_rows: taUnique([].concat.apply([], Object.values(namedNextInspection.candidates))
            .map(function (block) { return block.banner_row_number; }))
            .sort(function (a, b) { return a - b; }),
        };
      }

      var namedSchema = planPartition.column_schema;
      var namedCurrentRows = collectNamedPlanRows(namedCurrent, values, namedSchema, selectedMonth, recognizer);
      var namedNextRows = namedNext.status === 'ok'
        ? collectNamedPlanRows(namedNext, values, namedSchema, namedNextMonth, recognizer) : null;
      namedEvidence.current = namedCurrentRows.evidence;
      namedEvidence.next = namedNextRows ? namedNextRows.evidence : namedNext;
      namedEvidence.orphan_row_numbers = planPartition.orphan_rows.map(function (row) { return row.row_number; });

      var namedMapper = mapLegacyPlanRow;
      if (layoutKind !== 'legacy_plan_b_link_c_status') {
        var namedAuxiliary = inspectObservedPlanAuxiliaryRoles(values, schemaRes.header_row_number, [{
          rows: namedCurrentRows.source_rows.concat(namedNextRows ? namedNextRows.source_rows : [])
            .map(function (row) { return row.raw; }),
        }]);
        sidecar.plan_auxiliary_schema = namedAuxiliary;
        if (namedAuxiliary.unsupported_populated_columns.length > 0) {
          return failSchema('PLAN_AUXILIARY_ROLES_REQUIRE_HEADER_EVIDENCE');
        }
        namedMapper = function (row, index) {
          return mapObservedPlanRow(row, index, namedAuxiliary.confirmed_roles);
        };
      }
      var namedPeriods = [namedEvidence.current].concat(namedNextRows ? [namedEvidence.next] : []);
      if (namedPeriods.some(function (period) { return period.selected_blocks.length > 1; })) {
        warnings.push('В задачах листа «П» учтены связанные разделы выбранных месяцев.');
      }
      if (namedPeriods.some(function (period) { return period.unresolved_blocks.length > 0; })) {
        warnings.push('Связь некоторых разделов листа «П» с месячным планом требует уточнения. Эти разделы пропущены.');
      }
      if (namedEvidence.orphan_row_numbers.length || namedPeriods.some(function (period) {
        return period.unresolved_row_numbers.length > 0;
      })) {
        warnings.push('Строки без подтверждённой роли или рабочего месяца в листе «П» пропущены.');
      }
      if (namedPeriods.some(function (period) {
        return period.cross_period_task_row_numbers.length > 0 || period.unverified_date_row_numbers.length > 0;
      })) {
        warnings.push('Некоторые даты задач требуют проверки. Месяц задач определён по заголовкам листа «П».');
      }
      if (!namedNextRows) {
        warnings.push(namedNext.status === 'not_found'
          ? 'Следующий месяц в листе «П» не найден. Раздел плана не заполнен.'
          : 'Следующий месяц в листе «П» требует уточнения. Раздел плана не заполнен.');
      }
      var namedCurrentBounds = namedPlanBounds(selectedMonth);
      var namedNextBounds = namedNextRows ? namedPlanBounds(namedNextMonth) : null;
      sidecar.mapped_row_coordinates = {
        mapping: layoutKind === 'legacy_plan_b_link_c_status' ? layoutKind : 'observed_plan_task_leading',
        current_marker_row_number: namedCurrent.primary_banner_row_number,
        current: namedPlanCoordinates(namedCurrentRows.source_rows, namedSchema),
        next_marker_row_number: namedNext.primary_banner_row_number || null,
        next: namedNextRows ? namedPlanCoordinates(namedNextRows.source_rows, namedSchema) : [],
      };
      decision.allowed = true;
      sidecar.outcome_kind = namedNext.status === 'unresolved' || namedPeriods.some(function (period) {
        return period.unresolved_blocks.length > 0;
      }) ? 'classified_partial' : 'classified';
      sidecar.monthly_report_classification = {
        rule: 'automatic_current_completed_monthly_report',
        basis: 'historical_report_examples',
        owner_approved_rule: false,
      };
      return finish(buildClassifiedTasksItem(ctx, {
        task_format: taskFormat,
        selected_month: selectedMonth,
        warnings: warnings,
        current_rows: mapNamedPlanRows(namedCurrentRows.source_rows, namedMapper),
        next_rows: namedNextRows ? mapNamedPlanRows(namedNextRows.source_rows, namedMapper) : [],
        current_from: namedCurrentBounds.from,
        current_to: namedCurrentBounds.to,
        next_from: namedNextBounds ? namedNextBounds.from : null,
        next_to: namedNextBounds ? namedNextBounds.to : null,
        next_selection: namedNextRows ? null : namedNext,
        include_completed_monthly_report: true,
      }));
    }
    var legacyPlanBlocks = collectLegacyPlanBlocks(values);
    var legacyMatches = legacyPlanBlocks.filter(function (b) {
      return String(b.period_to || '').slice(0, 7) === selectedMonth;
    });
    sidecar.legacy_characterization = {
      kind: 'legacy_plan_explicit_range',
      legacy_blocks: legacyPlanBlocks.map(summarizeLegacyBlock),
      legacy_match_marker_rows: legacyMatches.map(function (b) {
        return b.marker_row_number;
      }),
    };
    decision.lane =
      layoutKind === 'legacy_plan_b_link_c_status'
        ? 'characterized_legacy_plan'
        : 'header_evidenced_plan_correction';

    if (planInspection.resolution_state === 'no_matching_candidates') {
      if (legacyMatches.length === 0) {
        return fail(
          'TASK_PERIOD_NOT_FOUND',
          'В листе «П» не найден рабочий период, заканчивающийся в ' + selectedMonth + '.',
          'period_not_found',
          'NO_MATCHING_CANDIDATES',
          []
        );
      }
      return failAmbiguous('LEGACY_SLICE_MISMATCH', ['POLICY-02']);
    }
    if (legacyMatches.length > 1) {
      return failAmbiguous(
        'LEGACY_MULTIPLE_PERIODS_FOR_MONTH',
        ['POLICY-02'],
        'В листе «П» найдено несколько рабочих периодов для ' + selectedMonth + '.'
      );
    }
    var selectedBlock = planInspection.selected_block;
    if (planInspection.resolution_state !== 'single_unambiguous_candidate' || !selectedBlock) {
      var pc = planInspection.candidates || {};
      var onlyStyleBlocksSelection =
        Array.isArray(pc.primary) &&
        pc.primary.length === 1 &&
        TA_NON_YEARLESS_BUCKETS.concat(['yearless']).every(function (bucket) {
          return bucket === 'primary' || !Array.isArray(pc[bucket]) || pc[bucket].length === 0;
        }) &&
        (planInspection.diagnostics || []).some(function (d) {
          return d && d.code === 'MISSING_STYLE_METADATA_VALUES_ONLY';
        });
      return failAmbiguous(
        onlyStyleBlocksSelection ? 'STYLE_BOUNDARY_UNCERTAIN' : 'PERIOD_CANDIDATES_REQUIRE_POLICY',
        ['POLICY-02']
      );
    }
    var sh = selectedBlock.heading;
    if (
      sh.heading_kind !== 'explicit_date_range' ||
      sh.matches_oct9_diagnostic_regex !== true ||
      sh.date_range_valid !== true
    ) {
      return failAmbiguous('NEWLY_RECOGNIZED_HEADING_REQUIRES_POLICY', [
        'POLICY-02',
        'POLICY-03',
      ]);
    }
    if (
      selectedBlock.style_boundary_uncertainty === true ||
      blockHasValuesOnlyNoteRows(selectedBlock)
    ) {
      return failAmbiguous('STYLE_BOUNDARY_UNCERTAIN', ['POLICY-02']);
    }
    if (
      selectedBlock.row_anomalies.length > 0 ||
      selectedBlock.cross_month_row_numbers.length > 0
    ) {
      return failAmbiguous('SELECTED_BLOCK_HAS_UNRESOLVED_ROW_POLICY', ['POLICY-03']);
    }
    if (planInspection.unresolved_decisions.length > 0) {
      return failAmbiguous('PERIOD_CANDIDATES_REQUIRE_POLICY', ['POLICY-02']);
    }
    var following = planPartition.blocks[selectedBlock.block_index + 1] || null;
    if (following && following.heading.matches_oct9_diagnostic_regex !== true) {
      return failAmbiguous('LEGACY_SLICE_WOULD_ABSORB_NEW_BOUNDARY', ['POLICY-02']);
    }
    var legacySelected = legacyMatches[0] || null;
    if (
      !legacySelected ||
      legacySelected.marker_row_number !== selectedBlock.banner_row_number ||
      legacySelected.period_from !== sh.explicit_period_from ||
      legacySelected.period_to !== sh.explicit_period_to
    ) {
      return failAmbiguous('LEGACY_SLICE_MISMATCH', ['POLICY-02']);
    }
    var selVerify = verifyLegacySliceAgainstPartition(legacySelected, planPartition, 'plan');
    sidecar.legacy_characterization.selected_verification = selVerify;
    if (!selVerify.ok) {
      return failAmbiguous(selVerify.reason_code, selVerify.unresolved_decisions);
    }

    /* Next period: tasks-normalize next-block rule on legacy blocks, then verified. */
    var expectedNextFrom = legacyAddDays(legacySelected.period_to, 1);
    var legacyNext = null;
    for (var nb = 0; nb < legacyPlanBlocks.length; nb += 1) {
      if (legacyPlanBlocks[nb].period_from === expectedNextFrom) {
        legacyNext = legacyPlanBlocks[nb];
        break;
      }
    }
    if (!legacyNext) {
      legacyNext =
        legacyPlanBlocks
          .filter(function (b) {
            return b.period_from && b.period_from > legacySelected.period_to;
          })
          .sort(function (a, b) {
            return a.period_from.localeCompare(b.period_from);
          })[0] || null;
    }

    var nextVerified = null;
    var nextStatus = 'not_found';
    var nextReason = null;
    if (legacyNext) {
      var nBlock = findBlockByBannerRow(planPartition, legacyNext.marker_row_number);
      var nh = nBlock ? nBlock.heading : null;
      var nVerify = verifyLegacySliceAgainstPartition(legacyNext, planPartition, 'plan');
      sidecar.legacy_characterization.next_verification = nVerify;
      var nextPolicySafe = true;
      if (layoutKind !== 'legacy_plan_b_link_c_status') {
        var nextPlanInspection = recognizer.inspectPeriodCandidates(planPartition, {
          requested_month: legacyNext.period_from.slice(0, 7),
        });
        sidecar.next_period_inspection = nextPlanInspection;
        nextPolicySafe =
          nextPlanInspection.resolution_state === 'single_unambiguous_candidate' &&
          nextPlanInspection.selected_block !== null &&
          nextPlanInspection.selected_block.banner_row_number === legacyNext.marker_row_number &&
          nextPlanInspection.unresolved_decisions.length === 0;
      }
      if (
        nh &&
        nh.heading_kind === 'explicit_date_range' &&
        nh.date_range_valid === true &&
        nh.matches_oct9_diagnostic_regex === true &&
        nh.is_supplemental !== true &&
        nh.is_substream !== true &&
        nh.explicit_period_from === legacyNext.period_from &&
        nh.explicit_period_to === legacyNext.period_to &&
        nVerify.ok &&
        nextPolicySafe
      ) {
        nextVerified = legacyNext;
        nextStatus = 'ok';
      } else {
        nextStatus = 'skipped_hazard';
        nextReason = !nextPolicySafe
          ? 'NEXT_PERIOD_CANDIDATES_REQUIRE_POLICY'
          : nVerify.ok ? 'NEXT_HEADING_NOT_LEGACY_EXPLICIT_RANGE' : nVerify.reason_code;
      }
    }
    sidecar.legacy_characterization.next_selection = {
      status: nextStatus,
      reason_code: nextReason,
      marker_row_number: legacyNext ? legacyNext.marker_row_number : null,
    };

    sidecar.characterized_legacy_parent_rows = parentRowsForBanner(
      parentView,
      legacySelected.marker_row_number
    ).concat(nextVerified ? parentRowsForBanner(parentView, nextVerified.marker_row_number) : []);

    var mapper = mapLegacyPlanRow;
    if (layoutKind !== 'legacy_plan_b_link_c_status') {
      var auxiliaryEvidence = inspectObservedPlanAuxiliaryRoles(
        values, schemaRes.header_row_number, [legacySelected, nextVerified]
      );
      sidecar.plan_auxiliary_schema = auxiliaryEvidence;
      if (auxiliaryEvidence.unsupported_populated_columns.length > 0) {
        return failSchema('PLAN_AUXILIARY_ROLES_REQUIRE_HEADER_EVIDENCE');
      }
      mapper = function (row, index) {
        return mapObservedPlanRow(row, index, auxiliaryEvidence.confirmed_roles);
      };
    }
    decision.selection_basis = 'legacy_plan_explicit_full_month_range_end_month';

    currentFrom = legacySelected.period_from;
    currentTo = legacySelected.period_to;
    currentRows = legacyAttachParentContext(
      legacySelected.rows.map(mapper).filter(function (row) {
        return row.task;
      })
    );

    if (nextVerified) {
      nextFrom = nextVerified.period_from;
      nextTo = nextVerified.period_to;
      nextRows = legacyAttachParentContext(
        nextVerified.rows.map(mapper).filter(function (row) {
          return row.task;
        })
      );
    } else if (nextStatus === 'skipped_hazard') {
      warnings.push(
        'Следующий рабочий период в листе «П» требует уточнения структуры. ' +
          'Раздел плана не заполнен.'
      );
    } else {
      warnings.push(
        'Следующий рабочий период в листе «П» не найден. ' +
          'Раздел плана может быть пустым.'
      );
    }

    sidecar.mapped_row_coordinates = {
      mapping:
        layoutKind === 'legacy_plan_b_link_c_status'
          ? 'legacy_plan_b_link_c_status'
          : 'observed_plan_task_leading',
      current_marker_row_number: legacySelected.marker_row_number,
      current: sliceCoordinates(legacySelected),
      next_marker_row_number: nextVerified ? nextVerified.marker_row_number : null,
      next: nextVerified ? sliceCoordinates(nextVerified) : [],
    };
  }

  /* 5. Classification on the accepted lane ------------------------------- */
  decision.allowed = true;
  if (trackerNextAvailability && trackerNextAvailability.status === 'unresolved') {
    decision.reason_code = trackerNextAvailability.reason_code;
    decision.unresolved_decisions = ['POLICY-02'];
    sidecar.outcome_kind = 'classified_partial';
  } else {
    decision.reason_code = null;
    decision.unresolved_decisions = [];
    sidecar.outcome_kind = 'classified';
  }

  var includeCompletedMonthlyReport = decision.lane === 'source_evidenced_tracker';
  if (includeCompletedMonthlyReport) {
    sidecar.monthly_report_classification = {
      rule: 'automatic_current_completed_monthly_report',
      basis: 'historical_report_examples',
      owner_approved_rule: false,
    };
  }
  var item = buildClassifiedTasksItem(ctx, {
    task_format: taskFormat,
    selected_month: selectedMonth,
    warnings: warnings,
    current_rows: currentRows,
    next_rows: nextRows,
    current_from: currentFrom,
    current_to: currentTo,
    next_from: nextFrom,
    next_to: nextTo,
    next_selection: trackerNextAvailability,
    include_completed_monthly_report: includeCompletedMonthlyReport,
  });
  return finish(item);
}

/** Thin tasks-normalize wrapper: returns n8n items. */
function runTasksNormalize(response, ctx, recognizer, options) {
  var result = adaptTasksSheetRead(
    { context: ctx, response: response },
    recognizer,
    options
  );
  return [{ json: result.tasks_item }];
}

function createTasksAdapter(recognizer) {
  assertRecognizer(recognizer);
  return {
    TASKS_ADAPTER_VERSION: TASKS_ADAPTER_VERSION,
    TASKS_SIDECAR_SCHEMA_VERSION: TASKS_SIDECAR_SCHEMA_VERSION,
    TASKS_SIDECAR_FIELD: TASKS_SIDECAR_FIELD,
    buildRawValuesLedger: buildRawValuesLedger,
    buildTasksSourceFingerprint: buildTasksSourceFingerprint,
    adaptTasksSheetRead: function (adapterInput, options) {
      return adaptTasksSheetRead(adapterInput, recognizer, options);
    },
    runTasksNormalize: function (response, ctx, options) {
      return runTasksNormalize(response, ctx, recognizer, options);
    },
  };
}

var TasksAdapter = {
  TASKS_ADAPTER_VERSION: TASKS_ADAPTER_VERSION,
  TASKS_SIDECAR_SCHEMA_VERSION: TASKS_SIDECAR_SCHEMA_VERSION,
  TASKS_SIDECAR_FIELD: TASKS_SIDECAR_FIELD,
  buildRawValuesLedger: buildRawValuesLedger,
  buildTasksSourceFingerprint: buildTasksSourceFingerprint,
  adaptTasksSheetRead: adaptTasksSheetRead,
  runTasksNormalize: runTasksNormalize,
  createTasksAdapter: createTasksAdapter,
};

if (typeof module === 'object' && module && module.exports) {
  module.exports = TasksAdapter;
} else if (typeof exports === 'object' && exports) {
  exports.TASKS_ADAPTER_VERSION = TasksAdapter.TASKS_ADAPTER_VERSION;
  exports.TASKS_SIDECAR_SCHEMA_VERSION = TasksAdapter.TASKS_SIDECAR_SCHEMA_VERSION;
  exports.TASKS_SIDECAR_FIELD = TasksAdapter.TASKS_SIDECAR_FIELD;
  exports.buildRawValuesLedger = TasksAdapter.buildRawValuesLedger;
  exports.buildTasksSourceFingerprint = TasksAdapter.buildTasksSourceFingerprint;
  exports.adaptTasksSheetRead = TasksAdapter.adaptTasksSheetRead;
  exports.runTasksNormalize = TasksAdapter.runTasksNormalize;
  exports.createTasksAdapter = TasksAdapter.createTasksAdapter;
}
