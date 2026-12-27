'use strict';

/**
 * Reusable Tracker Heading, Column-Schema & Structural-Block Recognition
 *
 * Runtime-neutral, dependency-free JavaScript component suitable for
 * n8n Code-node adapters and offline verification suites.
 *
 * Epistemic & Policy Guardrail (POLICY-01..04):
 * - Separates column-schema discrimination, heading syntax recognition,
 *   conservative row/block partitioning, and candidate inspection from
 *   unapproved business selection rules.
 * - Never infers missing years, paired-month period boundaries, cooperation
 *   start anchors, multi-block merges, cross-month row movements, or
 *   report-section status mappings.
 * - Keeps diagnostics and safe_heading_catalog strictly free of untrusted
 *   private cell strings, URLs, executor names, status prose, or unrecognized
 *   banner text.
 */

var TRACKER_RECOGNITION_VERSION = '1.0.0';
var TRACKER_REAL_SCHEMA_CANDIDATE_VERSION = '1.1.0';

var OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE =
  'план\\s+работ\\s+на\\s+(\\d+)\\s*[-–—]?\\s*(?:й|ый)?\\s+месяц\\s*\\((\\d{2}\\.\\d{2}\\.\\d{4})\\s*[-–—]\\s*(\\d{2}\\.\\d{2}\\.\\d{4})\\)';

var OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX =
  /план\s+работ\s+на\s+(\d+)\s*[-–—]?\s*(?:й|ый)?\s+месяц\s*\((\d{2}\.\d{2}\.\d{4})\s*[-–—]\s*(\d{2}\.\d{2}\.\d{4})\)/i;

var HAS_OWN = Object.prototype.hasOwnProperty;

function hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && HAS_OWN.call(obj, key);
}

function pad2(num) {
  return num < 10 ? '0' + String(num) : String(num);
}

function pad4(num) {
  var s = String(num);
  while (s.length < 4) {
    s = '0' + s;
  }
  return s;
}

function daysInCalendarMonth(year, month) {
  var probe = new Date(Date.UTC(2000, 0, 1));
  probe.setUTCFullYear(year, month, 0);
  return probe.getUTCDate();
}

function isFullCalendarMonthRange(fromIso, toIso) {
  if (typeof fromIso !== 'string' || typeof toIso !== 'string') {
    return false;
  }
  if (fromIso.slice(0, 7) !== toIso.slice(0, 7)) {
    return false;
  }
  var yr = Number(fromIso.slice(0, 4));
  var mo = Number(fromIso.slice(5, 7));
  var expectedStart = pad4(yr) + '-' + pad2(mo) + '-01';
  var expectedEnd =
    pad4(yr) + '-' + pad2(mo) + '-' + pad2(daysInCalendarMonth(yr, mo));
  return fromIso === expectedStart && toIso === expectedEnd;
}

function isCrossRealmDateObject(val) {
  if (val === null || typeof val !== 'object') {
    return false;
  }
  if (
    !(val instanceof Date) &&
    Object.prototype.toString.call(val) !== '[object Date]'
  ) {
    return false;
  }
  if (typeof val.getTime !== 'function') {
    return false;
  }
  try {
    Date.prototype.getTime.call(val);
    return true;
  } catch (_err) {
    return false;
  }
}

var RUSSIAN_MONTH_MAP = new Map([
  // Russian month names (nominative, genitive, prepositional)
  ['январь', 1],
  ['января', 1],
  ['январе', 1],
  ['февраль', 2],
  ['февраля', 2],
  ['феврале', 2],
  ['март', 3],
  ['марта', 3],
  ['марте', 3],
  ['апрель', 4],
  ['апреля', 4],
  ['апреле', 4],
  ['май', 5],
  ['мая', 5],
  ['мае', 5],
  ['июнь', 6],
  ['июня', 6],
  ['июне', 6],
  ['июль', 7],
  ['июля', 7],
  ['июле', 7],
  ['август', 8],
  ['августа', 8],
  ['августе', 8],
  ['сентябрь', 9],
  ['сентября', 9],
  ['сентябре', 9],
  ['октябрь', 10],
  ['октября', 10],
  ['октябре', 10],
  ['ноябрь', 11],
  ['ноября', 11],
  ['ноябре', 11],
  ['декабрь', 12],
  ['декабря', 12],
  ['декабре', 12],
  // English month names (full and common 3-letter forms)
  ['january', 1],
  ['jan', 1],
  ['february', 2],
  ['feb', 2],
  ['march', 3],
  ['mar', 3],
  ['april', 4],
  ['apr', 4],
  ['may', 5],
  ['june', 6],
  ['jun', 6],
  ['july', 7],
  ['jul', 7],
  ['august', 8],
  ['aug', 8],
  ['september', 9],
  ['sep', 9],
  ['sept', 9],
  ['october', 10],
  ['oct', 10],
  ['november', 11],
  ['nov', 11],
  ['december', 12],
  ['dec', 12],
]);

var SUBSTREAM_KIND_MAP = new Map([
  ['local', 'local'],
  ['локал', 'local'],
  ['локальному seo', 'local'],
  ['локальному сео', 'local'],
  ['serm', 'serm'],
  ['серм', 'serm'],
  ['репутации', 'serm'],
  ['управлению репутацией', 'serm'],
  ['technical', 'technical'],
  ['tech', 'technical'],
  ['тех', 'technical'],
  ['тех.', 'technical'],
  ['тех части', 'technical'],
  ['тех. части', 'technical'],
  ['технической части', 'technical'],
  ['технике', 'technical'],
  ['content', 'content'],
  ['контент', 'content'],
  ['контенту', 'content'],
  ['текстам', 'content'],
  ['копирайтингу', 'content'],
  ['links', 'links'],
  ['linkbuilding', 'links'],
  ['линкбилдинг', 'links'],
  ['линкбилдингу', 'links'],
  ['ссылкам', 'links'],
  ['ссылочному', 'links'],
  ['внешней оптимизации', 'links'],
]);

var DEFAULT_ALLOWED_SCHEMES = [
  { sheet_name: 'П', format: 'plan', expected_range: 'A:J' },
  { sheet_name: 'Plan', format: 'plan', expected_range: 'A:J' },
  { sheet_name: 'Трекер', format: 'tracker', expected_range: 'A:K' },
  { sheet_name: 'Tracker', format: 'tracker', expected_range: 'A:K' },
];

var HEADER_WORKING_MONTH_LABELS = new Set([
  'месяц работы',
  'месяц работ',
  'рабочий месяц',
  'working month',
  'work month',
]);

var HEADER_TASK_LABELS = new Set([
  'задача',
  'задачи',
  'наименование задачи',
  'название задачи',
  'работа',
  'работы',
  'task',
  'tasks',
  'task title',
  'task name',
  'work item',
]);

var HEADER_START_DATE_LABELS = new Set([
  'дата начала',
  'дата старта',
  'start date',
  'date start',
]);

var HEADER_END_DATE_LABELS = new Set([
  'дата окончания',
  'дата завершения',
  'end date',
  'date end',
  'finish date',
]);

var HEADER_TASK_STATUS_LABELS = new Set([
  'статус по задаче',
  'статус задачи',
  'статус',
  'task status',
  'status',
]);

var HEADER_DELIVERABLE_REF_LABELS = new Set([
  'ссылка на документ',
  'ссылка',
  'doc link',
  'file link',
  'deliverable link',
  'deliverable',
  'link',
]);

var HEADER_EXECUTOR_LABELS = new Set([
  'исполнитель',
  'assignee',
  'owner',
  'executor',
]);

var HEADER_FILE_STATUS_LABELS = new Set([
  'статус файла',
  'file status',
  'doc status',
]);

var HEADER_OTHER_SIBLING_LABELS = new Set([
  'дедлайн',
  'дата согласования файла',
  'дата реализации',
  'комментарий',
  'примечание',
  'deadline',
  'due date',
  'approval date',
  'implementation date',
  'comment',
  'notes',
]);

var CORE_HEADER_ROLES = [
  'WORKING_MONTH',
  'TASK',
  'START_DATE',
  'END_DATE',
  'TASK_STATUS',
  'FILE_STATUS',
];

var UNIQUE_HEADER_ROLES = [
  'WORKING_MONTH',
  'TASK',
  'START_DATE',
  'END_DATE',
  'TASK_STATUS',
  'DELIVERABLE_REF',
  'EXECUTOR',
  'FILE_STATUS',
];

var ALL_KNOWN_HEADER_ROLES = [
  'WORKING_MONTH',
  'TASK',
  'START_DATE',
  'END_DATE',
  'TASK_STATUS',
  'DELIVERABLE_REF',
  'EXECUTOR',
  'FILE_STATUS',
  'OTHER_SIBLING',
];

var CAPACITY_BUDGET_TAB_NAMES = new Set([
  'план',
  'план (раб)',
  'план(раб)',
]);

var DOT_DATE_EXACT_RE = /^(\d{2})\.(\d{2})\.(\d{4})$/;
var ISO_DATE_EXACT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

var DOT_DATE_LOOSE_RE = /^(\d{1,6})\.(\d{1,4})\.(\d{1,6})$/;
var ISO_DATE_LOOSE_RE = /^(\d{1,6})-(\d{1,4})-(\d{1,6})$/;

var COL_LETTERS_RE = /^[A-Z]{1,2}$/;

var WORKING_MONTH_ORDINAL_CELL_RE =
  /^(\d+)\s*[-–—\u2212]?\s*(?:й|ый|ой)?(?:\s+месяц)?$/i;

function normalizeFold(str) {
  return str
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е');
}

function colIndexToLetter(colIdx) {
  var n = colIdx + 1;
  var out = '';
  while (n > 0) {
    var rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function colLetterToIndex(colLetter) {
  if (typeof colLetter !== 'string' || !COL_LETTERS_RE.test(colLetter)) {
    return -1;
  }
  var idx = 0;
  for (var i = 0; i < colLetter.length; i += 1) {
    idx = idx * 26 + (colLetter.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function uniqueStrings(list) {
  var seen = new Set();
  var out = [];
  for (var i = 0; i < list.length; i += 1) {
    var item = list[i];
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function uniqueSortedNumbers(list) {
  var seen = new Set();
  var out = [];
  for (var i = 0; i < list.length; i += 1) {
    var num = list[i];
    if (typeof num === 'number' && Number.isInteger(num) && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  }
  out.sort(function (a, b) {
    return a - b;
  });
  return out;
}

/**
 * Validates an explicit calendar date string in 'DD.MM.YYYY' or 'YYYY-MM-DD'.
 */
function validateExplicitCalendarDate(dateStr) {
  if (typeof dateStr !== 'string') {
    return {
      valid: false,
      format: null,
      iso_date: null,
      year: null,
      month: null,
      day: null,
      error_code: 'INVALID_DATE_SYNTAX',
    };
  }

  var format = null;
  var year = 0;
  var month = 0;
  var day = 0;

  var dotMatch = DOT_DATE_EXACT_RE.exec(dateStr);
  if (dotMatch) {
    format = 'DD.MM.YYYY';
    day = Number(dotMatch[1]);
    month = Number(dotMatch[2]);
    year = Number(dotMatch[3]);
  } else {
    var isoMatch = ISO_DATE_EXACT_RE.exec(dateStr);
    if (isoMatch) {
      format = 'YYYY-MM-DD';
      year = Number(isoMatch[1]);
      month = Number(isoMatch[2]);
      day = Number(isoMatch[3]);
    } else {
      return {
        valid: false,
        format: null,
        iso_date: null,
        year: null,
        month: null,
        day: null,
        error_code: 'INVALID_DATE_SYNTAX',
      };
    }
  }

  if (year < 1000 || year > 9999) {
    return {
      valid: false,
      format: format,
      iso_date: null,
      year: null,
      month: null,
      day: null,
      error_code: 'YEAR_OUT_OF_RANGE',
    };
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return {
      valid: false,
      format: format,
      iso_date: null,
      year: null,
      month: null,
      day: null,
      error_code: 'INVALID_CALENDAR_DATE',
    };
  }

  var probe = new Date(Date.UTC(2000, 0, 1));
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return {
      valid: false,
      format: format,
      iso_date: null,
      year: null,
      month: null,
      day: null,
      error_code: 'INVALID_CALENDAR_DATE',
    };
  }

  return {
    valid: true,
    format: format,
    iso_date: pad4(year) + '-' + pad2(month) + '-' + pad2(day),
    year: year,
    month: month,
    day: day,
    error_code: null,
  };
}

/**
 * Classifies worksheet format strictly from worksheet title strings without
 * guessing on ambiguity or near-matches. Diagnostics never echo raw sheet names.
 */
function classifyTrackerSheetFormat(sheetNames, options) {
  var opts = options && typeof options === 'object' ? options : {};

  if (!Array.isArray(sheetNames)) {
    return {
      status: 'error',
      error_code: 'INVALID_SHEET_LIST',
      format: null,
      selected_sheet: null,
      expected_range: null,
      candidate_sheets: [],
      ignored_sheet_names: [],
      diagnostics: [
        { code: 'SHEET_NAMES_NOT_ARRAY', sheet_index: null, role_hint: null },
      ],
    };
  }

  var rawSchemes = DEFAULT_ALLOWED_SCHEMES;
  if (hasOwn(opts, 'allowedSchemes') && opts.allowedSchemes !== undefined) {
    if (!Array.isArray(opts.allowedSchemes) || opts.allowedSchemes.length === 0) {
      return {
        status: 'error',
        error_code: 'INVALID_ALLOWED_SCHEMES',
        format: null,
        selected_sheet: null,
        expected_range: null,
        candidate_sheets: [],
        ignored_sheet_names: [],
        diagnostics: [
          { code: 'INVALID_ALLOWED_SCHEMES_CONFIG', sheet_index: null, role_hint: null },
        ],
      };
    }
    for (var sIdx = 0; sIdx < opts.allowedSchemes.length; sIdx += 1) {
      var sc = opts.allowedSchemes[sIdx];
      if (
        !sc ||
        typeof sc !== 'object' ||
        !hasOwn(sc, 'sheet_name') ||
        typeof sc.sheet_name !== 'string' ||
        sc.sheet_name.length === 0 ||
        !hasOwn(sc, 'format') ||
        typeof sc.format !== 'string' ||
        sc.format.length === 0 ||
        !hasOwn(sc, 'expected_range') ||
        typeof sc.expected_range !== 'string' ||
        sc.expected_range.length === 0
      ) {
        return {
          status: 'error',
          error_code: 'INVALID_ALLOWED_SCHEMES',
          format: null,
          selected_sheet: null,
          expected_range: null,
          candidate_sheets: [],
          ignored_sheet_names: [],
          diagnostics: [
            { code: 'INVALID_ALLOWED_SCHEMES_CONFIG', sheet_index: null, role_hint: null },
          ],
        };
      }
    }
    rawSchemes = opts.allowedSchemes;
  }

  var schemeByExactName = new Map();
  var foldedSchemeNames = new Set();
  for (var i = 0; i < rawSchemes.length; i += 1) {
    var scheme = rawSchemes[i];
    if (!schemeByExactName.has(scheme.sheet_name)) {
      schemeByExactName.set(scheme.sheet_name, {
        sheet_name: scheme.sheet_name,
        format: scheme.format,
        expected_range: scheme.expected_range,
      });
    }
    foldedSchemeNames.add(normalizeFold(scheme.sheet_name));
  }

  var matchedSheetSet = new Set();
  var nonMatchingEntries = [];
  var diagnostics = [];

  for (var idx = 0; idx < sheetNames.length; idx += 1) {
    var entry = sheetNames[idx];
    if (typeof entry !== 'string') {
      diagnostics.push({
        code: 'NON_STRING_SHEET_NAME_ENTRY',
        sheet_index: idx,
        role_hint: 'other_sibling_sheet',
      });
      continue;
    }

    if (schemeByExactName.has(entry)) {
      matchedSheetSet.add(entry);
    } else {
      var folded = normalizeFold(entry);
      var roleHint = 'other_sibling_sheet';
      if (foldedSchemeNames.has(folded)) {
        roleHint = 'near_match_unrecognized';
      } else if (CAPACITY_BUDGET_TAB_NAMES.has(folded)) {
        roleHint = 'capacity_budget_candidate';
      }
      nonMatchingEntries.push({
        name: entry,
        sheet_index: idx,
        role_hint: roleHint,
      });
    }
  }

  var matchedSchemes = [];
  schemeByExactName.forEach(function (schemeObj, exactName) {
    if (matchedSheetSet.has(exactName)) {
      matchedSchemes.push(schemeObj);
    }
  });

  var ignoredSheetNames = nonMatchingEntries.map(function (item) {
    return item.name;
  });

  if (matchedSchemes.length === 0) {
    if (sheetNames.length === 0) {
      diagnostics.push({
        code: 'EMPTY_SHEET_LIST',
        sheet_index: null,
        role_hint: null,
      });
    }
    for (var uIdx = 0; uIdx < nonMatchingEntries.length; uIdx += 1) {
      var nm = nonMatchingEntries[uIdx];
      if (nm.role_hint === 'near_match_unrecognized') {
        diagnostics.push({
          code: 'NEAR_MATCH_SHEET_NAME_NOT_AUTO_ACCEPTED',
          sheet_index: nm.sheet_index,
          role_hint: 'near_match_unrecognized',
        });
      } else {
        diagnostics.push({
          code: 'UNSUPPORTED_SHEET_NAME',
          sheet_index: nm.sheet_index,
          role_hint: nm.role_hint,
        });
      }
    }
    return {
      status: 'error',
      error_code: 'TASK_FORMAT_UNSUPPORTED',
      format: null,
      selected_sheet: null,
      expected_range: null,
      candidate_sheets: [],
      ignored_sheet_names: ignoredSheetNames,
      diagnostics: diagnostics,
    };
  }

  if (matchedSchemes.length >= 2) {
    diagnostics.push({
      code: 'MULTIPLE_SUPPORTED_TASK_SHEETS',
      sheet_index: null,
      role_hint: null,
    });
    for (var aIdx = 0; aIdx < nonMatchingEntries.length; aIdx += 1) {
      var ambSibling = nonMatchingEntries[aIdx];
      if (ambSibling.role_hint === 'near_match_unrecognized') {
        diagnostics.push({
          code: 'NEAR_MATCH_SHEET_NAME_NOT_AUTO_ACCEPTED',
          sheet_index: ambSibling.sheet_index,
          role_hint: 'near_match_unrecognized',
        });
      }
      diagnostics.push({
        code: 'SIBLING_SHEETS_IGNORED_BY_FORMAT_RULE',
        sheet_index: ambSibling.sheet_index,
        role_hint: ambSibling.role_hint,
      });
    }
    return {
      status: 'error',
      error_code: 'TASK_FORMAT_AMBIGUOUS',
      format: null,
      selected_sheet: null,
      expected_range: null,
      candidate_sheets: matchedSchemes.map(function (s) {
        return s.sheet_name;
      }),
      ignored_sheet_names: ignoredSheetNames,
      diagnostics: diagnostics,
    };
  }

  var chosen = matchedSchemes[0];
  for (var k = 0; k < nonMatchingEntries.length; k += 1) {
    var sib = nonMatchingEntries[k];
    if (sib.role_hint === 'near_match_unrecognized') {
      diagnostics.push({
        code: 'NEAR_MATCH_SHEET_NAME_NOT_AUTO_ACCEPTED',
        sheet_index: sib.sheet_index,
        role_hint: 'near_match_unrecognized',
      });
    }
    diagnostics.push({
      code: 'SIBLING_SHEETS_IGNORED_BY_FORMAT_RULE',
      sheet_index: sib.sheet_index,
      role_hint: sib.role_hint,
    });
  }

  return {
    status: 'ok',
    error_code: null,
    format: chosen.format,
    selected_sheet: chosen.sheet_name,
    expected_range: chosen.expected_range,
    candidate_sheets: [chosen.sheet_name],
    ignored_sheet_names: ignoredSheetNames,
    diagnostics: diagnostics,
  };
}

function makeUnrecognizedHeading(matchesOct9) {
  return {
    recognized: false,
    heading_kind: null,
    confidence: null,
    matches_oct9_diagnostic_regex: Boolean(matchesOct9),
    ordinal_month: null,
    calendar_year: null,
    calendar_month: null,
    paired_calendar_months: null,
    named_year_month: null,
    date_range_valid: null,
    explicit_period_from: null,
    explicit_period_to: null,
    period_start_year_month: null,
    period_end_year_month: null,
    implementation_month: null,
    is_supplemental: false,
    is_substream: false,
    substream_kind: null,
    syntactic_year_month_hints: [],
    ambiguity_codes: [],
    unresolved_fields: [],
  };
}

function parsePositiveOrdinalInt(digitsStr) {
  if (typeof digitsStr !== 'string' || !/^\d+$/.test(digitsStr)) {
    return null;
  }
  if (digitsStr.length > 4) {
    return null;
  }
  var val = Number(digitsStr);
  if (!Number.isInteger(val) || val < 1) {
    return null;
  }
  return val;
}

function stripSupplementalMarkers(foldedText) {
  var current = foldedText;
  var isSupplemental = false;

  var leadingRe = /^(?:дополнительн(?:ый|ое|ая)|доп\.?)\s+(?=план(?:$|[\s(-]))/i;
  if (leadingRe.test(current)) {
    isSupplemental = true;
    current = current.replace(leadingRe, '').trim();
  }

  var parenSuppRe =
    /\s*\(\s*(?:дополнительн(?:ый|ое|ая)(?:\s+план)?|доп\.?(?:\s+план)?)\s*\)\s*/gi;
  if (parenSuppRe.test(current)) {
    isSupplemental = true;
    current = current.replace(parenSuppRe, ' ').replace(/\s+/g, ' ').trim();
  }

  var trailingDashSuppRe =
    /\s*[-–—\u2212]\s*(?:дополнительн(?:ый|ое|ая)(?:\s+план)?|доп\.?\s+план|доп\.?)$/;
  if (trailingDashSuppRe.test(current)) {
    isSupplemental = true;
    current = current.replace(trailingDashSuppRe, '').trim();
  }

  return {
    text: current,
    is_supplemental: isSupplemental,
  };
}

function classifySubstreamKind(rawTargetFolded) {
  var cleaned = rawTargetFolded.replace(/\s+/g, ' ').trim();
  if (SUBSTREAM_KIND_MAP.has(cleaned)) {
    return SUBSTREAM_KIND_MAP.get(cleaned);
  }
  return 'other';
}

function parseMonthYearClause(clauseFolded) {
  var match = /^([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?$/.exec(clauseFolded);
  if (!match || !RUSSIAN_MONTH_MAP.has(match[1])) {
    return null;
  }
  var calMonth = RUSSIAN_MONTH_MAP.get(match[1]);
  var calYear = null;
  var yrInvalid = false;
  if (match[2] !== undefined) {
    if (/^\d{4}$/.test(match[2])) {
      var yrNum = Number(match[2]);
      if (yrNum >= 1000 && yrNum <= 9999) {
        calYear = yrNum;
      } else {
        yrInvalid = true;
      }
    } else {
      yrInvalid = true;
    }
  }
  return {
    calendar_month: calMonth,
    calendar_year: calYear,
    year_out_of_range: yrInvalid,
  };
}

function parseHeadingPrefixBeforeParen(prefixFolded) {
  if (prefixFolded === '') {
    return {
      ok: true,
      ordinal_month: null,
      calendar_month: null,
      calendar_year: null,
      year_out_of_range: false,
      has_plan_prefix: false,
    };
  }

  if (/^план(?:\s+(?:seo|сео))?[- ]?работ$/.test(prefixFolded)) {
    return {
      ok: true,
      ordinal_month: null,
      calendar_month: null,
      calendar_year: null,
      year_out_of_range: false,
      has_plan_prefix: true,
    };
  }

  var ordPlanMatch =
    /^(?:план(?:\s+(?:seo|сео))?[- ]?работ\s+на\s+)?(\d+)\s*[-–—\u2212]?\s*(?:й|ый|ой)?\s+месяц$/.exec(
      prefixFolded
    );
  if (ordPlanMatch) {
    var ord = parsePositiveOrdinalInt(ordPlanMatch[1]);
    if (ord === null) {
      return { ok: false };
    }
    return {
      ok: true,
      ordinal_month: ord,
      calendar_month: null,
      calendar_year: null,
      year_out_of_range: false,
      has_plan_prefix: prefixFolded.indexOf('план') === 0,
    };
  }

  var monthPrefixMatch =
    /^(?:(?:план(?:\s+(?:seo|сео))?[- ]?работ\s+(?:на|за)|(?:seo\s+)?work\s+plan\s+for|plan\s+for)\s+)?([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?$/.exec(
      prefixFolded
    );
  if (monthPrefixMatch && RUSSIAN_MONTH_MAP.has(monthPrefixMatch[1])) {
    var calMonth = RUSSIAN_MONTH_MAP.get(monthPrefixMatch[1]);
    var calYear = null;
    var yrInvalid = false;
    if (monthPrefixMatch[2] !== undefined) {
      if (/^\d{4}$/.test(monthPrefixMatch[2])) {
        var yrNum = Number(monthPrefixMatch[2]);
        if (yrNum >= 1000 && yrNum <= 9999) {
          calYear = yrNum;
        } else {
          yrInvalid = true;
        }
      } else {
        yrInvalid = true;
      }
    }
    return {
      ok: true,
      ordinal_month: null,
      calendar_month: calMonth,
      calendar_year: calYear,
      year_out_of_range: yrInvalid,
      has_plan_prefix: prefixFolded.indexOf('план') === 0,
    };
  }

  // Optional parenthesized (месяц [ГГГГ]) before a trailing explicit date-range clause
  var trailingMonthParen = /^(.*?)\s*\(([^()]+)\)$/.exec(prefixFolded);
  if (trailingMonthParen) {
    var basePart = trailingMonthParen[1].trim();
    var innerMonthPart = trailingMonthParen[2].trim();
    var parsedMonth = parseMonthYearClause(innerMonthPart);
    if (
      parsedMonth !== null &&
      basePart.indexOf('(') === -1 &&
      basePart.indexOf(')') === -1
    ) {
      var baseInfo = parseHeadingPrefixBeforeParen(basePart);
      if (baseInfo.ok && baseInfo.calendar_month === null) {
        return {
          ok: true,
          ordinal_month: baseInfo.ordinal_month,
          calendar_month: parsedMonth.calendar_month,
          calendar_year: parsedMonth.calendar_year,
          year_out_of_range: parsedMonth.year_out_of_range,
          has_plan_prefix: baseInfo.has_plan_prefix,
        };
      }
    }
  }

  return { ok: false };
}

function extractSyntacticYearMonthHint(rawDateToken) {
  var dot = DOT_DATE_LOOSE_RE.exec(rawDateToken);
  if (dot) {
    var mDot = Number(dot[2]);
    var yDot = Number(dot[3]);
    if (
      dot[3].length === 4 &&
      yDot >= 1000 &&
      yDot <= 9999 &&
      mDot >= 1 &&
      mDot <= 12
    ) {
      return pad4(yDot) + '-' + pad2(mDot);
    }
    return null;
  }
  var iso = ISO_DATE_LOOSE_RE.exec(rawDateToken);
  if (iso) {
    var yIso = Number(iso[1]);
    var mIso = Number(iso[2]);
    if (
      iso[1].length === 4 &&
      yIso >= 1000 &&
      yIso <= 9999 &&
      mIso >= 1 &&
      mIso <= 12
    ) {
      return pad4(yIso) + '-' + pad2(mIso);
    }
  }
  return null;
}

function splitExplicitDateRangePair(rangeContent) {
  var trimmed = rangeContent.trim();
  var dotRange =
    /^(\d{1,6}\.\d{1,4}\.\d{1,6})\s*[-–—\u2212]\s*(\d{1,6}\.\d{1,4}\.\d{1,6})$/.exec(
      trimmed
    );
  if (dotRange) {
    return { left: dotRange[1], right: dotRange[2] };
  }
  var isoRange =
    /^(\d{1,6}-\d{1,4}-\d{1,6})\s*[-–—\u2212]\s*(\d{1,6}-\d{1,4}-\d{1,6})$/.exec(
      trimmed
    );
  if (isoRange) {
    return { left: isoRange[1], right: isoRange[2] };
  }
  return null;
}

function parsePairedMonthClause(clauseFolded) {
  var match =
    /^([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?\s*[-–—\u2212/]\s*([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?$/.exec(
      clauseFolded
    );
  if (
    !match ||
    !RUSSIAN_MONTH_MAP.has(match[1]) ||
    !RUSSIAN_MONTH_MAP.has(match[3])
  ) {
    return null;
  }
  var m1 = RUSSIAN_MONTH_MAP.get(match[1]);
  var m2 = RUSSIAN_MONTH_MAP.get(match[3]);
  if (m1 === m2) {
    return null;
  }

  var y1Raw = match[2];
  var y2Raw = match[4];
  if (y1Raw === undefined && y2Raw === undefined) {
    return {
      m1: m1,
      m2: m2,
      calendar_year: null,
      has_valid_year: false,
      year_out_of_range: false,
      inverted_years: false,
      syntactic_year_month_hints: [],
    };
  }

  var y1Valid = null;
  var y2Valid = null;
  var yrInvalid = false;

  if (y1Raw !== undefined) {
    if (/^\d{4}$/.test(y1Raw)) {
      var n1 = Number(y1Raw);
      if (n1 >= 1000 && n1 <= 9999) {
        y1Valid = n1;
      } else {
        yrInvalid = true;
      }
    } else {
      yrInvalid = true;
    }
  }
  if (y2Raw !== undefined) {
    if (/^\d{4}$/.test(y2Raw)) {
      var n2 = Number(y2Raw);
      if (n2 >= 1000 && n2 <= 9999) {
        y2Valid = n2;
      } else {
        yrInvalid = true;
      }
    } else {
      yrInvalid = true;
    }
  }

  if (yrInvalid) {
    var partialHints = [];
    if (y1Valid !== null) {
      partialHints.push(pad4(y1Valid) + '-' + pad2(m1));
    }
    if (y2Valid !== null) {
      partialHints.push(pad4(y2Valid) + '-' + pad2(m2));
    }
    return {
      m1: m1,
      m2: m2,
      calendar_year: null,
      has_valid_year: false,
      year_out_of_range: true,
      inverted_years: false,
      syntactic_year_month_hints: uniqueStrings(partialHints),
    };
  }

  if (y1Valid !== null && y2Valid !== null) {
    var ym1 = pad4(y1Valid) + '-' + pad2(m1);
    var ym2 = pad4(y2Valid) + '-' + pad2(m2);
    if (ym1 > ym2) {
      return {
        m1: m1,
        m2: m2,
        calendar_year: null,
        has_valid_year: false,
        year_out_of_range: false,
        inverted_years: true,
        syntactic_year_month_hints: uniqueStrings([ym1, ym2]),
      };
    }
    return {
      m1: m1,
      m2: m2,
      calendar_year: y1Valid === y2Valid ? y1Valid : null,
      has_valid_year: true,
      year_out_of_range: false,
      inverted_years: false,
      syntactic_year_month_hints: uniqueStrings([ym1, ym2]),
    };
  }

  if (m1 > m2) {
    var explicitRolloverHint =
      y2Valid !== null
        ? pad4(y2Valid) + '-' + pad2(m2)
        : pad4(y1Valid) + '-' + pad2(m1);
    return {
      m1: m1,
      m2: m2,
      calendar_year: null,
      has_valid_year: false,
      year_out_of_range: false,
      inverted_years: false,
      syntactic_year_month_hints: [explicitRolloverHint],
    };
  }

  var singleYr = y2Valid !== null ? y2Valid : y1Valid;
  return {
    m1: m1,
    m2: m2,
    calendar_year: singleYr,
    has_valid_year: true,
    year_out_of_range: false,
    inverted_years: false,
    syntactic_year_month_hints: uniqueStrings([
      pad4(singleYr) + '-' + pad2(m1),
      pad4(singleYr) + '-' + pad2(m2),
    ]),
  };
}

function buildPairedMonthHeading(
  parsedPair,
  ordinalMonth,
  hasPlanLead,
  isSupplemental,
  matchesOct9
) {
  if (parsedPair.year_out_of_range) {
    return {
      recognized: true,
      heading_kind: 'paired_named_months_without_year',
      confidence: 'low',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: ordinalMonth,
      calendar_year: null,
      calendar_month: null,
      paired_calendar_months: [parsedPair.m1, parsedPair.m2],
      named_year_month: null,
      date_range_valid: null,
      explicit_period_from: null,
      explicit_period_to: null,
      period_start_year_month: null,
      period_end_year_month: null,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: parsedPair.syntactic_year_month_hints.slice(),
      ambiguity_codes: [
        'YEAR_OUT_OF_RANGE',
        'MISSING_YEAR',
        'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
      ],
      unresolved_fields: [
        'calendar_year',
        'calendar_month',
        'explicit_period_from',
        'explicit_period_to',
        'implementation_month',
      ],
    };
  }

  if (parsedPair.inverted_years) {
    return {
      recognized: true,
      heading_kind: 'paired_named_months_without_year',
      confidence: 'low',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: ordinalMonth,
      calendar_year: null,
      calendar_month: null,
      paired_calendar_months: [parsedPair.m1, parsedPair.m2],
      named_year_month: null,
      date_range_valid: null,
      explicit_period_from: null,
      explicit_period_to: null,
      period_start_year_month: null,
      period_end_year_month: null,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: parsedPair.syntactic_year_month_hints.slice(),
      ambiguity_codes: [
        'INVERTED_EXPLICIT_DATE_RANGE',
        'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
      ],
      unresolved_fields: [
        'calendar_year',
        'calendar_month',
        'explicit_period_from',
        'explicit_period_to',
        'implementation_month',
      ],
    };
  }

  if (parsedPair.has_valid_year) {
    var validYrUnresolved = [
      'calendar_month',
      'explicit_period_from',
      'explicit_period_to',
      'implementation_month',
    ];
    if (parsedPair.calendar_year === null) {
      validYrUnresolved = ['calendar_year'].concat(validYrUnresolved);
    }
    return {
      recognized: true,
      heading_kind: 'paired_named_months_with_year',
      confidence: hasPlanLead ? 'high' : 'medium',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: ordinalMonth,
      calendar_year: parsedPair.calendar_year,
      calendar_month: null,
      paired_calendar_months: [parsedPair.m1, parsedPair.m2],
      named_year_month: null,
      date_range_valid: null,
      explicit_period_from: null,
      explicit_period_to: null,
      period_start_year_month: null,
      period_end_year_month: null,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: parsedPair.syntactic_year_month_hints.slice(),
      ambiguity_codes: ['PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES'],
      unresolved_fields: validYrUnresolved,
    };
  }

  return {
    recognized: true,
    heading_kind: 'paired_named_months_without_year',
    confidence: hasPlanLead ? 'high' : 'medium',
    matches_oct9_diagnostic_regex: matchesOct9,
    ordinal_month: ordinalMonth,
    calendar_year: null,
    calendar_month: null,
    paired_calendar_months: [parsedPair.m1, parsedPair.m2],
    named_year_month: null,
    date_range_valid: null,
    explicit_period_from: null,
    explicit_period_to: null,
    period_start_year_month: null,
    period_end_year_month: null,
    implementation_month: null,
    is_supplemental: isSupplemental,
    is_substream: false,
    substream_kind: null,
    syntactic_year_month_hints: parsedPair.syntactic_year_month_hints.slice(),
    ambiguity_codes: [
      'MISSING_YEAR',
      'PAIRED_MONTH_HEADING_AMBIGUOUS_BOUNDARIES',
    ],
    unresolved_fields: [
      'calendar_year',
      'calendar_month',
      'explicit_period_from',
      'explicit_period_to',
      'implementation_month',
    ],
  };
}

/**
 * Recognizes tracker section headings across explicit date ranges, named
 * months (single or paired, with or without year), ordinal working months,
 * and substreams. Never infers missing years or implementation_month labels.
 */
function recognizeTrackerHeading(rawText, context) {
  var _ctx = context && typeof context === 'object' ? context : null;
  void _ctx;

  if (typeof rawText !== 'string') {
    return makeUnrecognizedHeading(false);
  }

  var matchesOct9 = OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX.test(rawText);
  if (rawText.length > 600) {
    return makeUnrecognizedHeading(matchesOct9);
  }

  var foldedFull = normalizeFold(rawText);
  if (foldedFull === '') {
    return makeUnrecognizedHeading(matchesOct9);
  }

  var supp = stripSupplementalMarkers(foldedFull);
  var core = supp.text;
  var isSupplemental = supp.is_supplemental;

  if (core === '') {
    return makeUnrecognizedHeading(matchesOct9);
  }

  // 1. Substream headings: "План [SEO] работ по <Target>: [N месяц]"
  var substreamMatch =
    /^план(?:\s+(?:seo|сео))?[- ]?работ\s+по\s+([^:()]+?)\s*:\s*(.*)$/.exec(core);
  if (substreamMatch) {
    var subKind = classifySubstreamKind(substreamMatch[1]);
    var afterColon = substreamMatch[2].trim();

    if (afterColon === '') {
      return {
        recognized: true,
        heading_kind: 'substream_unnumbered',
        confidence: 'high',
        matches_oct9_diagnostic_regex: matchesOct9,
        ordinal_month: null,
        calendar_year: null,
        calendar_month: null,
        paired_calendar_months: null,
        named_year_month: null,
        date_range_valid: null,
        explicit_period_from: null,
        explicit_period_to: null,
        period_start_year_month: null,
        period_end_year_month: null,
        implementation_month: null,
        is_supplemental: isSupplemental,
        is_substream: true,
        substream_kind: subKind,
        syntactic_year_month_hints: [],
        ambiguity_codes: [
          'UNNUMBERED_SUBSTREAM_BLOCK',
          'SUBSTREAM_BLOCK_REQUIRES_AGGREGATION_RULE',
        ],
        unresolved_fields: [
          'parent_month_attachment',
          'substream_aggregation_rule',
        ],
      };
    }

    var subOrdMatch = /^(\d+)\s*[-–—\u2212]?\s*(?:й|ый|ой)?\s+месяц$/.exec(afterColon);
    if (subOrdMatch) {
      var subOrd = parsePositiveOrdinalInt(subOrdMatch[1]);
      if (subOrd === null) {
        return makeUnrecognizedHeading(matchesOct9);
      }
      return {
        recognized: true,
        heading_kind: 'substream_numbered',
        confidence: 'high',
        matches_oct9_diagnostic_regex: matchesOct9,
        ordinal_month: subOrd,
        calendar_year: null,
        calendar_month: null,
        paired_calendar_months: null,
        named_year_month: null,
        date_range_valid: null,
        explicit_period_from: null,
        explicit_period_to: null,
        period_start_year_month: null,
        period_end_year_month: null,
        implementation_month: null,
        is_supplemental: isSupplemental,
        is_substream: true,
        substream_kind: subKind,
        syntactic_year_month_hints: [],
        ambiguity_codes: [
          'SUBSTREAM_BLOCK_REQUIRES_AGGREGATION_RULE',
          'UNANCHORED_ORDINAL_MONTH',
        ],
        unresolved_fields: [
          'cooperation_start_anchor',
          'calendar_year',
          'calendar_month',
          'substream_aggregation_rule',
        ],
      };
    }

    return makeUnrecognizedHeading(matchesOct9);
  }

  // 2. Headings with a trailing parenthesized clause: "<Prefix> (<Inner>)"
  var parenMatch = /^(.*?)\s*\(([^()]+)\)$/.exec(core);
  if (parenMatch) {
    var prefixStr = parenMatch[1].trim();
    var innerStr = parenMatch[2].trim();
    var prefixInfo = parseHeadingPrefixBeforeParen(prefixStr);

    if (prefixInfo.ok) {
      // 2a. Explicit date range inside parentheses
      var rangePair = splitExplicitDateRangePair(innerStr);
      if (rangePair) {
        var leftVal = validateExplicitCalendarDate(rangePair.left);
        var rightVal = validateExplicitCalendarDate(rangePair.right);

        var namedYm =
          prefixInfo.calendar_year !== null && prefixInfo.calendar_month !== null
            ? pad4(prefixInfo.calendar_year) + '-' + pad2(prefixInfo.calendar_month)
            : null;

        if (!leftVal.valid || !rightVal.valid) {
          var errCodes = ['INVALID_EXPLICIT_DATE_RANGE'];
          if (!leftVal.valid && leftVal.error_code) {
            errCodes.push(leftVal.error_code);
          }
          if (!rightVal.valid && rightVal.error_code) {
            errCodes.push(rightVal.error_code);
          }
          if (prefixInfo.year_out_of_range) {
            errCodes.push('YEAR_OUT_OF_RANGE');
          }
          return {
            recognized: true,
            heading_kind: 'invalid_explicit_date_range',
            confidence: 'low',
            matches_oct9_diagnostic_regex: matchesOct9,
            ordinal_month: prefixInfo.ordinal_month,
            calendar_year: prefixInfo.calendar_year,
            calendar_month: prefixInfo.calendar_month,
            paired_calendar_months: null,
            named_year_month: namedYm,
            date_range_valid: false,
            explicit_period_from: null,
            explicit_period_to: null,
            period_start_year_month: null,
            period_end_year_month: null,
            implementation_month: null,
            is_supplemental: isSupplemental,
            is_substream: false,
            substream_kind: null,
            syntactic_year_month_hints: uniqueStrings(
              [
                extractSyntacticYearMonthHint(rangePair.left),
                extractSyntacticYearMonthHint(rangePair.right),
                namedYm,
              ].filter(Boolean)
            ),
            ambiguity_codes: uniqueStrings(errCodes),
            unresolved_fields: ['explicit_period_from', 'explicit_period_to'],
          };
        }

        if (leftVal.iso_date > rightVal.iso_date) {
          var invErrCodes = [
            'INVALID_EXPLICIT_DATE_RANGE',
            'INVERTED_EXPLICIT_DATE_RANGE',
          ];
          if (prefixInfo.year_out_of_range) {
            invErrCodes.push('YEAR_OUT_OF_RANGE');
          }
          return {
            recognized: true,
            heading_kind: 'invalid_explicit_date_range',
            confidence: 'low',
            matches_oct9_diagnostic_regex: matchesOct9,
            ordinal_month: prefixInfo.ordinal_month,
            calendar_year: prefixInfo.calendar_year,
            calendar_month: prefixInfo.calendar_month,
            paired_calendar_months: null,
            named_year_month: namedYm,
            date_range_valid: false,
            explicit_period_from: null,
            explicit_period_to: null,
            period_start_year_month: null,
            period_end_year_month: null,
            implementation_month: null,
            is_supplemental: isSupplemental,
            is_substream: false,
            substream_kind: null,
            syntactic_year_month_hints: uniqueStrings(
              [
                leftVal.iso_date.slice(0, 7),
                rightVal.iso_date.slice(0, 7),
                namedYm,
              ].filter(Boolean)
            ),
            ambiguity_codes: uniqueStrings(invErrCodes),
            unresolved_fields: ['explicit_period_from', 'explicit_period_to'],
          };
        }

        var startYm = leftVal.iso_date.slice(0, 7);
        var endYm = rightVal.iso_date.slice(0, 7);
        var isFullMonth = isFullCalendarMonthRange(
          leftVal.iso_date,
          rightVal.iso_date
        );
        var rangeAmbiguities = [];
        var rangeUnresolved = [];
        if (startYm !== endYm) {
          rangeAmbiguities.push('CROSS_MONTH_EXPLICIT_RANGE');
          rangeUnresolved.push('implementation_month');
        } else if (!isFullMonth) {
          rangeAmbiguities.push('PARTIAL_MONTH_EXPLICIT_RANGE');
          rangeUnresolved.push('implementation_month');
        }
        if (prefixInfo.year_out_of_range) {
          rangeAmbiguities.push('YEAR_OUT_OF_RANGE');
        }
        var hasLabelRangeMismatch =
          (namedYm !== null && namedYm !== startYm && namedYm !== endYm) ||
          (namedYm === null &&
            prefixInfo.calendar_month !== null &&
            prefixInfo.calendar_month !== leftVal.month &&
            prefixInfo.calendar_month !== rightVal.month);
        if (hasLabelRangeMismatch) {
          rangeAmbiguities.push('HEADING_LABEL_DATE_RANGE_MISMATCH');
          rangeUnresolved.push('implementation_month');
        }

        return {
          recognized: true,
          heading_kind: 'explicit_date_range',
          confidence: 'high',
          matches_oct9_diagnostic_regex: matchesOct9,
          ordinal_month: prefixInfo.ordinal_month,
          calendar_year: prefixInfo.calendar_year,
          calendar_month: prefixInfo.calendar_month,
          paired_calendar_months: null,
          named_year_month: namedYm,
          date_range_valid: true,
          explicit_period_from: leftVal.iso_date,
          explicit_period_to: rightVal.iso_date,
          period_start_year_month: startYm,
          period_end_year_month: endYm,
          implementation_month: null,
          is_supplemental: isSupplemental,
          is_substream: false,
          substream_kind: null,
          syntactic_year_month_hints: prefixInfo.year_out_of_range
            ? uniqueStrings([startYm, endYm, namedYm].filter(Boolean))
            : [],
          ambiguity_codes: uniqueStrings(rangeAmbiguities),
          unresolved_fields: uniqueStrings(rangeUnresolved),
        };
      }

      // 2b. Named month (single or paired) inside parentheses:
      //     "(сентябрь 2026)", "(февраль)", "(сентябрь - октябрь)"
      if (prefixInfo.calendar_month === null && prefixStr !== '') {
        var innerPaired = parsePairedMonthClause(innerStr);
        if (innerPaired !== null) {
          return buildPairedMonthHeading(
            innerPaired,
            prefixInfo.ordinal_month,
            prefixInfo.has_plan_prefix,
            isSupplemental,
            matchesOct9
          );
        }

        var innerMonthMatch =
          /^([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?$/.exec(innerStr);
        if (innerMonthMatch && RUSSIAN_MONTH_MAP.has(innerMonthMatch[1])) {
          var pMonth = RUSSIAN_MONTH_MAP.get(innerMonthMatch[1]);
          if (innerMonthMatch[2] !== undefined) {
            if (/^\d{4}$/.test(innerMonthMatch[2])) {
              var pYear = Number(innerMonthMatch[2]);
              if (pYear >= 1000 && pYear <= 9999) {
                return {
                  recognized: true,
                  heading_kind: 'named_month_with_year',
                  confidence: 'high',
                  matches_oct9_diagnostic_regex: matchesOct9,
                  ordinal_month: prefixInfo.ordinal_month,
                  calendar_year: pYear,
                  calendar_month: pMonth,
                  paired_calendar_months: null,
                  named_year_month: pad4(pYear) + '-' + pad2(pMonth),
                  date_range_valid: null,
                  explicit_period_from: null,
                  explicit_period_to: null,
                  period_start_year_month: null,
                  period_end_year_month: null,
                  implementation_month: null,
                  is_supplemental: isSupplemental,
                  is_substream: false,
                  substream_kind: null,
                  syntactic_year_month_hints: [],
                  ambiguity_codes: [],
                  unresolved_fields: [],
                };
              }
            }
            return {
              recognized: true,
              heading_kind: 'named_month_without_year',
              confidence: 'low',
              matches_oct9_diagnostic_regex: matchesOct9,
              ordinal_month: prefixInfo.ordinal_month,
              calendar_year: null,
              calendar_month: pMonth,
              paired_calendar_months: null,
              named_year_month: null,
              date_range_valid: null,
              explicit_period_from: null,
              explicit_period_to: null,
              period_start_year_month: null,
              period_end_year_month: null,
              implementation_month: null,
              is_supplemental: isSupplemental,
              is_substream: false,
              substream_kind: null,
              syntactic_year_month_hints: [],
              ambiguity_codes: ['YEAR_OUT_OF_RANGE', 'MISSING_YEAR'],
              unresolved_fields: ['calendar_year'],
            };
          }

          return {
            recognized: true,
            heading_kind: 'named_month_without_year',
            confidence: 'high',
            matches_oct9_diagnostic_regex: matchesOct9,
            ordinal_month: prefixInfo.ordinal_month,
            calendar_year: null,
            calendar_month: pMonth,
            paired_calendar_months: null,
            named_year_month: null,
            date_range_valid: null,
            explicit_period_from: null,
            explicit_period_to: null,
            period_start_year_month: null,
            period_end_year_month: null,
            implementation_month: null,
            is_supplemental: isSupplemental,
            is_substream: false,
            substream_kind: null,
            syntactic_year_month_hints: [],
            ambiguity_codes: ['MISSING_YEAR'],
            unresolved_fields: ['calendar_year'],
          };
        }
      }
    }
  }

  // 3. Standalone unparenthesized explicit date range: "01.09.2026 - 30.09.2026"
  var standaloneRange = splitExplicitDateRangePair(core);
  if (standaloneRange) {
    var sLeft = validateExplicitCalendarDate(standaloneRange.left);
    var sRight = validateExplicitCalendarDate(standaloneRange.right);
    if (!sLeft.valid || !sRight.valid) {
      var sErrs = ['INVALID_EXPLICIT_DATE_RANGE'];
      if (!sLeft.valid && sLeft.error_code) {
        sErrs.push(sLeft.error_code);
      }
      if (!sRight.valid && sRight.error_code) {
        sErrs.push(sRight.error_code);
      }
      return {
        recognized: true,
        heading_kind: 'invalid_explicit_date_range',
        confidence: 'low',
        matches_oct9_diagnostic_regex: matchesOct9,
        ordinal_month: null,
        calendar_year: null,
        calendar_month: null,
        paired_calendar_months: null,
        named_year_month: null,
        date_range_valid: false,
        explicit_period_from: null,
        explicit_period_to: null,
        period_start_year_month: null,
        period_end_year_month: null,
        implementation_month: null,
        is_supplemental: isSupplemental,
        is_substream: false,
        substream_kind: null,
        syntactic_year_month_hints: uniqueStrings(
          [
            extractSyntacticYearMonthHint(standaloneRange.left),
            extractSyntacticYearMonthHint(standaloneRange.right),
          ].filter(Boolean)
        ),
        ambiguity_codes: uniqueStrings(sErrs),
        unresolved_fields: ['explicit_period_from', 'explicit_period_to'],
      };
    }
    if (sLeft.iso_date > sRight.iso_date) {
      return {
        recognized: true,
        heading_kind: 'invalid_explicit_date_range',
        confidence: 'low',
        matches_oct9_diagnostic_regex: matchesOct9,
        ordinal_month: null,
        calendar_year: null,
        calendar_month: null,
        paired_calendar_months: null,
        named_year_month: null,
        date_range_valid: false,
        explicit_period_from: null,
        explicit_period_to: null,
        period_start_year_month: null,
        period_end_year_month: null,
        implementation_month: null,
        is_supplemental: isSupplemental,
        is_substream: false,
        substream_kind: null,
        syntactic_year_month_hints: uniqueStrings([
          sLeft.iso_date.slice(0, 7),
          sRight.iso_date.slice(0, 7),
        ]),
        ambiguity_codes: [
          'INVALID_EXPLICIT_DATE_RANGE',
          'INVERTED_EXPLICIT_DATE_RANGE',
        ],
        unresolved_fields: ['explicit_period_from', 'explicit_period_to'],
      };
    }
    var sStartYm = sLeft.iso_date.slice(0, 7);
    var sEndYm = sRight.iso_date.slice(0, 7);
    var sFullMonth = isFullCalendarMonthRange(sLeft.iso_date, sRight.iso_date);
    var sAmbiguities = [];
    var sUnresolved = [];
    if (sStartYm !== sEndYm) {
      sAmbiguities.push('CROSS_MONTH_EXPLICIT_RANGE');
      sUnresolved.push('implementation_month');
    } else if (!sFullMonth) {
      sAmbiguities.push('PARTIAL_MONTH_EXPLICIT_RANGE');
      sUnresolved.push('implementation_month');
    }
    return {
      recognized: true,
      heading_kind: 'explicit_date_range',
      confidence: 'high',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: null,
      calendar_year: null,
      calendar_month: null,
      paired_calendar_months: null,
      named_year_month: null,
      date_range_valid: true,
      explicit_period_from: sLeft.iso_date,
      explicit_period_to: sRight.iso_date,
      period_start_year_month: sStartYm,
      period_end_year_month: sEndYm,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: [],
      ambiguity_codes: sAmbiguities,
      unresolved_fields: sUnresolved,
    };
  }

  // 3b. Unparenthesized paired named months (with or without year):
  //     "Сентябрь - Октябрь", "Декабрь - Январь", "План работ на май / июнь"
  var directPairedLeadMatch =
    /^(план(?:\s+(?:seo|сео))?[- ]?работ\s+(?:на|за)\s+)?(.+)$/.exec(core);
  if (directPairedLeadMatch) {
    var pairedPlanLead = Boolean(directPairedLeadMatch[1]);
    var parsedDirectPair = parsePairedMonthClause(
      directPairedLeadMatch[2].trim()
    );
    if (parsedDirectPair !== null) {
      return buildPairedMonthHeading(
        parsedDirectPair,
        null,
        pairedPlanLead,
        isSupplemental,
        matchesOct9
      );
    }
  }

  // 4. Unparenthesized named month (with or without year):
  //    "Сентябрь 2026", "План работ на сентябрь 2026", "План работ на февраль", "Февраль"
  var directMonthMatch =
    /^((?:план(?:\s+(?:seo|сео))?[- ]?работ\s+(?:на|за)|(?:seo\s+)?work\s+plan\s+for|plan\s+for)\s+)?([a-zа-я]+)(?:\s+(\d+)(?:\s*(?:г\.?|года))?)?$/.exec(
      core
    );
  if (directMonthMatch && RUSSIAN_MONTH_MAP.has(directMonthMatch[2])) {
    var hasPlanLead = Boolean(directMonthMatch[1]);
    var dMonth = RUSSIAN_MONTH_MAP.get(directMonthMatch[2]);
    var dYearToken = directMonthMatch[3];

    if (dYearToken !== undefined) {
      if (/^\d{4}$/.test(dYearToken)) {
        var dYear = Number(dYearToken);
        if (dYear >= 1000 && dYear <= 9999) {
          return {
            recognized: true,
            heading_kind: 'named_month_with_year',
            confidence: 'high',
            matches_oct9_diagnostic_regex: matchesOct9,
            ordinal_month: null,
            calendar_year: dYear,
            calendar_month: dMonth,
            paired_calendar_months: null,
            named_year_month: pad4(dYear) + '-' + pad2(dMonth),
            date_range_valid: null,
            explicit_period_from: null,
            explicit_period_to: null,
            period_start_year_month: null,
            period_end_year_month: null,
            implementation_month: null,
            is_supplemental: isSupplemental,
            is_substream: false,
            substream_kind: null,
            syntactic_year_month_hints: [],
            ambiguity_codes: [],
            unresolved_fields: [],
          };
        }
      }
      return {
        recognized: true,
        heading_kind: 'named_month_without_year',
        confidence: 'low',
        matches_oct9_diagnostic_regex: matchesOct9,
        ordinal_month: null,
        calendar_year: null,
        calendar_month: dMonth,
        paired_calendar_months: null,
        named_year_month: null,
        date_range_valid: null,
        explicit_period_from: null,
        explicit_period_to: null,
        period_start_year_month: null,
        period_end_year_month: null,
        implementation_month: null,
        is_supplemental: isSupplemental,
        is_substream: false,
        substream_kind: null,
        syntactic_year_month_hints: [],
        ambiguity_codes: ['YEAR_OUT_OF_RANGE', 'MISSING_YEAR'],
        unresolved_fields: ['calendar_year'],
      };
    }

    var bareAmbiguities = ['MISSING_YEAR'];
    if (!hasPlanLead) {
      bareAmbiguities.push('BARE_MONTH_HEADING');
    }

    return {
      recognized: true,
      heading_kind: 'named_month_without_year',
      confidence: hasPlanLead ? 'high' : 'medium',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: null,
      calendar_year: null,
      calendar_month: dMonth,
      paired_calendar_months: null,
      named_year_month: null,
      date_range_valid: null,
      explicit_period_from: null,
      explicit_period_to: null,
      period_start_year_month: null,
      period_end_year_month: null,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: [],
      ambiguity_codes: bareAmbiguities,
      unresolved_fields: ['calendar_year'],
    };
  }

  // 5. Ordinal month only: "1 месяц", "2-й месяц", "План работ на 1 месяц"
  var ordOnlyMatch =
    /^(?:план(?:\s+(?:seo|сео))?[- ]?работ\s+на\s+)?(\d+)\s*[-–—\u2212]?\s*(?:й|ый|ой)?\s+месяц$/.exec(
      core
    );
  if (ordOnlyMatch) {
    var onlyOrd = parsePositiveOrdinalInt(ordOnlyMatch[1]);
    if (onlyOrd === null) {
      return makeUnrecognizedHeading(matchesOct9);
    }
    return {
      recognized: true,
      heading_kind: 'ordinal_month_only',
      confidence: 'high',
      matches_oct9_diagnostic_regex: matchesOct9,
      ordinal_month: onlyOrd,
      calendar_year: null,
      calendar_month: null,
      paired_calendar_months: null,
      named_year_month: null,
      date_range_valid: null,
      explicit_period_from: null,
      explicit_period_to: null,
      period_start_year_month: null,
      period_end_year_month: null,
      implementation_month: null,
      is_supplemental: isSupplemental,
      is_substream: false,
      substream_kind: null,
      syntactic_year_month_hints: [],
      ambiguity_codes: ['UNANCHORED_ORDINAL_MONTH'],
      unresolved_fields: [
        'cooperation_start_anchor',
        'calendar_year',
        'calendar_month',
      ],
    };
  }

  return makeUnrecognizedHeading(matchesOct9);
}

function isCellEmpty(val) {
  if (val === null || val === undefined) {
    return true;
  }
  if (typeof val === 'string') {
    return val.trim() === '';
  }
  return false;
}

function hasColoredFillRgb(fillRgb) {
  if (typeof fillRgb !== 'string') {
    return false;
  }
  var cleaned = fillRgb.trim();
  if (cleaned === '') {
    return false;
  }
  if (cleaned.charAt(0) === '#') {
    cleaned = cleaned.slice(1);
  }
  var upper = cleaned.toUpperCase();
  if (/^[0-9A-F]{6}$/.test(upper)) {
    return upper !== 'FFFFFF';
  }
  if (/^[0-9A-F]{8}$/.test(upper)) {
    if (upper.slice(0, 2) === '00') {
      return false;
    }
    if (upper.slice(2) === 'FFFFFF') {
      return false;
    }
    return true;
  }
  return false;
}

function normalizeInputRow(rawRow, arrayIdx, defaultMaxCols) {
  var rowNumber = arrayIdx + 1;
  var cellMap = new Map();
  var maxColIdx = defaultMaxCols - 1;
  var bold = false;
  var fillRgb = null;
  var isArrayRow = Array.isArray(rawRow);
  var hasBoldProp = false;
  var hasFillProp = false;
  var hasStyleProps = false;

  if (isArrayRow) {
    for (var i = 0; i < rawRow.length; i += 1) {
      if (i > maxColIdx) {
        maxColIdx = i;
      }
      cellMap.set(colIndexToLetter(i), rawRow[i]);
    }
  } else if (rawRow && typeof rawRow === 'object') {
    if (
      hasOwn(rawRow, 'row_number') &&
      Number.isInteger(rawRow.row_number) &&
      rawRow.row_number >= 1
    ) {
      rowNumber = rawRow.row_number;
    }
    if (hasOwn(rawRow, 'bold') && rawRow.bold !== undefined) {
      bold = Boolean(rawRow.bold);
      hasBoldProp = true;
      hasStyleProps = true;
    }
    if (hasOwn(rawRow, 'fill_rgb') && rawRow.fill_rgb !== undefined) {
      fillRgb = typeof rawRow.fill_rgb === 'string' ? rawRow.fill_rgb : null;
      hasFillProp = true;
      hasStyleProps = true;
    }
    if (hasOwn(rawRow, 'style') && rawRow.style && typeof rawRow.style === 'object') {
      if (hasOwn(rawRow.style, 'bold') && rawRow.style.bold !== undefined) {
        bold = Boolean(rawRow.style.bold);
        hasBoldProp = true;
        hasStyleProps = true;
      }
      if (hasOwn(rawRow.style, 'fill_rgb') && rawRow.style.fill_rgb !== undefined) {
        fillRgb =
          typeof rawRow.style.fill_rgb === 'string' ? rawRow.style.fill_rgb : null;
        hasFillProp = true;
        hasStyleProps = true;
      }
    }

    var rawCells = hasOwn(rawRow, 'cells') ? rawRow.cells : null;
    if (Array.isArray(rawCells)) {
      for (var cIdx = 0; cIdx < rawCells.length; cIdx += 1) {
        if (cIdx > maxColIdx) {
          maxColIdx = cIdx;
        }
        cellMap.set(colIndexToLetter(cIdx), rawCells[cIdx]);
      }
    } else if (rawCells && typeof rawCells === 'object') {
      var keys = Object.keys(rawCells);
      for (var kIdx = 0; kIdx < keys.length; kIdx += 1) {
        var k = keys[kIdx];
        if (hasOwn(rawCells, k) && COL_LETTERS_RE.test(k)) {
          var parsedIdx = colLetterToIndex(k);
          if (parsedIdx > maxColIdx) {
            maxColIdx = parsedIdx;
          }
          cellMap.set(k, rawCells[k]);
        }
      }
    }
  }

  var safeCells = {};
  for (var col = 0; col <= maxColIdx; col += 1) {
    var letter = colIndexToLetter(col);
    var cellVal = cellMap.has(letter) ? cellMap.get(letter) : null;
    safeCells[letter] = cellVal === undefined ? null : cellVal;
  }

  return {
    row_number: rowNumber,
    cells: safeCells,
    max_col_idx: maxColIdx,
    bold: bold,
    fill_rgb: fillRgb,
    is_array_row: isArrayRow,
    has_bold_prop: hasBoldProp,
    has_fill_prop: hasFillProp,
    has_style_props: hasStyleProps,
  };
}

function makeBuiltInSchemaBase(schemaId) {
  if (schemaId === 'working_month_leading') {
    return {
      schema_id: 'working_month_leading',
      working_month_col: 'A',
      task_col: 'B',
      start_date_col: 'C',
      end_date_col: 'D',
      task_status_col: 'E',
      deliverable_ref_col: 'F',
      file_status_col: 'G',
    };
  }
  return {
    schema_id: 'task_leading',
    working_month_col: null,
    task_col: 'A',
    start_date_col: 'B',
    end_date_col: 'C',
    task_status_col: 'D',
    deliverable_ref_col: 'E',
    file_status_col: 'G',
  };
}

function finalizeColumnSchemaObject(baseSchema, detectionMode, headerRowNumber) {
  return {
    schema_id: baseSchema.schema_id,
    detection_mode: detectionMode,
    header_row_number: headerRowNumber,
    working_month_col: baseSchema.working_month_col,
    task_col: baseSchema.task_col,
    start_date_col: baseSchema.start_date_col,
    end_date_col: baseSchema.end_date_col,
    task_status_col: baseSchema.task_status_col,
    deliverable_ref_col: baseSchema.deliverable_ref_col,
    file_status_col: baseSchema.file_status_col,
  };
}

function schemasHaveSameRoleColumns(schemaA, schemaB) {
  return (
    schemaA.working_month_col === schemaB.working_month_col &&
    schemaA.task_col === schemaB.task_col &&
    schemaA.start_date_col === schemaB.start_date_col &&
    schemaA.end_date_col === schemaB.end_date_col &&
    schemaA.task_status_col === schemaB.task_status_col &&
    schemaA.deliverable_ref_col === schemaB.deliverable_ref_col &&
    schemaA.file_status_col === schemaB.file_status_col
  );
}

function schemaMatchesBuiltIn(baseSchema, targetId) {
  return schemasHaveSameRoleColumns(baseSchema, makeBuiltInSchemaBase(targetId));
}

function parseSingleColumnSchemaOption(rawSchema) {
  if (rawSchema === undefined || rawSchema === null || rawSchema === 'auto') {
    return {
      ok: true,
      is_explicit: false,
      schema: null,
      max_col_idx: 0,
    };
  }

  if (typeof rawSchema === 'string') {
    if (rawSchema === 'task_leading' || rawSchema === 'working_month_leading') {
      return {
        ok: true,
        is_explicit: true,
        schema: makeBuiltInSchemaBase(rawSchema),
        max_col_idx: 6,
      };
    }
    return {
      ok: false,
      error_code: 'INVALID_COLUMN_SCHEMA',
      diagnostic_code: 'INVALID_COLUMN_SCHEMA',
    };
  }

  if (
    typeof rawSchema !== 'object' ||
    Array.isArray(rawSchema) ||
    isCrossRealmDateObject(rawSchema) ||
    Object.prototype.toString.call(rawSchema) === '[object RegExp]'
  ) {
    return {
      ok: false,
      error_code: 'INVALID_COLUMN_SCHEMA',
      diagnostic_code: 'INVALID_COLUMN_SCHEMA',
    };
  }

  var requiredKeys = ['task_col', 'start_date_col', 'end_date_col'];
  var optionalKeys = [
    'working_month_col',
    'task_status_col',
    'deliverable_ref_col',
    'file_status_col',
  ];

  var parsedRoles = {
    working_month_col: null,
    task_col: null,
    start_date_col: null,
    end_date_col: null,
    task_status_col: null,
    deliverable_ref_col: null,
    file_status_col: null,
  };

  for (var rIdx = 0; rIdx < requiredKeys.length; rIdx += 1) {
    var rk = requiredKeys[rIdx];
    if (
      !hasOwn(rawSchema, rk) ||
      typeof rawSchema[rk] !== 'string' ||
      !COL_LETTERS_RE.test(rawSchema[rk])
    ) {
      return {
        ok: false,
        error_code: 'INVALID_COLUMN_SCHEMA',
        diagnostic_code: 'INVALID_COLUMN_SCHEMA',
      };
    }
    parsedRoles[rk] = rawSchema[rk];
  }

  for (var oIdx = 0; oIdx < optionalKeys.length; oIdx += 1) {
    var okKey = optionalKeys[oIdx];
    if (
      hasOwn(rawSchema, okKey) &&
      rawSchema[okKey] !== undefined &&
      rawSchema[okKey] !== null
    ) {
      if (
        typeof rawSchema[okKey] !== 'string' ||
        !COL_LETTERS_RE.test(rawSchema[okKey])
      ) {
        return {
          ok: false,
          error_code: 'INVALID_COLUMN_SCHEMA',
          diagnostic_code: 'INVALID_COLUMN_SCHEMA',
        };
      }
      parsedRoles[okKey] = rawSchema[okKey];
    }
  }

  var allRoleKeys = [
    'working_month_col',
    'task_col',
    'start_date_col',
    'end_date_col',
    'task_status_col',
    'deliverable_ref_col',
    'file_status_col',
  ];
  var seenCols = new Set();
  var maxColIdx = 0;

  for (var cIdx = 0; cIdx < allRoleKeys.length; cIdx += 1) {
    var colVal = parsedRoles[allRoleKeys[cIdx]];
    if (colVal !== null) {
      if (seenCols.has(colVal)) {
        return {
          ok: false,
          error_code: 'INVALID_COLUMN_SCHEMA',
          diagnostic_code: 'DUPLICATE_SCHEMA_COLUMN_LETTERS',
        };
      }
      seenCols.add(colVal);
      var idx = colLetterToIndex(colVal);
      if (idx > maxColIdx) {
        maxColIdx = idx;
      }
    }
  }

  var resolvedSchemaId = 'custom';
  if (
    hasOwn(rawSchema, 'schema_id') &&
    rawSchema.schema_id !== undefined &&
    rawSchema.schema_id !== null
  ) {
    if (rawSchema.schema_id === 'custom') {
      resolvedSchemaId = 'custom';
    } else if (
      rawSchema.schema_id === 'task_leading' ||
      rawSchema.schema_id === 'working_month_leading'
    ) {
      if (!schemaMatchesBuiltIn(parsedRoles, rawSchema.schema_id)) {
        return {
          ok: false,
          error_code: 'INVALID_COLUMN_SCHEMA',
          diagnostic_code: 'INVALID_COLUMN_SCHEMA',
        };
      }
      resolvedSchemaId = rawSchema.schema_id;
    } else {
      return {
        ok: false,
        error_code: 'INVALID_COLUMN_SCHEMA',
        diagnostic_code: 'INVALID_COLUMN_SCHEMA',
      };
    }
  }

  return {
    ok: true,
    is_explicit: true,
    schema: {
      schema_id: resolvedSchemaId,
      working_month_col: parsedRoles.working_month_col,
      task_col: parsedRoles.task_col,
      start_date_col: parsedRoles.start_date_col,
      end_date_col: parsedRoles.end_date_col,
      task_status_col: parsedRoles.task_status_col,
      deliverable_ref_col: parsedRoles.deliverable_ref_col,
      file_status_col: parsedRoles.file_status_col,
    },
    max_col_idx: maxColIdx,
  };
}

function extractCombinedColumnSchemaOption(normalizedInput, opts) {
  var sheetParsed =
    normalizedInput && hasOwn(normalizedInput, 'column_schema')
      ? parseSingleColumnSchemaOption(normalizedInput.column_schema)
      : null;
  if (sheetParsed && !sheetParsed.ok) {
    return sheetParsed;
  }

  var optParsed =
    opts && hasOwn(opts, 'column_schema')
      ? parseSingleColumnSchemaOption(opts.column_schema)
      : null;
  if (optParsed && !optParsed.ok) {
    return optParsed;
  }

  var sheetExplicit = Boolean(sheetParsed && sheetParsed.is_explicit);
  var optExplicit = Boolean(optParsed && optParsed.is_explicit);

  if (sheetExplicit && !optExplicit) {
    return sheetParsed;
  }
  if (optExplicit && !sheetExplicit) {
    return optParsed;
  }
  if (!sheetExplicit && !optExplicit) {
    return parseSingleColumnSchemaOption('auto');
  }

  if (!schemasHaveSameRoleColumns(sheetParsed.schema, optParsed.schema)) {
    return {
      ok: false,
      error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
      diagnostic_code: 'CONFLICTING_EXPLICIT_COLUMN_SCHEMAS',
    };
  }

  return sheetParsed.schema.schema_id !== 'custom' ? sheetParsed : optParsed;
}

function classifyHeaderCellRole(rawCellVal) {
  if (typeof rawCellVal !== 'string') {
    return null;
  }
  var folded = normalizeFold(rawCellVal);
  if (folded === '') {
    return null;
  }
  if (HEADER_WORKING_MONTH_LABELS.has(folded)) {
    return { role: 'WORKING_MONTH', is_core: true };
  }
  if (HEADER_TASK_LABELS.has(folded)) {
    return { role: 'TASK', is_core: true };
  }
  if (HEADER_START_DATE_LABELS.has(folded)) {
    return { role: 'START_DATE', is_core: true };
  }
  if (HEADER_END_DATE_LABELS.has(folded)) {
    return { role: 'END_DATE', is_core: true };
  }
  if (HEADER_TASK_STATUS_LABELS.has(folded)) {
    return { role: 'TASK_STATUS', is_core: true };
  }
  if (HEADER_FILE_STATUS_LABELS.has(folded)) {
    return { role: 'FILE_STATUS', is_core: true };
  }
  if (HEADER_DELIVERABLE_REF_LABELS.has(folded)) {
    return { role: 'DELIVERABLE_REF', is_core: false };
  }
  if (HEADER_EXECUTOR_LABELS.has(folded)) {
    return { role: 'EXECUTOR', is_core: false };
  }
  if (
    HEADER_OTHER_SIBLING_LABELS.has(folded) ||
    folded.indexOf('реализация') === 0
  ) {
    return { role: 'OTHER_SIBLING', is_core: false };
  }
  return null;
}

function getHeaderCellState(cellStateByCol, colLetter) {
  return cellStateByCol.has(colLetter)
    ? cellStateByCol.get(colLetter)
    : null;
}

function doesHeaderConfirmExplicitSchema(cellStateByCol, roleCols, expSchema) {
  var schemaRoleSpecs = [
    { key: 'working_month_col', role: 'WORKING_MONTH', required: false },
    { key: 'task_col', role: 'TASK', required: true },
    { key: 'start_date_col', role: 'START_DATE', required: true },
    { key: 'end_date_col', role: 'END_DATE', required: true },
    { key: 'task_status_col', role: 'TASK_STATUS', required: false },
    { key: 'deliverable_ref_col', role: 'DELIVERABLE_REF', required: false },
    { key: 'file_status_col', role: 'FILE_STATUS', required: false },
  ];

  // 1. Reject if any mapped header role appears at a column other than its explicit schema column
  for (var sIdx = 0; sIdx < schemaRoleSpecs.length; sIdx += 1) {
    var spec = schemaRoleSpecs[sIdx];
    var mappedCol = expSchema[spec.key];
    var colsForRole = roleCols.get(spec.role) || [];
    for (var cIdx = 0; cIdx < colsForRole.length; cIdx += 1) {
      if (colsForRole[cIdx] !== mappedCol) {
        return false;
      }
    }
  }

  // 2. Require required columns (and non-null working_month_col) to be non-empty and match exact role
  if (
    getHeaderCellState(cellStateByCol, expSchema.task_col) !== 'TASK' ||
    getHeaderCellState(cellStateByCol, expSchema.start_date_col) !== 'START_DATE' ||
    getHeaderCellState(cellStateByCol, expSchema.end_date_col) !== 'END_DATE'
  ) {
    return false;
  }
  if (
    expSchema.working_month_col !== null &&
    getHeaderCellState(cellStateByCol, expSchema.working_month_col) !== 'WORKING_MONTH'
  ) {
    return false;
  }

  // 3. Require optional non-null mapped columns, when non-empty on header row, to match exact role
  if (expSchema.task_status_col !== null) {
    var tsState = getHeaderCellState(cellStateByCol, expSchema.task_status_col);
    if (tsState !== null && tsState !== 'TASK_STATUS') {
      return false;
    }
  }
  if (expSchema.deliverable_ref_col !== null) {
    var drState = getHeaderCellState(cellStateByCol, expSchema.deliverable_ref_col);
    if (drState !== null && drState !== 'DELIVERABLE_REF') {
      return false;
    }
  }
  if (expSchema.file_status_col !== null) {
    var fsState = getHeaderCellState(cellStateByCol, expSchema.file_status_col);
    if (fsState !== null && fsState !== 'FILE_STATUS') {
      return false;
    }
  }

  return true;
}

function discriminateColumnSchemaFromNormRows(
  normRows,
  sourceSheet,
  parsedSchemaOption
) {
  var firstNonEmptyRow = null;
  var firstNonEmptyIdx = -1;

  for (var i = 0; i < normRows.length; i += 1) {
    var nr = normRows[i];
    var rowAllEmpty = true;
    for (var c = 0; c <= nr.max_col_idx; c += 1) {
      if (!isCellEmpty(nr.cells[colIndexToLetter(c)])) {
        rowAllEmpty = false;
        break;
      }
    }
    if (!rowAllEmpty) {
      firstNonEmptyRow = nr;
      firstNonEmptyIdx = i;
      break;
    }
  }

  if (firstNonEmptyRow === null) {
    var fallbackNoRows = parsedSchemaOption.is_explicit
      ? parsedSchemaOption.schema
      : makeBuiltInSchemaBase('task_leading');
    var modeNoRows = parsedSchemaOption.is_explicit
      ? 'explicit_option'
      : 'default_task_leading';
    return {
      status: 'ok',
      error_code: null,
      column_schema: finalizeColumnSchemaObject(fallbackNoRows, modeNoRows, null),
      header_array_idx: -1,
      diagnostics: [],
    };
  }

  var roleByCol = new Map();
  var cellStateByCol = new Map();
  var roleCols = new Map();
  for (var krIdx = 0; krIdx < ALL_KNOWN_HEADER_ROLES.length; krIdx += 1) {
    roleCols.set(ALL_KNOWN_HEADER_ROLES[krIdx], []);
  }

  var totalUniqueRoleMatches = 0;
  var siblingKnownHeaderCount = 0;
  var nonTaskHeaderCount = 0;

  for (var col = 0; col <= firstNonEmptyRow.max_col_idx; col += 1) {
    var letter = colIndexToLetter(col);
    var cellVal = firstNonEmptyRow.cells[letter];
    if (isCellEmpty(cellVal)) {
      roleByCol.set(letter, null);
      cellStateByCol.set(letter, null);
    } else {
      var classified = classifyHeaderCellRole(cellVal);
      if (classified !== null) {
        roleByCol.set(letter, classified.role);
        cellStateByCol.set(letter, classified.role);
        roleCols.get(classified.role).push(letter);
        if (col >= 1) {
          siblingKnownHeaderCount += 1;
        }
        if (classified.role !== 'TASK') {
          nonTaskHeaderCount += 1;
        }
        if (UNIQUE_HEADER_ROLES.indexOf(classified.role) !== -1) {
          totalUniqueRoleMatches += 1;
        }
      } else {
        roleByCol.set(letter, null);
        cellStateByCol.set(letter, 'UNKNOWN_NON_EMPTY');
      }
    }
  }

  var hasValidDateInBtoD = false;
  var bToDCols = ['B', 'C', 'D'];
  for (var dColIdx = 0; dColIdx < bToDCols.length; dColIdx += 1) {
    var dLetter = bToDCols[dColIdx];
    var dVal = hasOwn(firstNonEmptyRow.cells, dLetter)
      ? firstNonEmptyRow.cells[dLetter]
      : null;
    if (
      inspectRowTaskDateCell(dVal, firstNonEmptyRow.row_number, dLetter).kind ===
      'valid'
    ) {
      hasValidDateInBtoD = true;
      break;
    }
  }

  var roleA = roleByCol.get('A') || null;
  var isCapacityBudgetTwoTableHeader =
    sourceSheet !== null &&
    CAPACITY_BUDGET_TAB_NAMES.has(normalizeFold(sourceSheet)) &&
    nonTaskHeaderCount === 0;

  var isHeaderCandidate = false;
  if (!isCapacityBudgetTwoTableHeader) {
    var cond1 =
      (roleA === 'WORKING_MONTH' || roleA === 'TASK') &&
      siblingKnownHeaderCount >= 1;
    var cond2 = totalUniqueRoleMatches >= 2 && !hasValidDateInBtoD;
    var cond3 =
      (roleA === 'WORKING_MONTH' || roleA === 'TASK') && !hasValidDateInBtoD;
    isHeaderCandidate = cond1 || cond2 || cond3;
  }

  if (!isHeaderCandidate) {
    var fallbackNoHeader = parsedSchemaOption.is_explicit
      ? parsedSchemaOption.schema
      : makeBuiltInSchemaBase('task_leading');
    var modeNoHeader = parsedSchemaOption.is_explicit
      ? 'explicit_option'
      : 'default_task_leading';
    return {
      status: 'ok',
      error_code: null,
      column_schema: finalizeColumnSchemaObject(
        fallbackNoHeader,
        modeNoHeader,
        null
      ),
      header_array_idx: -1,
      diagnostics: [],
    };
  }

  var hRowNum = firstNonEmptyRow.row_number;

  // 1. Reject duplicate unique header roles (core + deliverable_ref + executor) anywhere on the row
  for (var dupIdx = 0; dupIdx < UNIQUE_HEADER_ROLES.length; dupIdx += 1) {
    var uRole = UNIQUE_HEADER_ROLES[dupIdx];
    if (roleCols.get(uRole).length >= 2) {
      return {
        status: 'error',
        error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
        column_schema: null,
        header_array_idx: -1,
        diagnostics: [
          { code: 'DUPLICATE_HEADER_COLUMN_ROLES', row_number: hRowNum },
        ],
      };
    }
  }

  // 2. Evaluate built-in header layouts conservatively across all mapped and trailing columns
  var workingMonthSchema = null;
  if (roleA === 'WORKING_MONTH' && roleCols.get('EXECUTOR').length === 0) {
    var workingMonthBase = makeBuiltInSchemaBase('working_month_leading');
    if (doesHeaderConfirmExplicitSchema(cellStateByCol, roleCols, workingMonthBase)) {
      workingMonthSchema = workingMonthBase;
    } else if (
      getHeaderCellState(cellStateByCol, 'E') === 'DELIVERABLE_REF' &&
      getHeaderCellState(cellStateByCol, 'F') === 'TASK_STATUS'
    ) {
      var linkFirstSchema = Object.assign({}, workingMonthBase, {
        schema_id: 'custom',
        task_status_col: 'F',
        deliverable_ref_col: 'E',
      });
      if (doesHeaderConfirmExplicitSchema(cellStateByCol, roleCols, linkFirstSchema)) {
        workingMonthSchema = linkFirstSchema;
      }
    }
  }

  var isValidTaskLeadingHeader = false;
  if (
    getHeaderCellState(cellStateByCol, 'A') === 'TASK' &&
    getHeaderCellState(cellStateByCol, 'B') === 'START_DATE' &&
    getHeaderCellState(cellStateByCol, 'C') === 'END_DATE'
  ) {
    var tlStateD = getHeaderCellState(cellStateByCol, 'D');
    var tlStateE = getHeaderCellState(cellStateByCol, 'E');
    var tlStateF = getHeaderCellState(cellStateByCol, 'F');
    var tlStateG = getHeaderCellState(cellStateByCol, 'G');
    var tlMappedColsOk =
      (tlStateD === null || tlStateD === 'TASK_STATUS') &&
      (tlStateE === null || tlStateE === 'DELIVERABLE_REF') &&
      (tlStateF === null || tlStateF === 'EXECUTOR' || tlStateF === 'OTHER_SIBLING') &&
      (tlStateG === null || tlStateG === 'FILE_STATUS');

    if (tlMappedColsOk) {
      var tlTrailingOk = true;
      for (var dc = 3; dc <= firstNonEmptyRow.max_col_idx; dc += 1) {
        var dColLetter = colIndexToLetter(dc);
        var dRole = roleByCol.get(dColLetter) || null;
        if (
          dRole === 'WORKING_MONTH' ||
          dRole === 'TASK' ||
          dRole === 'START_DATE' ||
          dRole === 'END_DATE' ||
          (dRole === 'TASK_STATUS' && dColLetter !== 'D') ||
          (dRole === 'DELIVERABLE_REF' && dColLetter !== 'E') ||
          (dRole === 'FILE_STATUS' && dColLetter !== 'G')
        ) {
          tlTrailingOk = false;
          break;
        }
      }
      isValidTaskLeadingHeader = tlTrailingOk;
    }
  }

  if (!parsedSchemaOption.is_explicit) {
    if (workingMonthSchema !== null) {
      return {
        status: 'ok',
        error_code: null,
        column_schema: finalizeColumnSchemaObject(
          workingMonthSchema,
          'header_detected',
          hRowNum
        ),
        header_array_idx: firstNonEmptyIdx,
        diagnostics: [],
      };
    }
    if (roleA === 'WORKING_MONTH') {
      return {
        status: 'error',
        error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
        column_schema: null,
        header_array_idx: -1,
        diagnostics: [
          {
            code: 'PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER',
            row_number: hRowNum,
          },
        ],
      };
    }
    if (isValidTaskLeadingHeader) {
      return {
        status: 'ok',
        error_code: null,
        column_schema: finalizeColumnSchemaObject(
          makeBuiltInSchemaBase('task_leading'),
          'header_detected',
          hRowNum
        ),
        header_array_idx: firstNonEmptyIdx,
        diagnostics: [],
      };
    }
    if (roleA === 'TASK') {
      return {
        status: 'error',
        error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
        column_schema: null,
        header_array_idx: -1,
        diagnostics: [
          { code: 'PARTIAL_OR_CONFLICTING_TASK_HEADER', row_number: hRowNum },
        ],
      };
    }
    return {
      status: 'error',
      error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
      column_schema: null,
      header_array_idx: -1,
      diagnostics: [
        {
          code: 'CONFLICTING_OR_UNSUPPORTED_HEADER_LAYOUT',
          row_number: hRowNum,
        },
      ],
    };
  }

  // Explicit schema supplied: confirm against detected header row or fail closed
  var expSchema = parsedSchemaOption.schema;
  var confirmedByHeader = false;
  if (expSchema.schema_id === 'working_month_leading') {
    confirmedByHeader = workingMonthSchema !== null &&
      workingMonthSchema.schema_id === 'working_month_leading';
  } else if (expSchema.schema_id === 'task_leading') {
    confirmedByHeader = isValidTaskLeadingHeader;
  } else {
    confirmedByHeader = doesHeaderConfirmExplicitSchema(
      cellStateByCol,
      roleCols,
      expSchema
    );
  }

  if (confirmedByHeader) {
    return {
      status: 'ok',
      error_code: null,
      column_schema: finalizeColumnSchemaObject(
        expSchema,
        'explicit_and_header_confirmed',
        hRowNum
      ),
      header_array_idx: firstNonEmptyIdx,
      diagnostics: [],
    };
  }

  var errDiags = [
    { code: 'EXPLICIT_SCHEMA_CONTRADICTS_HEADER_ROW', row_number: hRowNum },
  ];
  if (workingMonthSchema === null && !isValidTaskLeadingHeader) {
    if (roleA === 'WORKING_MONTH') {
      errDiags.push({
        code: 'PARTIAL_OR_CONFLICTING_WORKING_MONTH_HEADER',
        row_number: hRowNum,
      });
    } else if (roleA === 'TASK') {
      errDiags.push({
        code: 'PARTIAL_OR_CONFLICTING_TASK_HEADER',
        row_number: hRowNum,
      });
    }
  }

  return {
    status: 'error',
    error_code: 'AMBIGUOUS_COLUMN_SCHEMA',
    column_schema: null,
    header_array_idx: -1,
    diagnostics: errDiags,
  };
}

function makeColumnSchemaErrorResult(errorCode, diagnostics) {
  return {
    status: 'error',
    error_code: errorCode,
    schema_id: null,
    detection_mode: null,
    header_row_number: null,
    column_schema: null,
    working_month_col: null,
    task_col: null,
    start_date_col: null,
    end_date_col: null,
    task_status_col: null,
    deliverable_ref_col: null,
    file_status_col: null,
    diagnostics: diagnostics,
  };
}

/**
 * Resolves and validates the semantic column schema for a tracker/plan sheet
 * conservatively from an explicit column_schema option and/or leading header row.
 */
function resolveTrackerColumnSchema(rowsOrSheetInput, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var normalizedInput = null;

  if (Array.isArray(rowsOrSheetInput)) {
    normalizedInput = {
      source_sheet: hasOwn(opts, 'source_sheet') ? opts.source_sheet : null,
      format: hasOwn(opts, 'format') ? opts.format : null,
      rows: rowsOrSheetInput,
    };
  } else if (rowsOrSheetInput && typeof rowsOrSheetInput === 'object') {
    normalizedInput = rowsOrSheetInput;
  }

  if (
    !normalizedInput ||
    !hasOwn(normalizedInput, 'rows') ||
    !Array.isArray(normalizedInput.rows)
  ) {
    return makeColumnSchemaErrorResult('INVALID_SHEET_INPUT', [
      { code: 'INVALID_SHEET_INPUT', row_number: null },
    ]);
  }

  var parsedSchemaOption = extractCombinedColumnSchemaOption(
    normalizedInput,
    opts
  );
  if (!parsedSchemaOption.ok) {
    return makeColumnSchemaErrorResult(parsedSchemaOption.error_code, [
      { code: parsedSchemaOption.diagnostic_code, row_number: null },
    ]);
  }

  var sourceSheet =
    hasOwn(normalizedInput, 'source_sheet') &&
    typeof normalizedInput.source_sheet === 'string'
      ? normalizedInput.source_sheet
      : hasOwn(opts, 'source_sheet') && typeof opts.source_sheet === 'string'
        ? opts.source_sheet
        : null;

  var format = null;
  if (
    hasOwn(normalizedInput, 'format') &&
    (normalizedInput.format === 'plan' || normalizedInput.format === 'tracker')
  ) {
    format = normalizedInput.format;
  } else if (
    hasOwn(opts, 'format') &&
    (opts.format === 'plan' || opts.format === 'tracker')
  ) {
    format = opts.format;
  } else if (sourceSheet === 'П') {
    format = 'plan';
  } else if (sourceSheet === 'Трекер') {
    format = 'tracker';
  }

  var defaultMaxCols = Math.max(
    format === 'tracker' ? 11 : 10,
    parsedSchemaOption.max_col_idx + 1
  );

  var normRows = [];
  for (var i = 0; i < normalizedInput.rows.length; i += 1) {
    normRows.push(
      normalizeInputRow(normalizedInput.rows[i], i, defaultMaxCols)
    );
  }

  var disc = discriminateColumnSchemaFromNormRows(
    normRows,
    sourceSheet,
    parsedSchemaOption
  );
  if (disc.status !== 'ok') {
    return makeColumnSchemaErrorResult(disc.error_code, disc.diagnostics);
  }

  var cs = disc.column_schema;
  return {
    status: 'ok',
    error_code: null,
    schema_id: cs.schema_id,
    detection_mode: cs.detection_mode,
    header_row_number: cs.header_row_number,
    column_schema: cs,
    working_month_col: cs.working_month_col,
    task_col: cs.task_col,
    start_date_col: cs.start_date_col,
    end_date_col: cs.end_date_col,
    task_status_col: cs.task_status_col,
    deliverable_ref_col: cs.deliverable_ref_col,
    file_status_col: cs.file_status_col,
    diagnostics: disc.diagnostics,
  };
}

function parseWorkingMonthOrdinalCell(rawVal) {
  if (rawVal === null || rawVal === undefined) {
    return null;
  }
  if (typeof rawVal === 'number') {
    if (Number.isInteger(rawVal) && rawVal >= 1 && rawVal <= 9999) {
      return rawVal;
    }
    return null;
  }
  if (typeof rawVal === 'string') {
    var folded = normalizeFold(rawVal);
    if (folded === '') {
      return null;
    }
    var m = WORKING_MONTH_ORDINAL_CELL_RE.exec(folded);
    if (m) {
      return parsePositiveOrdinalInt(m[1]);
    }
  }
  return null;
}

function extractTrimmedStatusCell(cells, colLetter) {
  if (colLetter === null || !hasOwn(cells, colLetter)) {
    return null;
  }
  var raw = cells[colLetter];
  if (typeof raw !== 'string') {
    return null;
  }
  var trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function inspectRowTaskDateCell(val, rowNumber, colLetter) {
  if (isCellEmpty(val)) {
    return { kind: 'empty', iso_date: null, anomaly: null };
  }
  if (isCrossRealmDateObject(val)) {
    var ts = Date.prototype.getTime.call(val);
    if (Number.isNaN(ts)) {
      return {
        kind: 'anomaly',
        iso_date: null,
        anomaly: {
          code: 'INVALID_CALENDAR_DATE_CELL',
          row_number: rowNumber,
          column: colLetter,
          value_type: 'date',
        },
      };
    }
    var yr = Date.prototype.getUTCFullYear.call(val);
    var mo = Date.prototype.getUTCMonth.call(val) + 1;
    var dy = Date.prototype.getUTCDate.call(val);
    if (yr < 1000 || yr > 9999) {
      return {
        kind: 'anomaly',
        iso_date: null,
        anomaly: {
          code: 'INVALID_CALENDAR_DATE_CELL',
          row_number: rowNumber,
          column: colLetter,
          value_type: 'date',
        },
      };
    }
    return {
      kind: 'valid',
      iso_date: pad4(yr) + '-' + pad2(mo) + '-' + pad2(dy),
      anomaly: null,
    };
  }

  if (typeof val === 'string') {
    var trimmed = val.trim();
    var check = validateExplicitCalendarDate(trimmed);
    if (check.valid) {
      return { kind: 'valid', iso_date: check.iso_date, anomaly: null };
    }
    if (
      check.error_code === 'INVALID_CALENDAR_DATE' ||
      check.error_code === 'YEAR_OUT_OF_RANGE' ||
      DOT_DATE_LOOSE_RE.test(trimmed) ||
      ISO_DATE_LOOSE_RE.test(trimmed)
    ) {
      return {
        kind: 'anomaly',
        iso_date: null,
        anomaly: {
          code: 'INVALID_CALENDAR_DATE_CELL',
          row_number: rowNumber,
          column: colLetter,
          value_type: 'string',
        },
      };
    }
    return {
      kind: 'anomaly',
      iso_date: null,
      anomaly: {
        code: 'NON_DATE_CELL_VALUE',
        row_number: rowNumber,
        column: colLetter,
        value_type: 'string',
      },
    };
  }

  return {
    kind: 'anomaly',
    iso_date: null,
    anomaly: {
      code: 'NON_DATE_CELL_VALUE',
      row_number: rowNumber,
      column: colLetter,
      value_type: Array.isArray(val) ? 'array' : typeof val,
    },
  };
}

function createStructuralBlock(
  blockIndex,
  sourceSheet,
  rangeEndLetter,
  normRow,
  blockKind,
  headingObj
) {
  return {
    block_index: blockIndex,
    banner_index: blockIndex + 1,
    source_sheet: sourceSheet,
    row_number: normRow.row_number,
    banner_row_number: normRow.row_number,
    block_start_row: normRow.row_number,
    block_end_row: normRow.row_number,
    block_range: 'A' + String(normRow.row_number) + ':' + rangeEndLetter + String(normRow.row_number),
    in_block_row_count: 0,
    content_row_count: 0,
    first_content_row: null,
    last_content_row: null,
    content_row_numbers: [],
    in_block_empty_row_numbers: [],
    trailing_empty_row_numbers: [],
    block_kind: blockKind,
    heading: headingObj,
    paired_calendar_months: Array.isArray(headingObj.paired_calendar_months)
      ? headingObj.paired_calendar_months.slice()
      : null,
    bold: normRow.bold,
    fill_rgb: normRow.fill_rgb,
    adjacent_empty_banner_ambiguity: false,
    adjacent_empty_banner_partner_row: null,
    style_boundary_uncertainty: false,
    unverified_a_only_row_numbers: [],
    observed_row_ordinals: [],
    task_bearing_row_count: 0,
    complete_date_pair_count: 0,
    undated_task_row_count: 0,
    is_empty_stub_block: true,
    is_trailing_empty_stub: false,
    observed_task_date_min: null,
    observed_task_date_max: null,
    observed_year_months: [],
    cross_month_row_numbers: [],
    row_anomalies: [],
    ambiguity_codes: headingObj.ambiguity_codes.slice(),
    unresolved_fields: headingObj.unresolved_fields.slice(),
    content_rows: [],
    _range_end_letter: rangeEndLetter,
    _observed_dates: [],
  };
}

function finalizeStructuralBlock(block, isLastBlock) {
  var lastEmptyRow =
    block.in_block_empty_row_numbers.length > 0
      ? block.in_block_empty_row_numbers[block.in_block_empty_row_numbers.length - 1]
      : block.banner_row_number;
  var lastContentRow =
    block.content_row_numbers.length > 0
      ? block.content_row_numbers[block.content_row_numbers.length - 1]
      : null;

  block.first_content_row =
    block.content_row_numbers.length > 0 ? block.content_row_numbers[0] : null;
  block.last_content_row = lastContentRow;
  block.content_row_count = block.content_row_numbers.length;
  block.in_block_row_count =
    block.content_row_numbers.length + block.in_block_empty_row_numbers.length;

  var endRow = block.banner_row_number;
  if (lastContentRow !== null && lastContentRow > endRow) {
    endRow = lastContentRow;
  }
  if (lastEmptyRow > endRow) {
    endRow = lastEmptyRow;
  }
  block.block_end_row = endRow;
  block.block_range =
    'A' +
    String(block.banner_row_number) +
    ':' +
    block._range_end_letter +
    String(endRow);

  if (block._observed_dates.length > 0) {
    var sortedDates = block._observed_dates.slice().sort();
    block.observed_task_date_min = sortedDates[0];
    block.observed_task_date_max = sortedDates[sortedDates.length - 1];
    var ymSet = new Set();
    for (var i = 0; i < sortedDates.length; i += 1) {
      ymSet.add(sortedDates[i].slice(0, 7));
    }
    block.observed_year_months = Array.from(ymSet).sort();
  }

  var rawRowOrdinals = [];
  var taskBearingCount = 0;
  var completeDatePairCount = 0;
  var undatedTaskCount = 0;

  for (var rIdx = 0; rIdx < block.content_rows.length; rIdx += 1) {
    var cr = block.content_rows[rIdx];
    if (cr.working_month_ordinal !== null) {
      rawRowOrdinals.push(cr.working_month_ordinal);
    }
    if (cr.has_task_text) {
      taskBearingCount += 1;
      if (cr.parsed_start_date === null && cr.parsed_end_date === null) {
        undatedTaskCount += 1;
      }
    }
    if (cr.parsed_start_date !== null && cr.parsed_end_date !== null) {
      completeDatePairCount += 1;
    }
  }

  block.paired_calendar_months = Array.isArray(
    block.heading.paired_calendar_months
  )
    ? block.heading.paired_calendar_months.slice()
    : null;
  block.observed_row_ordinals = uniqueSortedNumbers(rawRowOrdinals);
  block.task_bearing_row_count = taskBearingCount;
  block.complete_date_pair_count = completeDatePairCount;
  block.undated_task_row_count = undatedTaskCount;
  block.is_empty_stub_block = block.content_row_numbers.length === 0;
  block.is_trailing_empty_stub = Boolean(
    isLastBlock && block.content_row_numbers.length === 0
  );

  block.unverified_a_only_row_numbers = uniqueStrings(
    block.unverified_a_only_row_numbers
  );
  block.ambiguity_codes = uniqueStrings(block.ambiguity_codes);
  block.unresolved_fields = uniqueStrings(block.unresolved_fields);

  delete block._range_end_letter;
  delete block._observed_dates;
}

function isDateOutsideBlockBoundary(isoDate, heading) {
  if (heading.date_range_valid === true && heading.explicit_period_from && heading.explicit_period_to) {
    return isoDate < heading.explicit_period_from || isoDate > heading.explicit_period_to;
  }
  if (heading.named_year_month !== null) {
    return isoDate.slice(0, 7) !== heading.named_year_month;
  }
  if (Array.isArray(heading.paired_calendar_months)) {
    var isoMo = Number(isoDate.slice(5, 7));
    return heading.paired_calendar_months.indexOf(isoMo) === -1;
  }
  return false;
}

function makePartitionErrorResult(
  errorCode,
  sourceSheet,
  format,
  formatMetadataAvailable,
  diagnostics
) {
  return {
    status: 'error',
    error_code: errorCode,
    source_sheet: sourceSheet,
    format: format,
    format_metadata_available: formatMetadataAvailable,
    column_schema: null,
    header_rows: [],
    pre_banner_empty_row_numbers: [],
    orphan_rows: [],
    blocks: [],
    content_bearing_block_indices: [],
    empty_stub_block_indices: [],
    row_anomalies: [],
    safe_heading_catalog: [],
    diagnostics: diagnostics,
    row_accounting: {
      total_input_rows: 0,
      header_row_count: 0,
      pre_banner_empty_row_count: 0,
      orphan_row_count: 0,
      banner_row_count: 0,
      in_block_content_row_count: 0,
      in_block_empty_row_count: 0,
      accounted_row_count: 0,
      silent_row_loss_count: 0,
    },
  };
}

/**
 * Partitions normalized worksheet rows into conservative structural blocks
 * with 100% row conservation (silent_row_loss_count === 0) and privacy-safe
 * diagnostics and safe_heading_catalog.
 */
function partitionTrackerSheet(sheetInput, options) {
  var opts = options && typeof options === 'object' ? options : {};

  var normalizedInput = null;
  if (Array.isArray(sheetInput)) {
    normalizedInput = {
      source_sheet: hasOwn(opts, 'source_sheet') ? opts.source_sheet : null,
      format: hasOwn(opts, 'format') ? opts.format : null,
      rows: sheetInput,
      format_metadata_available: hasOwn(opts, 'format_metadata_available')
        ? opts.format_metadata_available
        : undefined,
    };
  } else if (sheetInput && typeof sheetInput === 'object') {
    normalizedInput = sheetInput;
  }

  if (
    !normalizedInput ||
    !hasOwn(normalizedInput, 'rows') ||
    !Array.isArray(normalizedInput.rows)
  ) {
    return makePartitionErrorResult(
      'INVALID_SHEET_INPUT',
      null,
      null,
      false,
      [{ code: 'INVALID_SHEET_INPUT', row_number: null }]
    );
  }

  var sourceSheet =
    hasOwn(normalizedInput, 'source_sheet') &&
    typeof normalizedInput.source_sheet === 'string'
      ? normalizedInput.source_sheet
      : null;

  var format = null;
  if (
    hasOwn(normalizedInput, 'format') &&
    (normalizedInput.format === 'plan' || normalizedInput.format === 'tracker')
  ) {
    format = normalizedInput.format;
  } else if (
    hasOwn(opts, 'format') &&
    (opts.format === 'plan' || opts.format === 'tracker')
  ) {
    format = opts.format;
  } else if (sourceSheet === 'П') {
    format = 'plan';
  } else if (sourceSheet === 'Трекер') {
    format = 'tracker';
  }

  var parsedSchemaOption = extractCombinedColumnSchemaOption(
    normalizedInput,
    opts
  );

  var schemaMaxColIdx = parsedSchemaOption.ok
    ? parsedSchemaOption.max_col_idx
    : 0;
  var defaultMaxCols = Math.max(
    format === 'tracker' ? 11 : 10,
    schemaMaxColIdx + 1
  );
  var rangeEndLetter = format === 'tracker' ? 'K' : 'J';

  var rawRows = normalizedInput.rows;
  var normRows = [];
  var anyStyleSeen = false;
  var anyFillPropSeen = false;

  for (var rIdx = 0; rIdx < rawRows.length; rIdx += 1) {
    var nr = normalizeInputRow(rawRows[rIdx], rIdx, defaultMaxCols);
    if (nr.has_style_props) {
      anyStyleSeen = true;
    }
    if (nr.has_fill_prop) {
      anyFillPropSeen = true;
    }
    normRows.push(nr);
  }

  var hasRenderedCorroboration =
    (hasOwn(normalizedInput, 'rendered_corroboration') &&
      normalizedInput.rendered_corroboration !== undefined &&
      normalizedInput.rendered_corroboration !== null &&
      normalizedInput.rendered_corroboration !== false) ||
    (hasOwn(opts, 'rendered_corroboration') &&
      opts.rendered_corroboration !== undefined &&
      opts.rendered_corroboration !== null &&
      opts.rendered_corroboration !== false);

  var explicitFormatDeclared = false;
  var formatMetadataAvailable = anyStyleSeen;
  if (
    hasOwn(normalizedInput, 'format_metadata_available') &&
    typeof normalizedInput.format_metadata_available === 'boolean'
  ) {
    formatMetadataAvailable = normalizedInput.format_metadata_available;
    explicitFormatDeclared = true;
  } else if (
    hasOwn(opts, 'format_metadata_available') &&
    typeof opts.format_metadata_available === 'boolean'
  ) {
    formatMetadataAvailable = opts.format_metadata_available;
    explicitFormatDeclared = true;
  }
  if (hasRenderedCorroboration && !anyStyleSeen) {
    formatMetadataAvailable = false;
  }

  if (!parsedSchemaOption.ok) {
    return makePartitionErrorResult(
      parsedSchemaOption.error_code,
      sourceSheet,
      format,
      formatMetadataAvailable,
      [{ code: parsedSchemaOption.diagnostic_code, row_number: null }]
    );
  }

  var schemaDisc = discriminateColumnSchemaFromNormRows(
    normRows,
    sourceSheet,
    parsedSchemaOption
  );
  if (schemaDisc.status !== 'ok') {
    return makePartitionErrorResult(
      schemaDisc.error_code,
      sourceSheet,
      format,
      formatMetadataAvailable,
      schemaDisc.diagnostics
    );
  }

  var schema = schemaDisc.column_schema;
  var detectedHeaderArrayIdx = schemaDisc.header_array_idx;

  var headerRows = [];
  var preBannerEmptyRowNumbers = [];
  var orphanRows = [];
  var blocks = [];
  var allRowAnomalies = [];
  var diagnostics = [];

  if (hasRenderedCorroboration) {
    diagnostics.push({
      code: 'PARTIAL_RENDER_CORROBORATION_CANNOT_DROP_SOURCE_ROWS',
      row_number: null,
    });
  }

  if (normRows.length > 0 && !formatMetadataAvailable) {
    diagnostics.push({
      code: 'FORMAT_METADATA_UNAVAILABLE_VALUES_ONLY_MODE',
      row_number: null,
    });
  }

  var currentBlock = null;
  var seenPreBannerContent = false;

  for (var i = 0; i < normRows.length; i += 1) {
    var row = normRows[i];
    var colAVal = row.cells.A;
    var aEmpty = isCellEmpty(colAVal);

    var siblingsEmpty = true;
    for (var c = 1; c <= row.max_col_idx; c += 1) {
      if (!isCellEmpty(row.cells[colIndexToLetter(c)])) {
        siblingsEmpty = false;
        break;
      }
    }

    // 1. Completely empty row
    if (aEmpty && siblingsEmpty) {
      if (currentBlock === null) {
        preBannerEmptyRowNumbers.push(row.row_number);
      } else {
        currentBlock.in_block_empty_row_numbers.push(row.row_number);
        currentBlock.trailing_empty_row_numbers.push(row.row_number);
      }
      continue;
    }

    // 2. Leading column-header row before first banner/orphan content
    if (
      currentBlock === null &&
      !seenPreBannerContent &&
      headerRows.length === 0 &&
      i === detectedHeaderArrayIdx
    ) {
      headerRows.push(row.row_number);
      continue;
    }

    // 3. Potential section banner: non-empty string A and ALL sibling columns empty
    if (!aEmpty && typeof colAVal === 'string' && siblingsEmpty) {
      var heading = recognizeTrackerHeading(colAVal, {
        source_sheet: sourceSheet,
        format: format,
        row_number: row.row_number,
      });
      var isStyledBanner = row.bold && hasColoredFillRgb(row.fill_rgb);
      var rowMissingBannerStyle =
        !formatMetadataAvailable ||
        row.is_array_row ||
        (!explicitFormatDeclared && row.bold && !anyFillPropSeen);

      if (heading.recognized) {
        var isBareMonth =
          heading.heading_kind === 'named_month_without_year' &&
          heading.ambiguity_codes.indexOf('BARE_MONTH_HEADING') !== -1;

        if (
          format === 'plan' &&
          formatMetadataAvailable &&
          !rowMissingBannerStyle &&
          isBareMonth &&
          !isStyledBanner
        ) {
          diagnostics.push({
            code: 'UNSTYLED_BARE_MONTH_TREATED_AS_NOTE',
            row_number: row.row_number,
          });
        } else {
          if (format === 'plan' && isBareMonth && rowMissingBannerStyle) {
            diagnostics.push({
              code: 'MISSING_STYLE_METADATA_VALUES_ONLY',
              row_number: row.row_number,
              banner_row_number: currentBlock ? currentBlock.banner_row_number : null,
            });
            if (currentBlock !== null) {
              currentBlock.style_boundary_uncertainty = true;
              currentBlock.unverified_a_only_row_numbers.push(row.row_number);
              currentBlock.ambiguity_codes.push(
                'MISSING_STYLE_METADATA_VALUES_ONLY',
                'TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE'
              );
              currentBlock.unresolved_fields.push('style_boundary_verification');
            }
          }
          if (currentBlock !== null && currentBlock.content_row_numbers.length === 0) {
            currentBlock.ambiguity_codes.push('EMPTY_SECTION_BLOCK');
            diagnostics.push({
              code: 'EMPTY_SECTION_BLOCK',
              row_number: currentBlock.banner_row_number,
            });
          }
          currentBlock = createStructuralBlock(
            blocks.length,
            sourceSheet,
            rangeEndLetter,
            row,
            'recognized_heading',
            heading
          );
          if (format === 'plan' && isBareMonth && rowMissingBannerStyle) {
            currentBlock.style_boundary_uncertainty = true;
            currentBlock.unverified_a_only_row_numbers.push(row.row_number);
            currentBlock.ambiguity_codes.push('MISSING_STYLE_METADATA_VALUES_ONLY');
            currentBlock.unresolved_fields.push('style_boundary_verification');
          }
          blocks.push(currentBlock);
          continue;
        }
      } else if (isStyledBanner) {
        var styledHeading = {
          recognized: false,
          heading_kind: 'unrecognized_styled_banner',
          confidence: 'low',
          matches_oct9_diagnostic_regex: heading.matches_oct9_diagnostic_regex,
          ordinal_month: null,
          calendar_year: null,
          calendar_month: null,
          paired_calendar_months: null,
          named_year_month: null,
          date_range_valid: null,
          explicit_period_from: null,
          explicit_period_to: null,
          period_start_year_month: null,
          period_end_year_month: null,
          implementation_month: null,
          is_supplemental: false,
          is_substream: false,
          substream_kind: null,
          syntactic_year_month_hints: [],
          ambiguity_codes: ['UNRECOGNIZED_STYLED_BANNER_BOUNDARY'],
          unresolved_fields: ['calendar_year', 'calendar_month'],
        };

        var prevBlock = currentBlock;
        currentBlock = createStructuralBlock(
          blocks.length,
          sourceSheet,
          rangeEndLetter,
          row,
          'unrecognized_styled_banner',
          styledHeading
        );

        diagnostics.push({
          code: 'UNRECOGNIZED_STYLED_BANNER_BOUNDARY',
          row_number: row.row_number,
        });

        if (prevBlock !== null && prevBlock.content_row_numbers.length === 0) {
          prevBlock.adjacent_empty_banner_ambiguity = true;
          prevBlock.adjacent_empty_banner_partner_row = row.row_number;
          prevBlock.ambiguity_codes.push(
            'EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER'
          );

          currentBlock.adjacent_empty_banner_ambiguity = true;
          currentBlock.adjacent_empty_banner_partner_row = prevBlock.banner_row_number;
          currentBlock.ambiguity_codes.push(
            'EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER'
          );

          diagnostics.push({
            code: 'EMPTY_BANNER_FOLLOWED_BY_UNRECOGNIZED_STYLED_BANNER',
            banner_row_number: prevBlock.banner_row_number,
            next_banner_row_number: row.row_number,
          });
        }

        blocks.push(currentBlock);
        continue;
      } else if (rowMissingBannerStyle) {
        diagnostics.push({
          code: 'MISSING_STYLE_METADATA_VALUES_ONLY',
          row_number: row.row_number,
          banner_row_number: currentBlock ? currentBlock.banner_row_number : null,
        });
        if (currentBlock !== null) {
          currentBlock.style_boundary_uncertainty = true;
          currentBlock.unverified_a_only_row_numbers.push(row.row_number);
          currentBlock.ambiguity_codes.push(
            'MISSING_STYLE_METADATA_VALUES_ONLY',
            'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'
          );
          currentBlock.unresolved_fields.push('style_boundary_verification');
        }
      }
    } else if (!aEmpty && typeof colAVal === 'string' && !siblingsEmpty) {
      var nonBannerHeadingCheck = recognizeTrackerHeading(colAVal);
      if (nonBannerHeadingCheck.recognized) {
        diagnostics.push({
          code: 'HEADING_LIKE_ROW_WITH_SIBLING_CELLS_KEPT_AS_CONTENT',
          row_number: row.row_number,
        });
      }
    }

    // 4. Non-banner non-empty row (orphan pre-banner row or in-block content row)
    var startCol = schema.start_date_col;
    var endCol = schema.end_date_col;
    var startRawVal = hasOwn(row.cells, startCol) ? row.cells[startCol] : null;
    var endRawVal = hasOwn(row.cells, endCol) ? row.cells[endCol] : null;

    var startCheck = inspectRowTaskDateCell(startRawVal, row.row_number, startCol);
    var endCheck = inspectRowTaskDateCell(endRawVal, row.row_number, endCol);

    if (startCheck.anomaly) {
      allRowAnomalies.push(startCheck.anomaly);
    }
    if (endCheck.anomaly) {
      allRowAnomalies.push(endCheck.anomaly);
    }

    var rowValidDates = [];
    if (startCheck.iso_date) {
      rowValidDates.push(startCheck.iso_date);
    }
    if (endCheck.iso_date) {
      rowValidDates.push(endCheck.iso_date);
    }

    var taskColLetter = schema.task_col;
    var taskCellVal = hasOwn(row.cells, taskColLetter)
      ? row.cells[taskColLetter]
      : null;
    var hasTaskText = !isCellEmpty(taskCellVal);
    var workingMonthOrd =
      schema.working_month_col !== null &&
      hasOwn(row.cells, schema.working_month_col)
        ? parseWorkingMonthOrdinalCell(row.cells[schema.working_month_col])
        : null;
    var rowTaskStatus = extractTrimmedStatusCell(
      row.cells,
      schema.task_status_col
    );
    var rowFileStatus = extractTrimmedStatusCell(
      row.cells,
      schema.file_status_col
    );

    if (currentBlock === null) {
      seenPreBannerContent = true;
      orphanRows.push({
        row_number: row.row_number,
        row_role: siblingsEmpty ? 'orphan_note_row' : 'orphan_task_row',
        bold: row.bold,
        fill_rgb: row.fill_rgb,
        cells: row.cells,
        task_column: taskColLetter,
        has_task_text: hasTaskText,
        working_month_ordinal: workingMonthOrd,
        parsed_start_date: startCheck.iso_date,
        parsed_end_date: endCheck.iso_date,
        task_status: rowTaskStatus,
        file_status: rowFileStatus,
      });
      diagnostics.push({
        code: 'PRE_BANNER_ORPHAN_ROW_PRESERVED',
        row_number: row.row_number,
      });
    } else {
      currentBlock.trailing_empty_row_numbers = [];
      currentBlock.content_row_numbers.push(row.row_number);

      if (startCheck.anomaly) {
        currentBlock.row_anomalies.push(startCheck.anomaly);
      }
      if (endCheck.anomaly) {
        currentBlock.row_anomalies.push(endCheck.anomaly);
      }

      var isCrossMonth = false;
      for (var dIdx = 0; dIdx < rowValidDates.length; dIdx += 1) {
        var iso = rowValidDates[dIdx];
        currentBlock._observed_dates.push(iso);
        if (isDateOutsideBlockBoundary(iso, currentBlock.heading)) {
          isCrossMonth = true;
        }
      }
      if (
        !isCrossMonth &&
        currentBlock.heading.date_range_valid !== true &&
        startCheck.iso_date !== null &&
        endCheck.iso_date !== null &&
        startCheck.iso_date.slice(0, 7) !== endCheck.iso_date.slice(0, 7)
      ) {
        isCrossMonth = true;
      }
      if (isCrossMonth) {
        currentBlock.cross_month_row_numbers.push(row.row_number);
      }

      currentBlock.content_rows.push({
        row_number: row.row_number,
        row_role: siblingsEmpty ? 'in_block_subheading_or_note' : 'task_row',
        bold: row.bold,
        fill_rgb: row.fill_rgb,
        cells: row.cells,
        task_column: taskColLetter,
        has_task_text: hasTaskText,
        working_month_ordinal: workingMonthOrd,
        parsed_start_date: startCheck.iso_date,
        parsed_end_date: endCheck.iso_date,
        task_status: rowTaskStatus,
        file_status: rowFileStatus,
      });
    }
  }

  // Trailing empty stub block check after row loop finishes
  if (currentBlock !== null && currentBlock.content_row_numbers.length === 0) {
    if (currentBlock.block_kind === 'recognized_heading') {
      if (currentBlock.ambiguity_codes.indexOf('EMPTY_SECTION_BLOCK') === -1) {
        currentBlock.ambiguity_codes.push('EMPTY_SECTION_BLOCK');
      }
      diagnostics.push({
        code: 'EMPTY_SECTION_BLOCK',
        row_number: currentBlock.banner_row_number,
      });
    }
    currentBlock.ambiguity_codes.push('TRAILING_EMPTY_STUB_BLOCK');
    diagnostics.push({
      code: 'TRAILING_EMPTY_STUB_BLOCK',
      row_number: currentBlock.banner_row_number,
    });
  }

  var totalInBlockContent = 0;
  var totalInBlockEmpty = 0;
  var safeHeadingCatalog = [];
  var contentBearingBlockIndices = [];
  var emptyStubBlockIndices = [];

  for (var bIdx = 0; bIdx < blocks.length; bIdx += 1) {
    var blk = blocks[bIdx];
    finalizeStructuralBlock(blk, bIdx === blocks.length - 1);
    totalInBlockContent += blk.content_row_count;
    totalInBlockEmpty += blk.in_block_empty_row_numbers.length;

    if (blk.is_empty_stub_block) {
      emptyStubBlockIndices.push(blk.block_index);
    } else {
      contentBearingBlockIndices.push(blk.block_index);
    }

    safeHeadingCatalog.push({
      block_index: blk.block_index,
      banner_index: blk.banner_index,
      row_number: blk.row_number,
      banner_row_number: blk.banner_row_number,
      block_end_row: blk.block_end_row,
      in_block_row_count: blk.in_block_row_count,
      content_row_count: blk.content_row_count,
      block_kind: blk.block_kind,
      heading_kind: blk.heading.heading_kind,
      confidence: blk.heading.confidence,
      ordinal_month: blk.heading.ordinal_month,
      calendar_year: blk.heading.calendar_year,
      calendar_month: blk.heading.calendar_month,
      paired_calendar_months: blk.paired_calendar_months
        ? blk.paired_calendar_months.slice()
        : null,
      named_year_month: blk.heading.named_year_month,
      date_range_valid: blk.heading.date_range_valid,
      explicit_period_from: blk.heading.explicit_period_from,
      explicit_period_to: blk.heading.explicit_period_to,
      period_start_year_month: blk.heading.period_start_year_month,
      period_end_year_month: blk.heading.period_end_year_month,
      is_supplemental: blk.heading.is_supplemental,
      is_substream: blk.heading.is_substream,
      substream_kind: blk.heading.substream_kind,
      syntactic_year_month_hints: blk.heading.syntactic_year_month_hints.slice(),
      adjacent_empty_banner_ambiguity: blk.adjacent_empty_banner_ambiguity,
      style_boundary_uncertainty: blk.style_boundary_uncertainty,
      unverified_a_only_row_numbers: blk.unverified_a_only_row_numbers.slice(),
      observed_row_ordinals: blk.observed_row_ordinals.slice(),
      task_bearing_row_count: blk.task_bearing_row_count,
      complete_date_pair_count: blk.complete_date_pair_count,
      undated_task_row_count: blk.undated_task_row_count,
      is_empty_stub_block: blk.is_empty_stub_block,
      is_trailing_empty_stub: blk.is_trailing_empty_stub,
      observed_task_date_min: blk.observed_task_date_min,
      observed_task_date_max: blk.observed_task_date_max,
      observed_year_months: blk.observed_year_months.slice(),
      ambiguity_codes: blk.ambiguity_codes.slice(),
      unresolved_fields: blk.unresolved_fields.slice(),
    });
  }

  var totalInputRows = normRows.length;
  var accountedRowCount =
    headerRows.length +
    preBannerEmptyRowNumbers.length +
    orphanRows.length +
    blocks.length +
    totalInBlockContent +
    totalInBlockEmpty;

  return {
    status: 'ok',
    error_code: null,
    source_sheet: sourceSheet,
    format: format,
    format_metadata_available: formatMetadataAvailable,
    column_schema: schema,
    header_rows: headerRows,
    pre_banner_empty_row_numbers: preBannerEmptyRowNumbers,
    orphan_rows: orphanRows,
    blocks: blocks,
    content_bearing_block_indices: contentBearingBlockIndices,
    empty_stub_block_indices: emptyStubBlockIndices,
    row_anomalies: allRowAnomalies,
    safe_heading_catalog: safeHeadingCatalog,
    diagnostics: diagnostics,
    row_accounting: {
      total_input_rows: totalInputRows,
      header_row_count: headerRows.length,
      pre_banner_empty_row_count: preBannerEmptyRowNumbers.length,
      orphan_row_count: orphanRows.length,
      banner_row_count: blocks.length,
      in_block_content_row_count: totalInBlockContent,
      in_block_empty_row_count: totalInBlockEmpty,
      accounted_row_count: accountedRowCount,
      silent_row_loss_count: totalInputRows - accountedRowCount,
    },
  };
}

function makeEmptyCandidateBuckets() {
  return {
    primary: [],
    supplemental: [],
    substream: [],
    unnumbered_substream_neighbors: [],
    styled_subbanner_neighbors: [],
    yearless: [],
    unanchored_ordinal: [],
    cross_month_explicit_overlap: [],
    invalid_date_headings: [],
  };
}

function pushUniqueBlock(bucket, block) {
  for (var i = 0; i < bucket.length; i += 1) {
    if (bucket[i].block_index === block.block_index) {
      return;
    }
  }
  bucket.push(block);
}

function rangesOverlap(aFrom, aTo, bFrom, bTo) {
  return aFrom <= bTo && bFrom <= aTo;
}

function calendarMonthSpannedByYmRange(calMonth, fromYm, toYm) {
  if (!Number.isInteger(calMonth) || calMonth < 1 || calMonth > 12) {
    return false;
  }
  var y1 = Number(fromYm.slice(0, 4));
  var m1 = Number(fromYm.slice(5, 7));
  var y2 = Number(toYm.slice(0, 4));
  var m2 = Number(toYm.slice(5, 7));
  var totalMonths = (y2 - y1) * 12 + (m2 - m1);
  if (totalMonths < 0) {
    return false;
  }
  if (totalMonths >= 11) {
    return true;
  }
  var curM = m1;
  for (var step = 0; step <= totalMonths; step += 1) {
    if (curM === calMonth) {
      return true;
    }
    curM = curM === 12 ? 1 : curM + 1;
  }
  return false;
}

/**
 * Evaluates partitioned structural blocks against a period query without
 * guessing POLICY-01..03. Returns selected_block ONLY when exactly 1
 * unambiguous primary candidate exists with zero competing blocks.
 */
function inspectPeriodCandidates(partitionResult, query) {
  var candidates = makeEmptyCandidateBuckets();

  if (
    !partitionResult ||
    typeof partitionResult !== 'object' ||
    !hasOwn(partitionResult, 'blocks') ||
    !Array.isArray(partitionResult.blocks)
  ) {
    return {
      status: 'invalid_query',
      query_errors: ['INVALID_PARTITION_RESULT'],
      resolution_state: 'invalid_query',
      candidate_error_code: 'INVALID_PERIOD_QUERY',
      selected_block: null,
      candidates: candidates,
      unresolved_decisions: [],
      diagnostics: [{ code: 'INVALID_PARTITION_RESULT' }],
    };
  }

  if (query === null || typeof query !== 'object' || Array.isArray(query)) {
    return {
      status: 'invalid_query',
      query_errors: ['QUERY_NOT_OBJECT'],
      resolution_state: 'invalid_query',
      candidate_error_code: 'INVALID_PERIOD_QUERY',
      selected_block: null,
      candidates: candidates,
      unresolved_decisions: [],
      diagnostics: [{ code: 'INVALID_PERIOD_QUERY' }],
    };
  }

  var queryErrors = [];
  var requestedMonth = null;
  var targetYear = null;
  var targetMonth = null;
  var periodFrom = null;
  var periodTo = null;
  var ordinalMonth = null;

  if (hasOwn(query, 'requested_month') && query.requested_month !== undefined && query.requested_month !== null) {
    if (typeof query.requested_month !== 'string') {
      queryErrors.push('INVALID_REQUESTED_MONTH');
    } else {
      var ymMatch = /^(\d{4})-(\d{2})$/.exec(query.requested_month);
      if (!ymMatch) {
        queryErrors.push('INVALID_REQUESTED_MONTH');
      } else {
        var qYr = Number(ymMatch[1]);
        var qMo = Number(ymMatch[2]);
        if (qYr < 1000 || qYr > 9999 || qMo < 1 || qMo > 12) {
          queryErrors.push('INVALID_REQUESTED_MONTH');
        } else {
          requestedMonth = query.requested_month;
          targetYear = qYr;
          targetMonth = qMo;
        }
      }
    }
  }

  var hasFrom =
    hasOwn(query, 'period_from') &&
    query.period_from !== undefined &&
    query.period_from !== null;
  var hasTo =
    hasOwn(query, 'period_to') &&
    query.period_to !== undefined &&
    query.period_to !== null;

  if (hasFrom !== hasTo) {
    queryErrors.push('INCOMPLETE_EXPLICIT_PERIOD_RANGE');
  } else if (hasFrom && hasTo) {
    var fromVal = validateExplicitCalendarDate(query.period_from);
    var toVal = validateExplicitCalendarDate(query.period_to);
    if (!fromVal.valid || fromVal.format !== 'YYYY-MM-DD') {
      queryErrors.push('INVALID_PERIOD_FROM');
    }
    if (!toVal.valid || toVal.format !== 'YYYY-MM-DD') {
      queryErrors.push('INVALID_PERIOD_TO');
    }
    if (
      fromVal.valid &&
      toVal.valid &&
      fromVal.format === 'YYYY-MM-DD' &&
      toVal.format === 'YYYY-MM-DD'
    ) {
      if (fromVal.iso_date > toVal.iso_date) {
        queryErrors.push('INVERTED_PERIOD_QUERY_RANGE');
      } else {
        periodFrom = fromVal.iso_date;
        periodTo = toVal.iso_date;
      }
    }
  }

  if (
    hasOwn(query, 'ordinal_month') &&
    query.ordinal_month !== undefined &&
    query.ordinal_month !== null
  ) {
    if (!Number.isInteger(query.ordinal_month) || query.ordinal_month < 1) {
      queryErrors.push('INVALID_ORDINAL_MONTH');
    } else {
      ordinalMonth = query.ordinal_month;
    }
  }

  if (
    queryErrors.length === 0 &&
    requestedMonth === null &&
    periodFrom === null &&
    ordinalMonth === null
  ) {
    queryErrors.push('EMPTY_PERIOD_QUERY');
  }

  if (queryErrors.length > 0) {
    return {
      status: 'invalid_query',
      query_errors: uniqueStrings(queryErrors),
      resolution_state: 'invalid_query',
      candidate_error_code: 'INVALID_PERIOD_QUERY',
      selected_block: null,
      candidates: candidates,
      unresolved_decisions: [],
      diagnostics: [{ code: 'INVALID_PERIOD_QUERY' }],
    };
  }

  var blocks = partitionResult.blocks;
  var diagnostics = [];
  var unresolvedDecisions = [];

  // Derive effective calendar interval for overlap checks when calendar month/range given
  var queryWindowFrom = periodFrom;
  var queryWindowTo = periodTo;
  var isNonCalendarRangeQuery = false;

  if (periodFrom !== null && periodTo !== null) {
    var pfYr = Number(periodFrom.slice(0, 4));
    var pfMo = Number(periodFrom.slice(5, 7));
    var fullMonthStart = pad4(pfYr) + '-' + pad2(pfMo) + '-01';
    var fullMonthEnd =
      pad4(pfYr) + '-' + pad2(pfMo) + '-' + pad2(daysInCalendarMonth(pfYr, pfMo));
    if (periodFrom === fullMonthStart && periodTo === fullMonthEnd) {
      if (requestedMonth === null) {
        requestedMonth = periodFrom.slice(0, 7);
        targetYear = pfYr;
        targetMonth = pfMo;
      } else if (requestedMonth !== periodFrom.slice(0, 7)) {
        isNonCalendarRangeQuery = true;
      }
    } else {
      isNonCalendarRangeQuery = true;
    }
  } else if (requestedMonth !== null) {
    queryWindowFrom = requestedMonth + '-01';
    queryWindowTo =
      requestedMonth + '-' + pad2(daysInCalendarMonth(targetYear, targetMonth));
  }

  if (isNonCalendarRangeQuery) {
    unresolvedDecisions.push('POLICY-01');
  }

  // Track which ordinal numbers on this sheet are unambiguously anchored to resolved full calendar months
  var ordinalAnchoredYmMap = new Map();
  for (var mIdx = 0; mIdx < blocks.length; mIdx += 1) {
    var mb = blocks[mIdx];
    var mh = mb.heading;
    if (
      mh &&
      mh.ordinal_month !== null &&
      mh.ambiguity_codes.indexOf('HEADING_LABEL_DATE_RANGE_MISMATCH') === -1 &&
      mh.ambiguity_codes.indexOf('YEAR_OUT_OF_RANGE') === -1
    ) {
      var resolvedYm = null;
      if (mh.heading_kind === 'named_month_with_year' && mh.named_year_month !== null) {
        resolvedYm = mh.named_year_month;
      } else if (
        mh.heading_kind === 'explicit_date_range' &&
        mh.date_range_valid === true &&
        isFullCalendarMonthRange(mh.explicit_period_from, mh.explicit_period_to)
      ) {
        resolvedYm = mh.period_start_year_month;
      }
      if (resolvedYm !== null) {
        if (!ordinalAnchoredYmMap.has(mh.ordinal_month)) {
          ordinalAnchoredYmMap.set(mh.ordinal_month, new Set());
        }
        ordinalAnchoredYmMap.get(mh.ordinal_month).add(resolvedYm);
      }
    }
  }

  var matchedOrdinals = new Set();
  if (ordinalMonth !== null) {
    matchedOrdinals.add(ordinalMonth);
  }

  var directlyMatchedIndices = new Set();

  // Pass 1: Evaluate non-substream blocks against requestedMonth / periodFrom..To / ordinalMonth
  for (var i = 0; i < blocks.length; i += 1) {
    var blk = blocks[i];
    var h = blk.heading;

    if (blk.block_kind === 'unrecognized_styled_banner') {
      continue;
    }

    var hasObservedRowOrdinal =
      ordinalMonth !== null &&
      Array.isArray(blk.observed_row_ordinals) &&
      blk.observed_row_ordinals.indexOf(ordinalMonth) !== -1;

    var ordinalOk =
      ordinalMonth === null ||
      (h.ordinal_month !== null && h.ordinal_month === ordinalMonth) ||
      (h.ordinal_month === null && hasObservedRowOrdinal);

    // 1a. Invalid explicit date range, out-of-range year, or inverted explicit paired-year heading
    if (
      h.heading_kind === 'invalid_explicit_date_range' ||
      h.ambiguity_codes.indexOf('YEAR_OUT_OF_RANGE') !== -1 ||
      h.ambiguity_codes.indexOf('INVERTED_EXPLICIT_DATE_RANGE') !== -1
    ) {
      var hints = Array.isArray(h.syntactic_year_month_hints)
        ? h.syntactic_year_month_hints.slice()
        : Array.isArray(h._syntactic_ym_hints)
          ? h._syntactic_ym_hints.slice()
          : [];
      if (h.named_year_month) {
        hints.push(h.named_year_month);
      }
      if (h.period_start_year_month) {
        hints.push(h.period_start_year_month);
      }
      if (h.period_end_year_month) {
        hints.push(h.period_end_year_month);
      }
      hints = uniqueStrings(hints);
      var matchesInvalidHint = false;
      if (requestedMonth !== null) {
        if (hints.indexOf(requestedMonth) !== -1) {
          matchesInvalidHint = true;
        } else if (h.calendar_month !== null && h.calendar_month === targetMonth) {
          matchesInvalidHint = true;
        } else if (
          Array.isArray(h.paired_calendar_months) &&
          h.paired_calendar_months.indexOf(targetMonth) !== -1
        ) {
          matchesInvalidHint = true;
        }
      }
      if (periodFrom !== null && periodTo !== null) {
        var pfYm = periodFrom.slice(0, 7);
        var ptYm = periodTo.slice(0, 7);
        for (var hIdx = 0; hIdx < hints.length; hIdx += 1) {
          if (hints[hIdx] >= pfYm && hints[hIdx] <= ptYm) {
            matchesInvalidHint = true;
            break;
          }
        }
        if (
          !matchesInvalidHint &&
          h.calendar_month !== null &&
          calendarMonthSpannedByYmRange(h.calendar_month, pfYm, ptYm)
        ) {
          matchesInvalidHint = true;
        }
        if (
          !matchesInvalidHint &&
          Array.isArray(h.paired_calendar_months)
        ) {
          for (var ipIdx = 0; ipIdx < h.paired_calendar_months.length; ipIdx += 1) {
            if (
              calendarMonthSpannedByYmRange(
                h.paired_calendar_months[ipIdx],
                pfYm,
                ptYm
              )
            ) {
              matchesInvalidHint = true;
              break;
            }
          }
        }
      }
      if (
        ordinalMonth !== null &&
        (h.ordinal_month === ordinalMonth ||
          (h.ordinal_month === null && hasObservedRowOrdinal))
      ) {
        matchesInvalidHint = true;
      }
      if (matchesInvalidHint) {
        pushUniqueBlock(candidates.invalid_date_headings, blk);
        directlyMatchedIndices.add(i);
        if (h.ordinal_month !== null) {
          matchedOrdinals.add(h.ordinal_month);
        } else if (ordinalMonth !== null && hasObservedRowOrdinal) {
          matchedOrdinals.add(ordinalMonth);
        }
      }
      continue;
    }

    // 1b. Named month with valid year
    if (h.heading_kind === 'named_month_with_year') {
      var blockMonthStart = h.named_year_month + '-01';
      var blockMonthEnd =
        h.named_year_month +
        '-' +
        pad2(daysInCalendarMonth(h.calendar_year, h.calendar_month));

      if (!isNonCalendarRangeQuery && requestedMonth !== null) {
        if (h.named_year_month === requestedMonth && ordinalOk) {
          if (h.is_supplemental) {
            pushUniqueBlock(candidates.supplemental, blk);
          } else {
            pushUniqueBlock(candidates.primary, blk);
          }
          directlyMatchedIndices.add(i);
          if (h.ordinal_month !== null) {
            matchedOrdinals.add(h.ordinal_month);
          }
        }
      } else if (isNonCalendarRangeQuery && queryWindowFrom && queryWindowTo) {
        if (
          rangesOverlap(blockMonthStart, blockMonthEnd, queryWindowFrom, queryWindowTo) &&
          ordinalOk
        ) {
          pushUniqueBlock(candidates.cross_month_explicit_overlap, blk);
          directlyMatchedIndices.add(i);
          if (h.ordinal_month !== null) {
            matchedOrdinals.add(h.ordinal_month);
          }
        }
      } else if (requestedMonth === null && periodFrom === null && ordinalMonth !== null) {
        if (h.ordinal_month === ordinalMonth) {
          if (h.is_supplemental) {
            pushUniqueBlock(candidates.supplemental, blk);
          } else {
            pushUniqueBlock(candidates.primary, blk);
          }
          directlyMatchedIndices.add(i);
        }
      }
      continue;
    }

    // 1c. Valid explicit date range
    if (h.heading_kind === 'explicit_date_range' && h.date_range_valid === true) {
      var hasLabelMismatch =
        h.ambiguity_codes.indexOf('HEADING_LABEL_DATE_RANGE_MISMATCH') !== -1;
      var isFullMonthExplicit = isFullCalendarMonthRange(
        h.explicit_period_from,
        h.explicit_period_to
      );

      var labelMatchesQuery = false;
      if (hasLabelMismatch) {
        if (h.named_year_month !== null) {
          var labelStart = h.named_year_month + '-01';
          var labelEnd =
            h.named_year_month +
            '-' +
            pad2(daysInCalendarMonth(h.calendar_year, h.calendar_month));
          if (requestedMonth !== null && h.named_year_month === requestedMonth) {
            labelMatchesQuery = true;
          } else if (
            queryWindowFrom &&
            queryWindowTo &&
            rangesOverlap(labelStart, labelEnd, queryWindowFrom, queryWindowTo)
          ) {
            labelMatchesQuery = true;
          }
        } else if (h.calendar_month !== null) {
          if (targetMonth !== null && h.calendar_month === targetMonth) {
            labelMatchesQuery = true;
          } else if (
            periodFrom !== null &&
            periodTo !== null &&
            calendarMonthSpannedByYmRange(
              h.calendar_month,
              periodFrom.slice(0, 7),
              periodTo.slice(0, 7)
            )
          ) {
            labelMatchesQuery = true;
          }
        }
      }

      if (!isFullMonthExplicit) {
        var overlapsQuery = false;
        if (queryWindowFrom && queryWindowTo) {
          overlapsQuery =
            rangesOverlap(
              h.explicit_period_from,
              h.explicit_period_to,
              queryWindowFrom,
              queryWindowTo
            ) || labelMatchesQuery;
        } else if (ordinalMonth !== null && h.ordinal_month === ordinalMonth) {
          overlapsQuery = true;
        }
        if (overlapsQuery && ordinalOk) {
          pushUniqueBlock(candidates.cross_month_explicit_overlap, blk);
          directlyMatchedIndices.add(i);
          if (h.ordinal_month !== null) {
            matchedOrdinals.add(h.ordinal_month);
          }
        }
      } else {
        // Exact full-calendar-month explicit date range (YYYY-MM-01..YYYY-MM-lastDay)
        if (!isNonCalendarRangeQuery && requestedMonth !== null) {
          if (
            (h.period_start_year_month === requestedMonth || labelMatchesQuery) &&
            ordinalOk
          ) {
            if (h.is_supplemental) {
              pushUniqueBlock(candidates.supplemental, blk);
            } else {
              pushUniqueBlock(candidates.primary, blk);
            }
            directlyMatchedIndices.add(i);
            if (h.ordinal_month !== null) {
              matchedOrdinals.add(h.ordinal_month);
            }
          }
        } else if (isNonCalendarRangeQuery && periodFrom !== null && periodTo !== null) {
          if (
            (rangesOverlap(
              h.explicit_period_from,
              h.explicit_period_to,
              periodFrom,
              periodTo
            ) ||
              labelMatchesQuery) &&
            ordinalOk
          ) {
            pushUniqueBlock(candidates.cross_month_explicit_overlap, blk);
            directlyMatchedIndices.add(i);
            if (h.ordinal_month !== null) {
              matchedOrdinals.add(h.ordinal_month);
            }
          }
        } else if (requestedMonth === null && periodFrom === null && ordinalMonth !== null) {
          if (h.ordinal_month === ordinalMonth) {
            if (h.is_supplemental) {
              pushUniqueBlock(candidates.supplemental, blk);
            } else {
              pushUniqueBlock(candidates.primary, blk);
            }
            directlyMatchedIndices.add(i);
          }
        }
      }
      continue;
    }

    // 1d. Yearless named month
    if (h.heading_kind === 'named_month_without_year') {
      var monthMatches = false;
      if (targetMonth !== null && h.calendar_month === targetMonth) {
        monthMatches = true;
      }
      if (
        periodFrom !== null &&
        periodTo !== null &&
        calendarMonthSpannedByYmRange(
          h.calendar_month,
          periodFrom.slice(0, 7),
          periodTo.slice(0, 7)
        )
      ) {
        monthMatches = true;
      }
      if (ordinalMonth !== null && h.ordinal_month === ordinalMonth) {
        monthMatches = true;
      }
      if (monthMatches && ordinalOk) {
        pushUniqueBlock(candidates.yearless, blk);
        directlyMatchedIndices.add(i);
        if (h.ordinal_month !== null) {
          matchedOrdinals.add(h.ordinal_month);
        }
      }
      continue;
    }

    // 1d-paired. Paired yearless (or partial single-year rollover) and paired-with-year named month headings
    if (h.heading_kind === 'paired_named_months_without_year') {
      var pairedMonths = Array.isArray(h.paired_calendar_months)
        ? h.paired_calendar_months
        : [];
      var pairedPartialHints = Array.isArray(h.syntactic_year_month_hints)
        ? h.syntactic_year_month_hints
        : [];
      var pairedMatches = false;

      for (var pmIdx = 0; pmIdx < pairedMonths.length; pmIdx += 1) {
        var pm = pairedMonths[pmIdx];
        var pmSuffix = '-' + pad2(pm);
        var explicitYmForPm = null;
        for (var phIdx = 0; phIdx < pairedPartialHints.length; phIdx += 1) {
          var ph = pairedPartialHints[phIdx];
          if (typeof ph === 'string' && ph.slice(4) === pmSuffix) {
            explicitYmForPm = ph;
            break;
          }
        }

        if (explicitYmForPm !== null) {
          if (requestedMonth !== null && requestedMonth === explicitYmForPm) {
            pairedMatches = true;
            break;
          }
          if (periodFrom !== null && periodTo !== null) {
            var pfYmExplicit = periodFrom.slice(0, 7);
            var ptYmExplicit = periodTo.slice(0, 7);
            if (
              explicitYmForPm >= pfYmExplicit &&
              explicitYmForPm <= ptYmExplicit
            ) {
              pairedMatches = true;
              break;
            }
          }
        } else {
          if (targetMonth !== null && pm === targetMonth) {
            pairedMatches = true;
            break;
          }
          if (periodFrom !== null && periodTo !== null) {
            var pfYmP = periodFrom.slice(0, 7);
            var ptYmP = periodTo.slice(0, 7);
            if (calendarMonthSpannedByYmRange(pm, pfYmP, ptYmP)) {
              pairedMatches = true;
              break;
            }
          }
        }
      }

      if (
        requestedMonth === null &&
        periodFrom === null &&
        ordinalMonth !== null &&
        ordinalOk
      ) {
        pairedMatches = true;
      }
      if (pairedMatches && ordinalOk) {
        pushUniqueBlock(candidates.yearless, blk);
        directlyMatchedIndices.add(i);
        if (h.ordinal_month !== null) {
          matchedOrdinals.add(h.ordinal_month);
        } else if (ordinalMonth !== null && hasObservedRowOrdinal) {
          matchedOrdinals.add(ordinalMonth);
        }
      }
      continue;
    }

    if (h.heading_kind === 'paired_named_months_with_year') {
      var pairedYrHints = Array.isArray(h.syntactic_year_month_hints)
        ? uniqueStrings(h.syntactic_year_month_hints)
        : [];

      var pairedYrMatches = false;
      if (
        requestedMonth !== null &&
        pairedYrHints.indexOf(requestedMonth) !== -1
      ) {
        pairedYrMatches = true;
      }
      if (periodFrom !== null && periodTo !== null) {
        var pfYmW = periodFrom.slice(0, 7);
        var ptYmW = periodTo.slice(0, 7);
        for (var wyIdx = 0; wyIdx < pairedYrHints.length; wyIdx += 1) {
          if (pairedYrHints[wyIdx] >= pfYmW && pairedYrHints[wyIdx] <= ptYmW) {
            pairedYrMatches = true;
            break;
          }
        }
      }
      if (
        requestedMonth === null &&
        periodFrom === null &&
        ordinalMonth !== null &&
        ordinalOk
      ) {
        pairedYrMatches = true;
      }
      if (pairedYrMatches && ordinalOk) {
        pushUniqueBlock(candidates.cross_month_explicit_overlap, blk);
        directlyMatchedIndices.add(i);
        if (h.ordinal_month !== null) {
          matchedOrdinals.add(h.ordinal_month);
        } else if (ordinalMonth !== null && hasObservedRowOrdinal) {
          matchedOrdinals.add(ordinalMonth);
        }
      }
      continue;
    }

    // 1e. Unanchored ordinal month ("1 месяц")
    if (h.heading_kind === 'ordinal_month_only') {
      if (ordinalMonth !== null) {
        if (h.ordinal_month === ordinalMonth) {
          pushUniqueBlock(candidates.unanchored_ordinal, blk);
          directlyMatchedIndices.add(i);
        }
      } else {
        var anchoredYms = ordinalAnchoredYmMap.get(h.ordinal_month);
        if (!anchoredYms || (requestedMonth !== null && anchoredYms.has(requestedMonth))) {
          pushUniqueBlock(candidates.unanchored_ordinal, blk);
          directlyMatchedIndices.add(i);
        }
      }
    }
  }

  // Pass 2: Numbered substreams matching matchedOrdinals (or unanchored if not tied elsewhere)
  for (var sIdx = 0; sIdx < blocks.length; sIdx += 1) {
    var sBlk = blocks[sIdx];
    var sh = sBlk.heading;
    if (sh && sh.heading_kind === 'substream_numbered') {
      if (matchedOrdinals.has(sh.ordinal_month)) {
        pushUniqueBlock(candidates.substream, sBlk);
        directlyMatchedIndices.add(sIdx);
      } else if (ordinalMonth === null) {
        var linkedYms = ordinalAnchoredYmMap.get(sh.ordinal_month);
        if (!linkedYms || linkedYms.size === 0) {
          pushUniqueBlock(candidates.unanchored_ordinal, sBlk);
          directlyMatchedIndices.add(sIdx);
        }
      }
    }
  }

  // Pass 3: Contiguous trailing unnumbered substream & unrecognized styled sub-banner neighbors
  var sortedMatchedIdx = Array.from(directlyMatchedIndices).sort(function (a, b) {
    return a - b;
  });

  for (var p = 0; p < sortedMatchedIdx.length; p += 1) {
    var cursor = sortedMatchedIdx[p] + 1;
    while (cursor < blocks.length) {
      var nextBlk = blocks[cursor];
      if (nextBlk.heading && nextBlk.heading.heading_kind === 'substream_unnumbered') {
        pushUniqueBlock(candidates.unnumbered_substream_neighbors, nextBlk);
        cursor += 1;
      } else if (nextBlk.block_kind === 'unrecognized_styled_banner') {
        pushUniqueBlock(candidates.styled_subbanner_neighbors, nextBlk);
        cursor += 1;
      } else {
        break;
      }
    }
  }

  // If no directly matched block anchored neighbors, still surface unnumbered/styled blocks whose observed task dates touch requestedMonth
  if (directlyMatchedIndices.size === 0 && requestedMonth !== null) {
    for (var u = 0; u < blocks.length; u += 1) {
      var uBlk = blocks[u];
      if (uBlk.observed_year_months.indexOf(requestedMonth) !== -1) {
        if (uBlk.heading && uBlk.heading.heading_kind === 'substream_unnumbered') {
          pushUniqueBlock(candidates.unnumbered_substream_neighbors, uBlk);
        } else if (uBlk.block_kind === 'unrecognized_styled_banner') {
          pushUniqueBlock(candidates.styled_subbanner_neighbors, uBlk);
        }
      }
    }
  }

  // Collect all candidate blocks for POLICY-01..03 citation & diagnostics
  var allCandidateBlocks = [].concat(
    candidates.primary,
    candidates.supplemental,
    candidates.substream,
    candidates.unnumbered_substream_neighbors,
    candidates.styled_subbanner_neighbors,
    candidates.yearless,
    candidates.unanchored_ordinal,
    candidates.cross_month_explicit_overlap,
    candidates.invalid_date_headings
  );

  if (candidates.cross_month_explicit_overlap.length > 0) {
    unresolvedDecisions.push('POLICY-01');
    diagnostics.push({ code: 'CROSS_MONTH_OR_NON_CALENDAR_OVERLAP_PENDING_DEC_OPEN_01' });
  }

  if (
    candidates.primary.length > 1 ||
    candidates.supplemental.length > 0 ||
    candidates.substream.length > 0 ||
    candidates.unnumbered_substream_neighbors.length > 0 ||
    candidates.styled_subbanner_neighbors.length > 0
  ) {
    unresolvedDecisions.push('POLICY-02');
    diagnostics.push({ code: 'MULTI_BLOCK_AGGREGATION_PENDING_DEC_OPEN_02' });
  }

  if (candidates.yearless.length > 0) {
    unresolvedDecisions.push('POLICY-02');
    diagnostics.push({ code: 'YEARLESS_HEADING_CANNOT_AUTO_RESOLVE' });
  }

  if (candidates.unanchored_ordinal.length > 0) {
    unresolvedDecisions.push('POLICY-02');
    diagnostics.push({ code: 'UNANCHORED_ORDINAL_HEADING_PENDING_COOPERATION_START' });
  }

  if (candidates.invalid_date_headings.length > 0) {
    diagnostics.push({ code: 'INVALID_DATE_HEADING_CANDIDATE_PRESENT' });
  }

  var hasMismatchedHeadingCandidate = false;
  var hasStyleBoundaryUncertainty = false;
  for (var cIdx = 0; cIdx < allCandidateBlocks.length; cIdx += 1) {
    var cb = allCandidateBlocks[cIdx];
    var cbPairedMonths =
      cb.heading && Array.isArray(cb.heading.paired_calendar_months)
        ? cb.heading.paired_calendar_months
        : Array.isArray(cb.paired_calendar_months)
          ? cb.paired_calendar_months
          : null;
    if (cbPairedMonths !== null) {
      unresolvedDecisions.push('POLICY-02');
      diagnostics.push({
        code: 'PAIRED_MONTH_HEADING_CANNOT_AUTO_RESOLVE',
        banner_row_number: cb.banner_row_number,
        paired_calendar_months: cbPairedMonths.slice(),
      });
    }
    if (
      cb.heading &&
      cb.heading.ambiguity_codes.indexOf('HEADING_LABEL_DATE_RANGE_MISMATCH') !== -1
    ) {
      hasMismatchedHeadingCandidate = true;
      unresolvedDecisions.push('POLICY-02');
      diagnostics.push({
        code: 'HEADING_LABEL_DATE_RANGE_MISMATCH_PENDING_DEC_OPEN_02',
        banner_row_number: cb.banner_row_number,
      });
    }
    var cbHasStyleUncertainty =
      cb.style_boundary_uncertainty === true ||
      (Array.isArray(cb.ambiguity_codes) &&
        (cb.ambiguity_codes.indexOf('MISSING_STYLE_METADATA_VALUES_ONLY') !== -1 ||
          cb.ambiguity_codes.indexOf(
            'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER'
          ) !== -1 ||
          cb.ambiguity_codes.indexOf(
            'TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE'
          ) !== -1)) ||
      (partitionResult.format_metadata_available === false &&
        Array.isArray(cb.content_rows) &&
        cb.content_rows.some(function (r) {
          return r && r.row_role === 'in_block_subheading_or_note';
        }));
    if (cbHasStyleUncertainty) {
      hasStyleBoundaryUncertainty = true;
      unresolvedDecisions.push('POLICY-02');
      var unverifiedRows = Array.isArray(cb.unverified_a_only_row_numbers)
        ? cb.unverified_a_only_row_numbers.slice()
        : [];
      diagnostics.push({
        code: 'MISSING_STYLE_METADATA_VALUES_ONLY',
        banner_row_number: cb.banner_row_number,
      });
      diagnostics.push({
        code: 'MISSING_STYLE_METADATA_POSSIBLE_CONCEALED_BANNER',
        banner_row_number: cb.banner_row_number,
        unverified_a_only_row_numbers: unverifiedRows,
      });
      if (
        Array.isArray(cb.ambiguity_codes) &&
        cb.ambiguity_codes.indexOf(
          'TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE'
        ) !== -1
      ) {
        diagnostics.push({
          code: 'TERMINATED_BY_UNVERIFIED_BARE_MONTH_IN_VALUES_ONLY_MODE',
          banner_row_number: cb.banner_row_number,
          unverified_a_only_row_numbers: unverifiedRows,
        });
      }
    }
    if (cb.cross_month_row_numbers.length > 0 || cb.row_anomalies.length > 0) {
      unresolvedDecisions.push('POLICY-03');
      diagnostics.push({
        code: 'CANDIDATE_BLOCK_HAS_ROW_DATE_ANOMALIES_OR_CROSS_MONTH_TASKS',
        banner_row_number: cb.banner_row_number,
      });
    }
  }

  unresolvedDecisions = uniqueStrings(unresolvedDecisions);

  var competingNonPrimaryCount =
    candidates.supplemental.length +
    candidates.substream.length +
    candidates.unnumbered_substream_neighbors.length +
    candidates.styled_subbanner_neighbors.length +
    candidates.yearless.length +
    candidates.unanchored_ordinal.length +
    candidates.cross_month_explicit_overlap.length +
    candidates.invalid_date_headings.length;

  // Resolution state determination
  if (allCandidateBlocks.length === 0) {
    diagnostics.push({ code: 'NO_MATCHING_PERIOD_CANDIDATES' });
    return {
      status: 'ok',
      query_errors: [],
      resolution_state: 'no_matching_candidates',
      candidate_error_code: 'TASK_PERIOD_NOT_FOUND',
      selected_block: null,
      candidates: candidates,
      unresolved_decisions: unresolvedDecisions,
      diagnostics: diagnostics,
    };
  }

  if (
    candidates.primary.length === 1 &&
    competingNonPrimaryCount === 0 &&
    !isNonCalendarRangeQuery &&
    !hasMismatchedHeadingCandidate &&
    !hasStyleBoundaryUncertainty
  ) {
    return {
      status: 'ok',
      query_errors: [],
      resolution_state: 'single_unambiguous_candidate',
      candidate_error_code: null,
      selected_block: candidates.primary[0],
      candidates: candidates,
      unresolved_decisions: unresolvedDecisions,
      diagnostics: diagnostics,
    };
  }

  var onlyMissingAnchors =
    candidates.primary.length === 0 &&
    candidates.supplemental.length === 0 &&
    candidates.substream.length === 0 &&
    candidates.unnumbered_substream_neighbors.length === 0 &&
    candidates.styled_subbanner_neighbors.length === 0 &&
    candidates.cross_month_explicit_overlap.length === 0 &&
    candidates.invalid_date_headings.length === 0 &&
    !hasStyleBoundaryUncertainty &&
    (candidates.yearless.length > 0 || candidates.unanchored_ordinal.length > 0);

  if (onlyMissingAnchors) {
    return {
      status: 'ok',
      query_errors: [],
      resolution_state: 'unresolved_missing_anchor',
      candidate_error_code: 'TASK_PERIOD_AMBIGUOUS',
      selected_block: null,
      candidates: candidates,
      unresolved_decisions: unresolvedDecisions,
      diagnostics: diagnostics,
    };
  }

  return {
    status: 'ok',
    query_errors: [],
    resolution_state: 'ambiguous_multiple_blocks_pending_policy',
    candidate_error_code: 'TASK_PERIOD_AMBIGUOUS',
    selected_block: null,
    candidates: candidates,
    unresolved_decisions: unresolvedDecisions,
    diagnostics: diagnostics,
  };
}

if (typeof exports === 'object' && exports !== null) {
  exports.TRACKER_RECOGNITION_VERSION = TRACKER_RECOGNITION_VERSION;
  exports.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION =
    TRACKER_REAL_SCHEMA_CANDIDATE_VERSION;
  exports.OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE =
    OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE;
  exports.validateExplicitCalendarDate = validateExplicitCalendarDate;
  exports.classifyTrackerSheetFormat = classifyTrackerSheetFormat;
  exports.resolveTrackerColumnSchema = resolveTrackerColumnSchema;
  exports.recognizeTrackerHeading = recognizeTrackerHeading;
  exports.partitionTrackerSheet = partitionTrackerSheet;
  exports.inspectPeriodCandidates = inspectPeriodCandidates;
}

if (typeof module === 'object' && module !== null) {
  module.exports = {
    TRACKER_RECOGNITION_VERSION: TRACKER_RECOGNITION_VERSION,
    TRACKER_REAL_SCHEMA_CANDIDATE_VERSION:
      TRACKER_REAL_SCHEMA_CANDIDATE_VERSION,
    OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE:
      OCT9_DIAGNOSTIC_PLAN_HEADER_REGEX_SOURCE,
    validateExplicitCalendarDate: validateExplicitCalendarDate,
    classifyTrackerSheetFormat: classifyTrackerSheetFormat,
    resolveTrackerColumnSchema: resolveTrackerColumnSchema,
    recognizeTrackerHeading: recognizeTrackerHeading,
    partitionTrackerSheet: partitionTrackerSheet,
    inspectPeriodCandidates: inspectPeriodCandidates,
  };
}
