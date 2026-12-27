#!/usr/bin/env node
// Tasks normalization Code-node bundle generator and isolated test-workflow helper.
//
// Modes:
//   --bundle-only                 regenerate the tracked tasks-normalize Code-node bundle
//   --check                       fail (exit 1) when the tracked bundle is stale
//   --recognizer <file> --adapter <file> --bundle <file>   source/bundle path overrides

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(__filename), '../..');

export const BUILDER_VERSION = '1.0.0-tasks-bundle-builder';
export const BUNDLE_FORMAT_VERSION = 'tasks-normalize-bundle/1';
export const DEFAULT_RECOGNIZER_PATH = 'src/tracker/tracker-recognition.js';
export const DEFAULT_ADAPTER_PATH = 'src/n8n/tasks-adapter.js';
export const DEFAULT_BUNDLE_PATH = 'src/n8n/generated/tasks-normalize.bundle.js';
export const DEFAULT_CASES_PATH = 'fixtures/n8n/tasks-adapter-cases.json';

export const TARGET_NODE_NAME = 'Tasks | Нормализовать и сгруппировать';
export const CONTEXT_NODE_NAME = 'Tasks | Определить формат';
export const ASSERTION_NODE_NAME = 'Tasks | Assertions';
export const SIDECAR_FIELD = '_tasks_recognition_evidence';

export const TEST_WORKFLOW_ID_PREFIX = 'TASKST';
export const ALLOWED_TEST_NODE_TYPES = Object.freeze({
  'n8n-nodes-base.manualTrigger': 1,
  'n8n-nodes-base.code': 2,
  'n8n-nodes-base.if': 2.2,
});

// Tokens that must never appear in the generated tasks-normalize Code body.
export const FORBIDDEN_BUNDLE_PATTERNS = Object.freeze([
  { name: 'require_call', re: /\brequire\s*\(/ },
  { name: 'dynamic_import', re: /\bimport\s*\(/ },
  { name: 'static_import', re: /^\s*import\s[\s\S]*?\bfrom\b/m },
  { name: 'export_statement', re: /^\s*export\s/m },
  { name: 'eval_call', re: /\beval\s*\(/ },
  { name: 'new_function', re: /\bnew\s+Function\b/ },
  { name: 'function_constructor_call', re: /(^|[^.\w$])Function\s*\(/ },
  { name: 'vm_access', re: /\bvm\s*\./ },
  { name: 'process_access', re: /\bprocess\s*[.[]/ },
  { name: 'fs_access', re: /\bfs\s*\./ },
  { name: 'buffer_access', re: /\bBuffer\b/ },
  { name: 'child_process', re: /child_process/ },
  { name: 'fetch_call', re: /\bfetch\s*\(/ },
  { name: 'n8n_http_helpers', re: /\bhelpers\s*\.\s*(httpRequest|request)/ },
]);

// Tokens that must never appear in any Code node of an isolated test workflow.
export const FORBIDDEN_TEST_CODE_PATTERNS = Object.freeze([
  { name: 'require_call', re: /\brequire\s*\(/ },
  { name: 'dynamic_import', re: /\bimport\s*\(/ },
  { name: 'eval_call', re: /\beval\s*\(/ },
  { name: 'new_function', re: /\bnew\s+Function\b/ },
  { name: 'process_access', re: /\bprocess\s*[.[]/ },
  { name: 'fetch_call', re: /\bfetch\s*\(/ },
  { name: 'xml_http_request', re: /XMLHttpRequest/ },
  { name: 'n8n_helpers', re: /\bthis\s*\.\s*helpers\b|\bhelpers\s*\.\s*(httpRequest|request)/ },
  { name: 'env_access', re: /\$env\b/ },
]);

const FORBIDDEN_TEST_NODE_TYPE_FRAGMENTS = Object.freeze([
  'httpRequest', 'googleDrive', 'googleSheets', 'googleDocs', 'webhook', 'respondToWebhook',
  'executeWorkflow', 'langchain', 'openAi', 'dataTable', 'scheduleTrigger', 'cron',
]);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function readText(p) {
  return fs.readFileSync(p, 'utf8');
}

function resolveRepoPath(p) {
  return path.isAbsolute(p) ? p : path.join(REPO_ROOT, p);
}

function toPosixRelative(p) {
  const abs = resolveRepoPath(p);
  const rel = path.relative(REPO_ROOT, abs);
  return (rel.startsWith('..') ? abs : rel).split(path.sep).join('/');
}

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function stableStringify(value) {
  return JSON.stringify(value);
}

export function extractStringConstant(source, name) {
  const re = new RegExp('(?:var|let|const)\\s+' + name + "\\s*=\\s*'([^'\\n]*)'");
  const m = source.match(re);
  return m ? m[1] : null;
}

export function scanForbidden(text, patterns) {
  const hits = [];
  for (const { name, re } of patterns) {
    if (re.test(text)) hits.push(name);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 1. Bundle generation
// ---------------------------------------------------------------------------

function factoryFor(constName, source) {
  // The inner function receives module/exports as parameters so that the module's own
  // leading 'use strict' directive stays a real directive prologue (strict semantics are
  // identical to CommonJS loading). The source text is embedded verbatim.
  return [
    `const ${constName} = (function () {`,
    '  var module = { exports: {} };',
    '  var exports = module.exports;',
    '  return (function (module, exports) {',
    source,
    ';',
    '    return module.exports;',
    '  })(module, exports);',
    '})();',
  ].join('\n');
}

export function buildBundle({
  recognizerSource,
  adapterSource,
  recognizerPath = DEFAULT_RECOGNIZER_PATH,
  adapterPath = DEFAULT_ADAPTER_PATH,
}) {
  if (typeof recognizerSource !== 'string' || !recognizerSource) {
    throw new Error('buildBundle: recognizer source is empty');
  }
  if (typeof adapterSource !== 'string' || !adapterSource) {
    throw new Error('buildBundle: adapter source is empty');
  }
  const recognizerSha = sha256(recognizerSource);
  const adapterSha = sha256(adapterSource);
  const versions = {
    TRACKER_RECOGNITION_VERSION: extractStringConstant(recognizerSource, 'TRACKER_RECOGNITION_VERSION'),
    TRACKER_REAL_SCHEMA_CANDIDATE_VERSION: extractStringConstant(
      recognizerSource,
      'TRACKER_REAL_SCHEMA_CANDIDATE_VERSION'
    ),
    TASKS_ADAPTER_VERSION: extractStringConstant(adapterSource, 'TASKS_ADAPTER_VERSION'),
    TASKS_SIDECAR_SCHEMA_VERSION: extractStringConstant(adapterSource, 'TASKS_SIDECAR_SCHEMA_VERSION'),
  };
  for (const [k, v] of Object.entries(versions)) {
    if (!v) throw new Error(`buildBundle: could not find version constant ${k}`);
  }
  for (const [label, src] of [['recognizer', recognizerSource], ['adapter', adapterSource]]) {
    const hits = scanForbidden(src, FORBIDDEN_BUNDLE_PATTERNS);
    if (hits.length) throw new Error(`buildBundle: ${label} source contains forbidden tokens: ${hits.join(', ')}`);
  }

  const header = [
    '// GENERATED FILE - DO NOT EDIT BY HAND.',
    `// Code-node bundle for "${TARGET_NODE_NAME}" (n8n-nodes-base.code v2).`,
    `// bundle_format: ${BUNDLE_FORMAT_VERSION}; builder: ${BUILDER_VERSION}`,
    `// recognizer: ${recognizerPath} sha256=${recognizerSha}`,
    `//   TRACKER_RECOGNITION_VERSION=${versions.TRACKER_RECOGNITION_VERSION} TRACKER_REAL_SCHEMA_CANDIDATE_VERSION=${versions.TRACKER_REAL_SCHEMA_CANDIDATE_VERSION}`,
    `// adapter: ${adapterPath} sha256=${adapterSha}`,
    `//   TASKS_ADAPTER_VERSION=${versions.TASKS_ADAPTER_VERSION} TASKS_SIDECAR_SCHEMA_VERSION=${versions.TASKS_SIDECAR_SCHEMA_VERSION}`,
    '// Regenerate: node tools/n8n/build-tasks-candidate.mjs --bundle-only   Verify: --check',
    '// Static lexical packaging: each module runs in its own function scope with local',
    '// module/exports objects. The body uses only $input and $() from the n8n Code node.',
  ].join('\n');

  const wrapper = [
    `// n8n Code-node boundary: Sheets values response item + "${CONTEXT_NODE_NAME}" context.`,
    'const response = $input.first().json;',
    `const ctx = $('${CONTEXT_NODE_NAME}').first().json;`,
    'return __tasksAdapter.runTasksNormalize(response, ctx, __trackerRecognizer, {});',
  ].join('\n');

  const code = [
    header,
    '',
    factoryFor('__trackerRecognizer', recognizerSource),
    '',
    factoryFor('__tasksAdapter', adapterSource),
    '',
    wrapper,
    '',
  ].join('\n');

  const forbidden = scanForbidden(code, FORBIDDEN_BUNDLE_PATTERNS);
  if (forbidden.length) throw new Error(`buildBundle: bundle contains forbidden tokens: ${forbidden.join(', ')}`);

  return {
    code,
    manifest: {
      bundle_format: BUNDLE_FORMAT_VERSION,
      builder_version: BUILDER_VERSION,
      bundle_sha256: sha256(code),
      bundle_bytes: Buffer.byteLength(code, 'utf8'),
      recognizer: { path: recognizerPath, sha256: recognizerSha, bytes: Buffer.byteLength(recognizerSource, 'utf8') },
      adapter: { path: adapterPath, sha256: adapterSha, bytes: Buffer.byteLength(adapterSource, 'utf8') },
      versions,
      forbidden_token_hits: forbidden,
    },
  };
}

export function buildBundleFromFiles({
  recognizerPath = DEFAULT_RECOGNIZER_PATH,
  adapterPath = DEFAULT_ADAPTER_PATH,
} = {}) {
  return buildBundle({
    recognizerSource: readText(resolveRepoPath(recognizerPath)),
    adapterSource: readText(resolveRepoPath(adapterPath)),
    recognizerPath: toPosixRelative(recognizerPath),
    adapterPath: toPosixRelative(adapterPath),
  });
}

// ---------------------------------------------------------------------------
// 2. Isolated synthetic test workflows
// ---------------------------------------------------------------------------

// Real nodes copied byte-identically from the supplied baseline.
export const REAL_NODE_COPIES = Object.freeze([
  { name: 'Final Tasks | Positions не указаны', type: 'n8n-nodes-base.code', required: true },
  { name: 'Final Tasks | Traffic не указан', type: 'n8n-nodes-base.code', required: true },
  { name: 'All | Есть таблица Tasks?', type: 'n8n-nodes-base.if', required: true },
  { name: 'Tasks | Формат готов?', type: 'n8n-nodes-base.if', required: true },
  { name: 'Tasks | Запускать AI?', type: 'n8n-nodes-base.if', required: true },
  { name: 'Tasks | Данные готовы?', type: 'n8n-nodes-base.if', required: true },
  { name: 'Tasks | Внутренний контекст?', type: 'n8n-nodes-base.if', required: true },
  { name: 'Tasks | Финализировать контекст', type: 'n8n-nodes-base.code', required: true },
  { name: 'Tasks | Финализировать ошибку', type: 'n8n-nodes-base.code', required: true },
  { name: 'Подготовить ответ пользователю 5', type: 'n8n-nodes-base.code', required: true },
  { name: 'Async | Финальный контекст', type: 'n8n-nodes-base.code', required: false },
  { name: 'All | Tasks не указаны', type: 'n8n-nodes-base.code', required: true },
  { name: 'All | Собрать report_context', type: 'n8n-nodes-base.code', required: true },
]);

const N = Object.freeze({
  trigger: 'Manual Trigger',
  normalizedInput: 'Нормализовать вход',
  baseValidation: 'Валидировать базовый вход',
  parentBase: 'All | Подготовить запуск',
  positionsPlaceholder: 'Final Tasks | Positions не указаны',
  positionsStandIn: 'All | Запустить Positions',
  trafficPlaceholder: 'Final Tasks | Traffic не указан',
  hasTasks: 'All | Есть таблица Tasks?',
  context092: CONTEXT_NODE_NAME,
  formatReady: 'Tasks | Формат готов?',
  read094: 'Tasks | Прочитать данные',
  normalize095: TARGET_NODE_NAME,
  runAi: 'Tasks | Запускать AI?',
  dataReady: 'Tasks | Данные готовы?',
  internal: 'Tasks | Внутренний контекст?',
  finalize214: 'Tasks | Финализировать контекст',
  finalizeError104: 'Tasks | Финализировать ошибку',
  response105: 'Подготовить ответ пользователю 5',
  asyncFinal: 'Async | Финальный контекст',
  runTasks: 'All | Запустить Tasks',
  tasksSkipped180: 'All | Tasks не указаны',
  parent148: 'All | Собрать report_context',
  assertions: ASSERTION_NODE_NAME,
});
export const TEST_NODE_NAMES = N;

function letterRange(count) {
  return 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, count).split('');
}

function cellToFormatted(v) {
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : String(v);
}

function trimTrailingEmpty(row) {
  let end = row.length;
  while (end > 0 && row[end - 1] === '') end--;
  return row.slice(0, end);
}

export function convertReferenceRows(rows, taskFormat) {
  const width = taskFormat === 'tracker' ? 11 : 10; // A..K for Трекер, A..J for П
  const letters = letterRange(width);
  return rows.map((row) => {
    let cells;
    if (Array.isArray(row)) {
      cells = row.slice(0, width).map(cellToFormatted);
    } else if (row && typeof row === 'object' && row.cells && typeof row.cells === 'object') {
      cells = letters.map((l) => cellToFormatted(row.cells[l]));
    } else {
      throw new Error('convertReferenceRows: unsupported row shape');
    }
    return trimTrailingEmpty(cells);
  });
}

function resolveCaseResponse(c, repoRoot) {
  if (c.source_fixture_ref) {
    const ref = c.source_fixture_ref;
    const pack = JSON.parse(readText(path.join(repoRoot, ref.file)));
    const found = (pack.cases || []).find((x) => x.case_id === ref.case_id);
    if (!found) throw new Error(`case ${c.case_id}: reference ${ref.file}#${ref.case_id} not found`);
    const rows = found.sheet_input && found.sheet_input.rows;
    if (!Array.isArray(rows)) throw new Error(`case ${c.case_id}: reference has no sheet_input.rows`);
    const fmt = (c.node092_context && c.node092_context.task_format) || 'plan';
    let values = convertReferenceRows(rows, fmt);
    if (c.overlay && Array.isArray(c.overlay.set_column_K)) {
      values = values.map((r) => r.slice());
      for (const { row_number: rn, value } of c.overlay.set_column_K) {
        const row = values[rn - 1];
        if (!row) throw new Error(`case ${c.case_id}: overlay row ${rn} out of range`);
        while (row.length < 11) row.push('');
        row[10] = cellToFormatted(value);
      }
    }
    return {
      response: { range: 'SYNTHETIC!A1:K', majorDimension: 'ROWS', values },
      response_origin: { kind: 'tracked_reference_fixture', file: ref.file, case_id: ref.case_id, rows: values.length },
      // Independent fixture observations, never adapter-generated expected output.
      reference: {
        row_accounting: found.expected_row_accounting || null,
        observations: found.expected_observations || null,
        // Values-only input cannot retain a style-only banner. The named plan
        // boundaries below are explicitly catalogued in the tracked fixture.
        plan_boundaries: ref.case_id === 'RC-01'
          ? JSON.parse(readText(path.join(repoRoot, 'fixtures/tracker/plan-sheet-structural-cases.json')))
              .categories.a_regular_named_month_headings_and_banner_catalog.all_22_section_banners
              .filter((b) => b.banner_shape_kind !== 'colored_bold_subbanner_non_plan_prefix')
              .map((b) => ({ row_number: b.row_number, shape: b.banner_shape_kind }))
          : null,
      },
    };
  }
  if (c.node094_response === undefined || c.node094_response === null) {
    return { response: null, response_origin: { kind: 'absent' } };
  }
  // The fixture response is the literal HTTP item json seen by tasks-normalize (no unwrapping).
  return { response: jsonClone(c.node094_response), response_origin: { kind: 'inline' } };
}

function expectedSubset(expected) {
  const e = expected || {};
  const out = {};
  for (const k of ['status', 'error_code', 'tasks_ready', 'warnings_min_count', 'outcome_kind', 'reason_code_hint', 'path', 'sidecar', 'parent148_required_fields']) {
    if (Object.prototype.hasOwnProperty.call(e, k)) out[k] = e[k];
  }
  if (Array.isArray(e.warnings_substrings)) out.warnings_substrings = e.warnings_substrings.filter((s) => typeof s === 'string');
  const numericOnly = (obj) => {
    const res = {};
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) if (typeof v === 'number') res[k] = v;
    }
    return res;
  };
  if (e.counts) out.counts = numericOnly(e.counts);
  if (e.ledger_counts) out.ledger_counts = numericOnly(e.ledger_counts);
  if (e.metrics) out.metrics = numericOnly(e.metrics);
  // Expectations outside the supported engine subset remain explicitly visible.
  // They are covered by source-bound/unit lanes, not silently claimed by this lane.
  out.unsupported_expectations = Object.keys(e).filter((k) => ![
    ...Object.keys(out), 'warnings_substrings', 'privacy_canaries',
    'privacy_canaries_absent_in_public_fields', 'values_only_note',
  ].includes(k));
  for (const field of ['counts', 'ledger_counts']) {
    for (const k of Object.keys(e[field] || {})) {
      if (typeof e[field][k] !== 'number') out.unsupported_expectations.push(field + '.' + k);
    }
  }
  return out;
}

export function expandWorkflowCases(pack, repoRoot = REPO_ROOT) {
  const included = [];
  const excluded = [];
  for (const c of pack.cases || []) {
    if (c.options && typeof c.options === 'object' && Object.keys(c.options).length > 0) {
      excluded.push({
        case_id: c.case_id,
        reason: 'requires adapter options; the production tasks-normalize wrapper always passes {} (adapter unit lane only)',
      });
      continue;
    }
    const { response, response_origin, reference } = resolveCaseResponse(c, repoRoot);
    const base = {
      case_id: c.case_id,
      variant_id: null,
      title: c.title || '',
      context: jsonClone(c.node092_context || {}),
      response,
      response_origin,
      reference: reference || null,
      parent_base: c.parent_base ? jsonClone(c.parent_base) : null,
      expected: expectedSubset(c.expected),
      canaries: Array.isArray(c.expected && c.expected.privacy_canaries)
        ? c.expected.privacy_canaries.slice()
        : Array.isArray(pack.privacy_canaries) && c.expected && c.expected.privacy_canaries_absent_in_public_fields
          ? pack.privacy_canaries.slice()
          : [],
    };
    included.push(base);
    for (const v of Array.isArray(c.variants) ? c.variants : []) {
      if (!v || !v.variant_id) continue;
      const variant = jsonClone(base);
      variant.variant_id = v.variant_id;
      if (Array.isArray(v.header_row) && variant.response && Array.isArray(variant.response.values)) {
        variant.response.values[0] = v.header_row.map(cellToFormatted);
        variant.response_origin = { ...variant.response_origin, variant: v.variant_id, header_row_replaced: true };
      }
      included.push(variant);
    }
  }
  return { included, excluded };
}

function codeNode(name, jsCode) {
  return { name, type: 'n8n-nodes-base.code', typeVersion: 2, parameters: { jsCode } };
}

function literal(value) {
  return JSON.stringify(value, null, 2);
}

function stubReturn(comment, value) {
  return `// ${comment}\nreturn [{ json: ${literal(value)} }];\n`;
}

export function buildAssertionCode(caseSpec) {
  const spec = {
    case_id: caseSpec.case_id,
    variant_id: caseSpec.variant_id,
    selected: caseSpec.selected,
    expected: caseSpec.expected,
    canaries: caseSpec.canaries,
    context: caseSpec.context,
    reference: caseSpec.reference,
  };
  return `// Isolated Tasks test assertions (synthetic). Emits a concise summary without task prose or links.
const CASE = ${literal(spec)};
const SIDECAR = '${SIDECAR_FIELD}';

function nodeJson(name) {
  try {
    const proxy = $(name);
    if (proxy && proxy.isExecuted === false) return null;
    const item = proxy.first();
    return item && item.json && typeof item.json === 'object' ? item.json : null;
  } catch (error) {
    return null;
  }
}
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function safeId(v) {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : '[non-identifier omitted]';
}
function numbersOnly(obj) {
  const out = {};
  if (isObj(obj)) for (const k of Object.keys(obj)) if (typeof obj[k] === 'number') out[k] = obj[k];
  return out;
}
function jsonStable(v) {
  try { const s = JSON.stringify(v); return JSON.stringify(JSON.parse(s)) === s; } catch (e) { return false; }
}
function same(a, b) { return a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b); }
function has(v, k) { return isObj(v) && Object.prototype.hasOwnProperty.call(v, k); }
function colLetter(i) {
  let n = i + 1, s = '';
  while (n > 0) { n--; s = String.fromCharCode(65 + n % 26) + s; n = Math.floor(n / 26); }
  return s;
}
function empty(v) { return v === null || v === undefined || (typeof v === 'string' && v.trim() === ''); }
function sourceCell(row, column) {
  if (!Array.isArray(row) || typeof column !== 'string' || !/^[A-Z]+$/.test(column)) return '';
  const index = [...column].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  return String(row[index] == null ? '' : row[index]).replace(/\\s+/g, ' ').trim();
}
function taskFieldsPresent(t) {
  return isObj(t) && ['task', 'link', 'parent_task', 'is_parent', 'source_format', 'source_order',
    'statuses', 'dates', 'executor', 'comment', 'waiting_reasons'].every((k) => has(t, k)) &&
    ['task', 'file', 'review', 'delivery', 'implementation'].every((k) => has(t.statuses, k)) &&
    ['start', 'end', 'approval', 'delivery', 'implementation', 'done'].every((k) => has(t.dates, k));
}

const n092 = nodeJson(${JSON.stringify(N.context092)});
const n094 = nodeJson(${JSON.stringify(N.read094)});
const n095 = nodeJson(${JSON.stringify(N.normalize095)});
const n214 = nodeJson(${JSON.stringify(N.finalize214)});
const n104 = nodeJson(${JSON.stringify(N.finalizeError104)});
const n105 = nodeJson(${JSON.stringify(N.response105)});
const n180 = nodeJson(${JSON.stringify(N.tasksSkipped180)});
const n148 = nodeJson(${JSON.stringify(N.parent148)});

const checks = [];
const advisory = [];
function check(name, ok) { checks.push({ name, ok: ok === true }); }

const E = CASE.expected || {};
const selected = CASE.selected === true;
const metadataError = E.path === 'metadata_error';
const finalModule = selected ? n105 : n180;
const status = finalModule ? finalModule.status : null;
const errorCode = finalModule ? (finalModule.error_code === undefined ? null : finalModule.error_code) : undefined;
const tasksReady = n095 ? n095.tasks_ready === true : false;
const sidecar95 = n095 && isObj(n095[SIDECAR]) ? n095[SIDECAR] : null;
const isError95 = Boolean(n095 && n095.status === 'error');
const finalizer = metadataError || isError95 ? n104 : n214;
const values = n094 && Array.isArray(n094.values) ? n094.values : null;
const ledger = sidecar95 && isObj(sidecar95.raw_ledger) ? sidecar95.raw_ledger : null;
const decision = sidecar95 && (isObj(sidecar95.compatibility_decision) ? sidecar95.compatibility_decision : (isObj(sidecar95.decision) ? sidecar95.decision : null));
const partition = sidecar95 && isObj(sidecar95.partition) ? sidecar95.partition : null;
const blocks = partition && Array.isArray(partition.blocks) ? partition.blocks : null;
const acc = partition && isObj(partition.row_accounting) ? partition.row_accounting : null;

function absoluteSelection(lane, period, marker) {
  if (lane === 'automatic_named_plan') {
    const selection = sidecar95.automatic_plan_selection && sidecar95.automatic_plan_selection[period];
    if (!isObj(selection)) return null;
    if (selection.status !== 'ok') return period === 'next' && marker === null &&
      ['not_found', 'unresolved'].includes(selection.status) ? { entries: [], omitted: [] } : null;
    if (!Array.isArray(selection.selected_blocks) || !Array.isArray(selection.unresolved_row_numbers) ||
        !selection.selected_blocks.every(isObj) || marker !== selection.primary_banner_row_number ||
        !selection.selected_blocks.some((b) => b.banner_row_number === marker)) return null;
    return { entries: selection.selected_blocks, omitted: selection.unresolved_row_numbers };
  }
  if (lane === 'source_evidenced_tracker') {
    const selection = sidecar95.automatic_tracker_selection && sidecar95.automatic_tracker_selection[period];
    if (!isObj(selection) || selection.marker_row_number !== marker) return null;
    if (selection.status !== 'ok') return period === 'next' && marker === null &&
      ['not_found', 'unresolved'].includes(selection.status) ? { entries: [], omitted: [] } : null;
    if (!Array.isArray(selection.candidate_banner_rows) || !selection.candidate_banner_rows.includes(marker)) return null;
    return { entries: [{ banner_row_number: marker }], omitted: [] };
  }
  if (lane === 'operator_block_selection') {
    const selection = sidecar95.operator_block_selection;
    if (!isObj(selection) || !Array.isArray(selection[period]) || !selection[period].every(isObj) ||
        !Array.isArray(selection.skipped_note_rows)) return null;
    return { entries: selection[period].map((b) => ({ banner_row_number: b.row })), omitted: selection.skipped_note_rows };
  }
  const selection = sidecar95.explicit_resolution;
  if (!isObj(selection) || !Array.isArray(selection.selected_blocks) || !selection.selected_blocks.every(isObj) ||
      !Array.isArray(selection.row_decisions) || !selection.row_decisions.every(isObj)) return null;
  return {
    entries: selection.selected_blocks.filter((b) => b.period === period),
    omitted: [],
    decisions: selection.row_decisions.filter((row) => row.period === period),
  };
}

function namedPlanBlockMatchesSelection(block, entry, primary, period) {
  const requested = CASE.context.requested_month;
  if (!isObj(block.heading) || !primary || !isObj(primary.heading) ||
      !/^\\d{4}-\\d{2}$/.test(requested)) return false;
  const [year, month] = requested.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - (period === 'current' ? 1 : 0), 1));
  const target = start.toISOString().slice(0, 7);
  const h = block.heading;
  const ordinal = primary.heading.ordinal_month;
  switch (entry.selection_basis) {
    case 'explicit_named_month':
      return block === primary && h.heading_kind === 'named_month_with_year' &&
        h.named_year_month === target && !h.is_supplemental;
    case 'explicit_full_calendar_range': {
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
      return block === primary && h.heading_kind === 'explicit_date_range' && h.date_range_valid === true &&
        h.matches_oct9_diagnostic_regex === true && h.explicit_period_from === target + '-01' &&
        h.explicit_period_to === end.toISOString().slice(0, 10);
    }
    case 'adjacent_named_supplement_in_same_group':
      return block !== primary && h.heading_kind === 'named_month_with_year' &&
        h.is_supplemental === true && h.named_year_month === target && ordinal !== null && h.ordinal_month === ordinal;
    case 'unique_named_month_for_substream_ordinal':
      return block !== primary && h.heading_kind === 'substream_numbered' && ordinal !== null && h.ordinal_month === ordinal;
    case 'adjacent_group_corroborated_by_task_dates':
      return block !== primary && h.heading_kind === 'substream_unnumbered';
    default:
      return false;
  }
}

function absoluteSourceRows(lane, period, marker) {
  const selection = absoluteSelection(lane, period, marker);
  const schema = partition && partition.column_schema;
  if (!selection || !blocks || !isObj(schema) || values === null) return null;
  if (period === 'current' && !selection.entries.length) return null;
  const parentView = sidecar95.characterized_parent_view;
  const parentRows = parentView && Array.isArray(parentView.qualifying_blocks)
    ? parentView.qualifying_blocks.flatMap((block) => block.parent_row_numbers) : [];
  const omitted = new Set(selection.omitted);
  const encounteredOmissions = new Set();
  const rows = [], banners = [], recognized = [];
  const primary = lane === 'automatic_named_plan' ? blocks.find((b) => b.banner_row_number === marker) : null;
  for (const entry of selection.entries) {
    const banner = entry.banner_row_number;
    const block = blocks.find((b) => b.banner_row_number === banner);
    if (!Number.isInteger(banner) || (banners.length && banner <= banners[banners.length - 1]) ||
        !block || !Array.isArray(block.content_rows) ||
        (has(entry, 'block_end_row') && entry.block_end_row !== block.block_end_row)) return null;
    if (lane === 'automatic_named_plan' && !namedPlanBlockMatchesSelection(block, entry, primary, period)) return null;
    banners.push(banner);
    let last = banner;
    for (const row of block.content_rows) {
      const number = row.row_number;
      const raw = values[number - 1];
      if (!Number.isInteger(number) || number <= last || number > block.block_end_row || !Array.isArray(raw)) return null;
      last = number;
      recognized.push(number);
      if (omitted.has(number)) encounteredOmissions.add(number);
      const task = sourceCell(raw, schema.task_col);
      const link = sourceCell(raw, schema.deliverable_ref_col);
      const status = sourceCell(raw, schema.task_status_col);
      if (Boolean(task) !== row.has_task_text) return null;
      const isParent = lane === 'automatic_named_plan' ? parentRows.includes(number) : /:$/.test(task);
      if (lane === 'operator_block_selection' && omitted.has(number) && (row.row_role === 'task_row' || isParent || !task)) return null;
      const picked = selection.decisions && selection.decisions.find((r) => r.row_number === number);
      if (selection.decisions && (!picked || !Array.isArray(picked.sections))) return null;
      const use = selection.decisions ? picked.sections.length > 0 : !omitted.has(number) && task &&
        (lane === 'source_evidenced_tracker' || row.row_role === 'task_row' || isParent);
      if (!use) {
        if (lane === 'automatic_named_plan' && !omitted.has(number)) return null;
        continue;
      }
      if (!task) return null;
      const coordinate = { source_order: number, row_number: number };
      if (lane === 'automatic_named_plan') coordinate.banner_row_number = banner;
      coordinate.raw_length = raw.length;
      if (lane !== 'source_evidenced_tracker') coordinate.source_coordinate = schema.task_col + number;
      if (lane === 'automatic_named_plan') coordinate.link_coordinate = schema.deliverable_ref_col + number;
      const monthly = period === 'current' && ['automatic_named_plan', 'source_evidenced_tracker'].includes(lane) &&
        !isParent && /^(выполнено|готово)$/i.test(status) && /^ежемесячный\\s+отч[её]т(?:$|[^а-яёa-z0-9])/i.test(task);
      const visible = Boolean(selection.decisions || monthly || !/^еж(?:е|ё)(?:недельный|месячный)\\s+отч[её]т/i.test(task));
      rows.push({ coordinate, task, link, status, visible });
    }
  }
  if (lane === 'automatic_named_plan' && (omitted.size !== selection.omitted.length || encounteredOmissions.size !== omitted.size)) return null;
  if (selection.decisions && !same(selection.decisions.map((r) => r.row_number), recognized)) return null;
  return { rows, banners };
}

function sectionUsesSourceRows(section, rows) {
  if (!Array.isArray(section)) return false;
  const byOrder = new Map(rows.map((row) => [row.coordinate.source_order, row]));
  const seen = new Set();
  function visit(items) {
    return items.every((item) => {
      const expected = isObj(item) && byOrder.get(item.source_order);
      if (!expected || seen.has(item.source_order) ||
          item.task !== expected.task || item.link !== expected.link || item.task_status !== expected.status ||
          !Array.isArray(item.children)) return false;
      seen.add(item.source_order);
      return visit(item.children);
    });
  }
  return visit(section);
}

if ('status' in E) check('expected_status', status === E.status);
if ('error_code' in E) check('expected_error_code', errorCode === (E.error_code === undefined ? null : E.error_code));
if ('tasks_ready' in E) check('expected_tasks_ready', tasksReady === E.tasks_ready);

if (selected && metadataError) {
  check('metadata_error_routing', n092 !== null && n094 === null && n095 === null && n214 === null && n104 !== null && n105 !== null && n180 === null);
  check('metadata_error_envelope', n092 !== null && n104 !== null && n105 !== null &&
    n092.tasks_ready === false && n092.status === 'error' && n104.status === 'error' &&
    n104.error_code === n092.error_code && n105.error_code === n092.error_code &&
    n104.message === n092.message && n105.message === n092.message &&
    n104.stage === n092.stage && n105.stage === n092.stage &&
    n105.analysis_context === null && n105.result_url === null && n105.ok === false && n105.accepted === false);
  check('metadata_error_no_sidecar', n104 !== null && !has(n104, SIDECAR) && n105 !== null && !has(n105, SIDECAR));
} else if (selected) {
  check('tasks_normalize_executed', n095 !== null);
  check('tasks_normalize_status_matches_final', n095 !== null && n105 !== null && n095.status === n105.status);
  check('guard_routing', isError95 ? (n104 !== null && n214 === null) : (n214 !== null && n104 === null));
  check('placeholder_not_executed', n180 === null);
  check('sidecar_present_at_95', sidecar95 !== null);
  check('sidecar_json_round_trip_stable', sidecar95 !== null && jsonStable(sidecar95));
  check('sidecar_carried_to_finalizer', sidecar95 !== null && finalizer !== null && same(finalizer[SIDECAR], sidecar95));
  check('format_metadata_unavailable', sidecar95 !== null && sidecar95.format_metadata_available === false);
  check('sidecar_absent_at_105', n105 !== null && JSON.stringify(n105).indexOf(SIDECAR) === -1);
  check('analysis_context_contract', n105 !== null && (status === 'error'
    ? n105.analysis_context === null
    : (isObj(n105.analysis_context) && n105.analysis_context.source_provided === true)));
  check('public_result_url_null', n105 !== null && n105.result_url === null);
  if (values !== null) {
    check('raw_ledger_row_accounting', ledger !== null && ledger.total_raw_rows === values.length && Array.isArray(ledger.rows) && ledger.rows.length === values.length);
    check('raw_ledger_cells_exact', ledger !== null && Array.isArray(ledger.rows) && ledger.rows.length === values.length &&
      ledger.rows.every((r, i) => isObj(r) && JSON.stringify(r.raw_cells) === JSON.stringify(values[i])));
    const width = CASE.context.task_format === 'tracker' ? 11 : CASE.context.task_format === 'plan' ? 10 : null;
    const shorts = [], empties = [], ks = [], nonArrays = [];
    const exactRows = values.map((row, i) => {
      const array = Array.isArray(row), short = array && width !== null && row.length < width;
      const coords = [];
      if (short) shorts.push(i + 1);
      if (!array) nonArrays.push(i + 1);
      if (array) {
        if (row.every(empty)) empties.push(i + 1);
        row.forEach((v, c) => { if (!empty(v)) {
          coords.push({ col_index: c, col_letter: colLetter(c), a1: colLetter(c) + (i + 1), raw_value: v });
          if (c === 10) ks.push(i + 1);
        } });
      }
      return { array_index: i, row_number: i + 1, is_array: array, raw_length: array ? row.length : null,
        is_short_row: short, raw_cells: array ? row : [], populated_coordinates: coords };
    });
    const expectedLedger = { sheet_name: CASE.context.task_sheet_name || null, task_format: CASE.context.task_format || null,
      expected_column_width: width, has_values_array: true, has_response_error: Boolean(n094.error), total_raw_rows: values.length,
      short_row_numbers: shorts, empty_raw_row_numbers: empties, col_k_populated_row_numbers: ks,
      non_array_row_numbers: nonArrays,
      non_json_cell_coordinates: nonArrays.map((rn) => ({ row_number: rn, a1: null,
        kind: values[rn - 1] === null ? 'null_row' : 'non_array_row_' + typeof values[rn - 1] })), rows: exactRows };
    check('raw_ledger_source_coordinates_exact', ledger !== null && same(ledger, expectedLedger));
  }
  if (status !== 'error' && n105 && isObj(n105.analysis_context)) {
    const ac = n105.analysis_context, tc = isObj(n095.tasks_context_v2) ? n095.tasks_context_v2 : {};
    const expectedAc = {
      schema_version: tc.schema_version || '2.0', source: tc.source || {}, source_provided: true,
      project: tc.project || { name: n095.project_name || '' },
      period: tc.period || { selected_month: n095.selected_month || null,
        current_from: n095.task_period_from || null, current_to: n095.task_period_to || null,
        next_from: n095.next_period_from || null, next_to: n095.next_period_to || null },
      completed: n095.completed || [], waiting_client: n095.waiting_client || [],
      waiting_client_groups: n095.waiting_client_groups || [], next_plan: n095.next_plan || [],
      counts: n095.counts || {}, metrics: n095.metrics || tc.metrics || {},
      status_groups: n095.status_groups || tc.status_groups || {},
      current_tasks: Array.isArray(tc.current_tasks) ? tc.current_tasks : [],
      next_tasks: Array.isArray(tc.next_tasks) ? tc.next_tasks : [],
      warnings: Array.isArray(n095.warnings) ? n095.warnings.filter(Boolean) : [],
    };
    check('analysis_context_95_to_214_exact', n214 !== null && same(n214.analysis_context, expectedAc));
    check('analysis_context_214_to_105_exact', n214 !== null && same(ac, n214.analysis_context));
    for (const key of ['current_tasks', 'next_tasks']) {
      check(key + '_required_fields', Array.isArray(ac[key]) && ac[key].every(taskFieldsPresent));
      check(key + '_95_to_105_exact', Array.isArray(tc[key]) && same(ac[key], tc[key]));
    }
    const mapped = sidecar95 && sidecar95.mapped_row_coordinates;
    const lane = decision && decision.lane;
    const absolute = ['automatic_named_plan', 'source_evidenced_tracker', 'operator_block_selection',
      'explicit_source_bound_resolution'].includes(lane);
    const scopes = {};
    for (const key of ['current', 'next']) {
      const rows = mapped && mapped[key], marker = mapped && mapped[key + '_marker_row_number'];
      if (absolute) {
        const scope = absoluteSourceRows(lane, key, marker);
        scopes[key] = scope;
        check('mapped_' + key + '_selected_blocks', scope !== null);
        check('mapped_' + key + '_source_coordinates', scope !== null &&
          same(rows, scope.rows.map((row) => row.coordinate)));
        const visible = scope ? scope.rows.filter((row) => row.visible) : [];
        const tasks = ac[key + '_tasks'];
        check('mapped_' + key + '_public_task_rows', scope !== null && Array.isArray(tasks) && tasks.length === visible.length &&
          tasks.every((task, i) => isObj(task) && task.source_order === visible[i].coordinate.source_order &&
            task.task === visible[i].task && task.link === visible[i].link &&
            isObj(task.statuses) && task.statuses.task === (visible[i].status || null)));
        continue;
      }
      const sourceBlock = blocks && blocks.find((b) => b.banner_row_number === marker);
      check('mapped_' + key + '_source_coordinates', Array.isArray(rows) && rows.every((r, i) =>
        isObj(r) && r.source_order === i + 1 && r.row_number === marker + i + 1 &&
        values !== null && Array.isArray(values[r.row_number - 1]) && r.raw_length === values[r.row_number - 1].length) &&
        (marker === null ? rows.length === 0 : Boolean(sourceBlock && rows.length === sourceBlock.in_block_row_count)));
    }
    if (absolute) {
      check('mapped_periods_disjoint', scopes.current && scopes.next &&
        scopes.current.banners.every((banner) => !scopes.next.banners.includes(banner)));
      for (const [section, key] of [['completed', 'current'], ['waiting_client', 'current'], ['next_plan', 'next']]) {
        const scopesForSection = lane === 'explicit_source_bound_resolution'
          ? [scopes.current, scopes.next] : [scopes[key]];
        check('mapped_' + section + '_section_rows', scopesForSection.every(Boolean) &&
          sectionUsesSourceRows(ac[section], scopesForSection.flatMap((scope) => scope.rows.filter((row) => row.visible))));
      }
    }
  }
} else {
  check('placeholder_path', n180 !== null && n095 === null && n105 === null);
  check('placeholder_source_provided_false', n180 !== null && n180.source_provided === false);
}

const rc = n148 && isObj(n148.report_context_v2) ? n148.report_context_v2 : null;
const rcTasks = rc && isObj(rc.tasks) ? rc.tasks : null;
const availability = rc && isObj(rc.availability) ? rc.availability : null;
const availTasks = availability && isObj(availability.sources) && isObj(availability.sources.tasks) ? availability.sources.tasks : null;
check('parent148_executed', rc !== null && rcTasks !== null && availTasks !== null);
check('parent148_tasks_status', rcTasks !== null && rcTasks.status === status);
check('parent148_source_selection', availTasks !== null && availTasks.selected === selected && rcTasks.source_provided === selected);
check('parent148_degraded_iff_error', availability !== null && availability.degraded === (status === 'error'));
check('sidecar_absent_at_148', n148 !== null && JSON.stringify(n148).indexOf(SIDECAR) === -1);
if (selected && status !== 'error' && n105 && isObj(n105.analysis_context) && rcTasks) {
  const ac = n105.analysis_context;
  // Node148 spreads the complete analysis_context, then deliberately replaces
  // warnings with the normalized module warnings. Its four facade fields precede
  // that spread. Preserve that ordering, nulls, nested statuses/dates and extra keys.
  const expectedTasks = { status: n105.status, source_provided: n105.source_provided !== false && ac.source_provided !== false,
    result_url: n105.result_url || n105.resultUrl || null, error_code: n105.error_code || n105.errorCode || null,
    ...ac, warnings: Array.isArray(n105.warnings) ? n105.warnings.filter(Boolean) : [] };
  check('parent148_consumes_analysis_context', same(rcTasks, expectedTasks));
  for (const key of ['current_tasks', 'next_tasks']) {
    check('parent148_' + key + '_exact', Array.isArray(ac[key]) && Array.isArray(rcTasks[key]) && same(rcTasks[key], ac[key]));
    check('parent148_' + key + '_required_fields', Array.isArray(rcTasks[key]) && rcTasks[key].every(taskFieldsPresent));
  }
}

if (isObj(E.counts) || isObj(E.ledger_counts)) {
  const sumBlocks = (key) => blocks && blocks.every((b) => typeof b[key] === 'number')
    ? blocks.reduce((n, b) => n + b[key], 0) : null;
  const observedCounts = {
    ...(n095 && isObj(n095.counts) ? n095.counts : {}),
    total_input_rows: ledger && ledger.total_raw_rows,
    accounted_row_count: acc && acc.accounted_row_count,
    silent_row_loss_count: acc && acc.silent_row_loss_count,
    banner_plus_in_block_content_row_count: acc && acc.banner_row_count + acc.in_block_content_row_count,
    task_rows: sumBlocks('task_bearing_row_count'), complete_date_pairs: sumBlocks('complete_date_pair_count'),
    undated_tasks: sumBlocks('undated_task_row_count'),
    column_K_values_preserved: ledger && Array.isArray(ledger.col_k_populated_row_numbers) ? ledger.col_k_populated_row_numbers.length : null,
    fabricated_year_count: blocks && blocks.every((b) => isObj(b.heading)) ? blocks.filter((b) => b.heading.calendar_year !== null).length : null,
  };
  for (const field of ['counts', 'ledger_counts']) {
    if (!isObj(E[field])) continue;
    for (const k of Object.keys(E[field])) {
      check('expected_' + field + '.' + k, has(observedCounts, k) && observedCounts[k] === E[field][k]);
    }
  }
}
const R = CASE.reference || {};
if (isObj(R.row_accounting)) {
  for (const k of Object.keys(R.row_accounting)) {
    // These two styled counts change in values-only mode; their fixture sum is
    // checked above, while all other fixture accounting remains exact.
    if (k !== 'banner_row_count' && k !== 'in_block_content_row_count')
      check('reference_accounting.' + k, acc !== null && acc[k] === R.row_accounting[k]);
  }
}
if (Array.isArray(R.plan_boundaries)) {
  check('reference_plan_boundaries', blocks !== null && same(blocks.map((b) => b.banner_row_number), R.plan_boundaries.map((b) => b.row_number)));
  check('reference_plan_boundary_roles', blocks !== null && R.plan_boundaries.every((e) => {
    const b = blocks.find((b) => b.banner_row_number === e.row_number);
    return b && isObj(b.heading) && b.heading.is_supplemental === e.shape.startsWith('supplemental_') &&
      b.heading.is_substream === (e.shape.includes('substream_'));
  }));
}
if (isObj(R.observations)) {
  const o = R.observations;
  check('reference_tracker_boundaries', blocks !== null && same(blocks.map((b) => b.banner_row_number),
    [...o.standalone_paired_month_separator_rows, o.trailing_ordinal_stub_row]));
  check('reference_task_row_coordinates', blocks !== null && same(blocks.flatMap((b) => b.content_row_numbers), o.task_bearing_row_numbers));
  check('reference_paired_headings', blocks !== null && Array.isArray(o.paired_month_separator_rows) &&
    o.paired_month_separator_rows.every((e) => {
      const b = blocks.find((b) => b.banner_row_number === e.row_number);
      return b && isObj(b.heading) && b.heading.heading_kind === 'paired_named_months_without_year' &&
        b.heading.calendar_year === e.calendar_year && same(b.heading.paired_calendar_months, e.paired_calendar_months) &&
        same(b.observed_row_ordinals, e.observed_row_ordinals) && b.task_bearing_row_count === e.task_bearing_row_count &&
        b.complete_date_pair_count === e.complete_date_pair_count && b.undated_task_row_count === e.undated_task_row_count;
    }));
  const stub = blocks && blocks.find((b) => b.banner_row_number === o.trailing_ordinal_stub_row);
  check('reference_trailing_stub', Boolean(stub && isObj(stub.heading) && stub.is_trailing_empty_stub === true &&
    stub.is_empty_stub_block === true && stub.heading.ordinal_month === o.trailing_ordinal_stub.ordinal_month &&
    stub.heading.calendar_year === null && stub.task_bearing_row_count === 0));
}
if (Array.isArray(E.parent148_required_fields)) {
  // Fixture labels use the old flat vocabulary; the preserved v2 facade stores
  // those roles in statuses.task/file and dates.start/end. Never add flat fields.
  const rolePaths = { status: ['statuses', 'task'], file_status: ['statuses', 'file'],
    start_date: ['dates', 'start'], end_date: ['dates', 'end'] };
  E.parent148_required_fields.forEach((path, i) => {
    const match = /^(current_tasks|next_tasks)\\[\\]\\.([a-z_]+)$/.exec(path);
    const keys = match && rolePaths[match[2]], tasks = match && rcTasks && rcTasks[match[1]];
    check('parent148_fixture_required_role.' + i, Boolean(keys && Array.isArray(tasks) && tasks.length > 0 &&
      tasks.every((t) => has(t, keys[0]) && has(t[keys[0]], keys[1]))));
  });
}
if (isObj(E.sidecar)) {
  const supported = ['short_rows_preserved', 'absolute_coordinates_preserved', 'named_additional_substream_blocks_separate',
    'aggregation', 'repeated_ordinals_preserved', 'trailing_stub_row', 'paired_heading_year_missing',
    'original_heading', 'heading_coordinate', 'style_boundary_uncertainty', 'format_metadata_available',
    'raw_dates_preserved', 'task_status_D_E_separate_from_file_status_G', 'rows_preserved'];
  // Unknown requirements fail visibly instead of silently disappearing.
  for (const k of Object.keys(E.sidecar)) check('supported_sidecar_expectation.' + k, supported.includes(k));
  const s = E.sidecar;
  if (s.short_rows_preserved || s.absolute_coordinates_preserved)
    check('sidecar_short_rows_and_coordinates', checks.some((c) => c.name === 'raw_ledger_source_coordinates_exact' && c.ok));
  if (s.named_additional_substream_blocks_separate)
    check('sidecar_separate_plan_boundaries', checks.some((c) => c.name === 'reference_plan_boundaries' && c.ok) && checks.some((c) => c.name === 'reference_plan_boundary_roles' && c.ok));
  if (s.aggregation === false) check('sidecar_no_unapproved_aggregation', decision !== null && decision.allowed === false && status === 'error');
  if (s.repeated_ordinals_preserved || s.paired_heading_year_missing)
    check('sidecar_paired_heading_evidence', checks.some((c) => c.name === 'reference_paired_headings' && c.ok));
  if (s.trailing_stub_row) check('sidecar_trailing_stub_coordinate', blocks !== null && blocks.some((b) =>
    'A' + b.banner_row_number === s.trailing_stub_row && b.is_trailing_empty_stub === true));
  if (s.original_heading || s.heading_coordinate) check('sidecar_original_heading_coordinate', ledger !== null && ledger.rows.some((r) =>
    r.populated_coordinates.some((c) => c.a1 === s.heading_coordinate && c.raw_value === s.original_heading)));
  if (s.style_boundary_uncertainty) check('sidecar_style_boundary_uncertainty', blocks !== null && blocks.some((b) => b.style_boundary_uncertainty === true));
  if (has(s, 'format_metadata_available')) check('sidecar_expected_format_metadata', sidecar95 !== null && sidecar95.format_metadata_available === s.format_metadata_available);
  if (Array.isArray(s.raw_dates_preserved)) check('sidecar_raw_dates_preserved', ledger !== null && s.raw_dates_preserved.every((v) => ledger.rows.some((r) => r.raw_cells.includes(v))));
  if (typeof s.rows_preserved === 'number') check('sidecar_content_rows_preserved', blocks !== null && blocks.reduce((n, b) => n + b.content_row_numbers.length, 0) === s.rows_preserved);
  if (s.task_status_D_E_separate_from_file_status_G) check('sidecar_status_roles_separate', partition !== null && isObj(partition.column_schema) &&
    ['D', 'E'].includes(partition.column_schema.task_status_col) && partition.column_schema.file_status_col === 'G' && blocks !== null && blocks.every((b) =>
      Array.isArray(b.content_rows) && b.content_rows.every((r) => has(r, 'task_status') && has(r, 'file_status'))));
}
if (isObj(E.metrics)) {
  for (const k of Object.keys(E.metrics)) {
    check('expected_metrics.' + k, n095 !== null && isObj(n095.metrics) && n095.metrics[k] === E.metrics[k]);
  }
}
const finalWarnings = finalModule && Array.isArray(finalModule.warnings) ? finalModule.warnings.filter((w) => typeof w === 'string') : [];
if (typeof E.warnings_min_count === 'number') check('expected_warnings_min_count', finalWarnings.length >= E.warnings_min_count);
if (Array.isArray(E.warnings_substrings)) {
  E.warnings_substrings.forEach((s, i) => check('expected_warning_substring.' + i, finalWarnings.some((w) => w.indexOf(s) !== -1)));
}

if (Array.isArray(CASE.canaries) && CASE.canaries.length) {
  const pub = [];
  for (const n of [n095, finalizer, n105]) {
    if (!n) continue;
    pub.push(String(n.message || ''), String(n.error_code || ''), String(n.stage || ''), JSON.stringify(n.warnings || []));
  }
  if (status === 'error' && n105) pub.push(JSON.stringify(n105));
  if (availTasks) pub.push(JSON.stringify(availTasks));
  if (rc) pub.push(JSON.stringify(rc.warnings || []));
  if (rcTasks) pub.push(String(rcTasks.error_code || ''), JSON.stringify(rcTasks.warnings || []));
  const joined = pub.join('\\n');
  check('privacy_canaries_absent_in_public_fields', CASE.canaries.every((c) => joined.indexOf(c) === -1));
}

const observedReason = decision ? safeId(decision.reason_code) : null;
const observedOutcome = sidecar95 ? safeId(sidecar95.outcome_kind || (decision && decision.lane) || null) : null;
if ('reason_code_hint' in E) advisory.push({ name: 'reason_code_hint', expected: safeId(E.reason_code_hint), observed: observedReason, matches: observedReason === E.reason_code_hint });
if ('outcome_kind' in E) advisory.push({ name: 'outcome_kind', expected: safeId(E.outcome_kind), observed: observedOutcome, matches: observedOutcome === E.outcome_kind });

const failed = checks.filter((c) => !c.ok).map((c) => c.name);
return [{
  json: {
    assertions_version: '2',
    synthetic: true,
    case_id: CASE.case_id,
    variant_id: CASE.variant_id,
    passed: failed.length === 0 && checks.length > 0,
    failed_checks: failed,
    checks,
    advisory,
    unsupported_expectations: E.unsupported_expectations || [],
    observed: {
      status,
      error_code: errorCode === undefined ? null : safeId(errorCode),
      tasks_ready: tasksReady,
      tasks_normalize_status: n095 ? safeId(n095.status) : null,
      counts: n095 ? numbersOnly(n095.counts) : null,
      metrics: n095 ? numbersOnly(n095.metrics) : null,
      warnings_count: finalWarnings.length,
      sidecar_present_at_95: sidecar95 !== null,
      sidecar_carried_to_finalizer: Boolean(finalizer && isObj(finalizer[SIDECAR])),
      sidecar_absent_at_105: n105 ? JSON.stringify(n105).indexOf(SIDECAR) === -1 : null,
      sidecar_absent_at_148: n148 ? JSON.stringify(n148).indexOf(SIDECAR) === -1 : null,
      analysis_context_present: Boolean(n105 && isObj(n105.analysis_context)),
      row_accounting: {
        raw_values_rows: values ? values.length : null,
        ledger_total_raw_rows: ledger && typeof ledger.total_raw_rows === 'number' ? ledger.total_raw_rows : null,
        ledger_rows: ledger && Array.isArray(ledger.rows) ? ledger.rows.length : null,
      },
      outcome_kind: observedOutcome,
      reason_code: observedReason,
      parent148: {
        tasks_status: rcTasks ? safeId(rcTasks.status) : null,
        selected: availTasks ? availTasks.selected : null,
        source_provided: rcTasks ? rcTasks.source_provided : null,
        degraded: availability ? availability.degraded : null,
      },
      executed: {
        tasks_normalize: n095 !== null, node104: n104 !== null, node214: n214 !== null,
        node105: n105 !== null, node180: n180 !== null, node148: n148 !== null,
      },
    },
  },
}];
`;
}

function syntheticParentBase(caseSpec) {
  const ctx = caseSpec.context || {};
  const month = ctx.requested_month || ctx.month || null;
  const pb = caseSpec.parent_base || {};
  const tasksSelected = pb.tasks_source_provided !== undefined ? pb.tasks_source_provided === true : true;
  const taskSheetUrl = pb.task_sheet_url !== undefined ? pb.task_sheet_url : ctx.task_sheet_url ?? null;
  const positionsSelected = pb.positions_source_provided === true;
  const trafficSelected = pb.traffic_source_provided === true;
  // node148 rejects a final report with no selected source by design, so an unselected-Tasks
  // case is paired with a clearly labelled synthetic Positions stand-in.
  const positionsStandIn = !tasksSelected && !positionsSelected && !trafficSelected;
  return {
    tasksSelected,
    positionsStandIn,
    base: {
      synthetic: true,
      report_type: 'all_reports',
      project_key: 'SYN_PROJECT',
      project_name: 'SYN Project',
      selected_project_name: null,
      profile_id: null,
      profile_name: null,
      gsc_property: null,
      task_sheet_url: taskSheetUrl,
      period_from: null,
      period_to: null,
      selected_month: month,
      month,
      positions_source_provided: positionsSelected || positionsStandIn,
      traffic_source_provided: trafficSelected,
      tasks_source_provided: tasksSelected,
      internal_source: 'final_tasks_internal',
      module_webhook_url: null,
      warnings: [],
    },
  };
}

function connect(connections, from, to, outputIndex = 0) {
  if (!connections[from]) connections[from] = { main: [] };
  const main = connections[from].main;
  while (main.length <= outputIndex) main.push([]);
  main[outputIndex].push({ node: to, type: 'main', index: 0 });
}

export function testWorkflowId(n) {
  return TEST_WORKFLOW_ID_PREFIX + String(n).padStart(16 - TEST_WORKFLOW_ID_PREFIX.length, '0');
}

export function collectRealNodeCopies(baseline) {
  const byName = new Map();
  for (const n of baseline.nodes || []) {
    if (!n || typeof n.name !== 'string') continue;
    if (byName.has(n.name)) byName.set(n.name, null); // duplicate name: unusable
    else byName.set(n.name, n);
  }
  const copies = new Map();
  const records = [];
  const omitted = [];
  for (const spec of REAL_NODE_COPIES) {
    const src = byName.get(spec.name);
    if (src === null) throw new Error(`test workflows: baseline has duplicate node name "${spec.name}"`);
    if (!src) {
      if (spec.required) throw new Error(`test workflows: baseline lacks required node "${spec.name}"`);
      omitted.push(spec.name);
      continue;
    }
    if (src.type !== spec.type) throw new Error(`test workflows: "${spec.name}" type ${src.type} !== ${spec.type}`);
    const allowedVersion = ALLOWED_TEST_NODE_TYPES[src.type];
    if (src.typeVersion !== allowedVersion) {
      throw new Error(`test workflows: "${spec.name}" typeVersion ${src.typeVersion} is not the proven ${allowedVersion}`);
    }
    if (src.credentials) throw new Error(`test workflows: "${spec.name}" carries credentials`);
    const params = jsonClone(src.parameters || {});
    copies.set(spec.name, { type: src.type, typeVersion: src.typeVersion, parameters: params });
    records.push({
      name: spec.name,
      type: src.type,
      typeVersion: src.typeVersion,
      baseline_index: baseline.nodes.indexOf(src),
      parameters_sha256: sha256(stableStringify(src.parameters || {})),
      jsCode_sha256: typeof (src.parameters || {}).jsCode === 'string' ? sha256(src.parameters.jsCode) : null,
    });
  }
  return { copies, records, omitted };
}

export function buildTestWorkflow({ caseSpec, number, bundleCode, copies }) {
  const ctx = caseSpec.context || {};
  const parent = syntheticParentBase(caseSpec);
  const selected = parent.tasksSelected;
  const spec = { ...caseSpec, selected };
  const label = caseSpec.variant_id ? `${caseSpec.case_id}+${caseSpec.variant_id}` : caseSpec.case_id;
  const nodes = [];
  const connections = {};
  const real = (name) => {
    const c = copies.get(name);
    return { name, type: c.type, typeVersion: c.typeVersion, parameters: jsonClone(c.parameters) };
  };
  const has = (name) => copies.has(name);

  nodes.push({ name: N.trigger, type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {} });
  nodes.push(
    codeNode(
      N.normalizedInput,
      stubReturn('Synthetic stand-in for the webhook input normalizer (internal Tasks child request).', {
        report_type: 'tasks',
        task_sheet_url: ctx.task_sheet_url ?? null,
        month: ctx.month || ctx.requested_month || null,
        run_module_ai: false,
        source: 'final_tasks_internal',
      })
    )
  );
  nodes.push(
    codeNode(
      N.baseValidation,
      '// Synthetic stand-in for base validation: passes the normalized input through.\n' +
        'const input = $input.first().json;\n' +
        'return [{ json: { ...input, input_valid: true, period_adjusted: false } }];\n'
    )
  );
  nodes.push(codeNode(N.parentBase, stubReturn('Synthetic parent base (no provider data).', parent.base)));
  if (parent.positionsStandIn) {
    nodes.push(
      codeNode(
        N.positionsStandIn,
        stubReturn(
          'Synthetic Positions stand-in (no provider call): node148 requires at least one selected source.',
          {
            report_type: 'positions',
            status: 'empty',
            message: 'SYNTHETIC positions stand-in',
            result_url: null,
            error_code: null,
            source_provided: true,
            analysis_context: {
              source_provided: true, status: 'empty', aggregate: null, regions: [],
              top_improvements: [], top_declines: [], warnings: [],
            },
            warnings: [],
          }
        )
      )
    );
  } else {
    nodes.push(real(N.positionsPlaceholder));
  }
  nodes.push(real(N.trafficPlaceholder));
  nodes.push(real(N.hasTasks));
  nodes.push(codeNode(N.context092, stubReturn('Synthetic node092 context (labelled fixture input).', ctx)));
  nodes.push(real(N.formatReady));
  nodes.push(
    codeNode(
      N.read094,
      stubReturn('Synthetic Sheets values response (labelled fixture input; no HTTP call).', caseSpec.response ?? {})
    )
  );
  nodes.push(codeNode(N.normalize095, bundleCode));
  nodes.push(real(N.runAi));
  nodes.push(real(N.dataReady));
  nodes.push(real(N.internal));
  nodes.push(real(N.finalize214));
  nodes.push(real(N.finalizeError104));
  nodes.push(real(N.response105));
  if (has(N.asyncFinal)) nodes.push(real(N.asyncFinal));
  nodes.push(
    codeNode(
      N.runTasks,
      '// Stand-in for the internal loopback HTTP call: returns the child response item unchanged.\n' +
        'return $input.all().map((item) => ({ json: item.json }));\n'
    )
  );
  nodes.push(real(N.tasksSkipped180));
  nodes.push(real(N.parent148));
  nodes.push(codeNode(N.assertions, buildAssertionCode(spec)));

  const chainStart = [N.trigger, N.normalizedInput, N.baseValidation, N.parentBase,
    parent.positionsStandIn ? N.positionsStandIn : N.positionsPlaceholder, N.trafficPlaceholder, N.hasTasks];
  for (let i = 0; i + 1 < chainStart.length; i++) connect(connections, chainStart[i], chainStart[i + 1]);
  connect(connections, N.hasTasks, N.context092, 0);
  connect(connections, N.hasTasks, N.tasksSkipped180, 1);
  connect(connections, N.context092, N.formatReady);
  connect(connections, N.formatReady, N.read094, 0);
  connect(connections, N.formatReady, N.finalizeError104, 1);
  connect(connections, N.read094, N.normalize095);
  connect(connections, N.normalize095, N.runAi);
  // runAi true branch (AI prompt) is intentionally left unconnected: no AI nodes.
  connect(connections, N.runAi, N.dataReady, 1);
  connect(connections, N.dataReady, N.internal, 0);
  connect(connections, N.dataReady, N.finalizeError104, 1);
  // internal false branch (Google Doc preparation) is intentionally left unconnected.
  connect(connections, N.internal, N.finalize214, 0);
  connect(connections, N.finalize214, N.response105);
  connect(connections, N.finalizeError104, N.response105);
  if (has(N.asyncFinal)) {
    connect(connections, N.response105, N.asyncFinal);
    connect(connections, N.asyncFinal, N.runTasks);
  } else {
    connect(connections, N.response105, N.runTasks);
  }
  connect(connections, N.runTasks, N.parent148);
  connect(connections, N.tasksSkipped180, N.parent148);
  connect(connections, N.parent148, N.assertions);
  // Ensure IF nodes always declare both outputs.
  for (const n of nodes) {
    if (n.type === 'n8n-nodes-base.if') {
      if (!connections[n.name]) connections[n.name] = { main: [] };
      while (connections[n.name].main.length < 2) connections[n.name].main.push([]);
    }
  }

  const ordered = nodes.map((n, i) => ({
    id: `tasks-test-${String(number).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`,
    name: n.name,
    type: n.type,
    typeVersion: n.typeVersion,
    position: [i * 240, 0],
    parameters: n.parameters,
  }));

  return {
    name: `Isolated Tasks test ${String(number).padStart(2, '0')} | ${label}`,
    active: false,
    nodes: ordered,
    connections,
    settings: { executionOrder: 'v1' },
    id: testWorkflowId(number),
  };
}

export function validateIsolatedWorkflow(wf, { bundleCode = null } = {}) {
  const problems = [];
  if (wf.active !== false) problems.push('active is not false');
  if (!wf.settings || wf.settings.executionOrder !== 'v1') problems.push('settings.executionOrder is not v1');
  if (typeof wf.id !== 'string' || wf.id.length !== 16) problems.push('id is not a 16-char string');
  const names = new Set();
  let triggers = 0;
  let urlLikeStrings = 0;
  for (const n of wf.nodes || []) {
    if (names.has(n.name)) problems.push(`duplicate node name ${n.name}`);
    names.add(n.name);
    const allowed = ALLOWED_TEST_NODE_TYPES[n.type];
    if (allowed === undefined) problems.push(`node ${n.name} has non-allowlisted type ${n.type}`);
    else if (n.typeVersion !== allowed) problems.push(`node ${n.name} typeVersion ${n.typeVersion} !== ${allowed}`);
    if (FORBIDDEN_TEST_NODE_TYPE_FRAGMENTS.some((f) => String(n.type).toLowerCase().includes(f.toLowerCase()))) {
      problems.push(`node ${n.name} has forbidden type ${n.type}`);
    }
    if ('credentials' in n) problems.push(`node ${n.name} has credentials`);
    if ('webhookId' in n) problems.push(`node ${n.name} has webhookId`);
    if (n.disabled) problems.push(`node ${n.name} is disabled`);
    if (n.type === 'n8n-nodes-base.manualTrigger') triggers++;
    const params = n.parameters || {};
    for (const k of ['url', 'path', 'webhookId', 'authentication', 'nodeCredentialType']) {
      if (k in params) problems.push(`node ${n.name} has parameter ${k}`);
    }
    if (n.type === 'n8n-nodes-base.code') {
      const code = String(params.jsCode || '');
      const hits = scanForbidden(code, FORBIDDEN_TEST_CODE_PATTERNS);
      if (hits.length) problems.push(`node ${n.name} code has forbidden tokens: ${hits.join(',')}`);
      urlLikeStrings += (code.match(/https?:\/\//g) || []).length;
    }
  }
  if (triggers !== 1) problems.push(`expected exactly one manual trigger, found ${triggers}`);
  for (const [from, conn] of Object.entries(wf.connections || {})) {
    if (!names.has(from)) problems.push(`connection from unknown node ${from}`);
    for (const out of (conn && conn.main) || []) {
      for (const c of out || []) if (!names.has(c.node)) problems.push(`connection to unknown node ${c.node}`);
    }
  }
  if (bundleCode !== null) {
    const n95 = (wf.nodes || []).find((n) => n.name === TARGET_NODE_NAME);
    if (!n95 || n95.parameters.jsCode !== bundleCode) problems.push('tasks-normalize body is not byte-identical to the bundle');
  }
  if (!names.has(ASSERTION_NODE_NAME)) problems.push('assertion node missing');
  return { ok: problems.length === 0, problems, url_like_strings_in_code_literals: urlLikeStrings };
}

export function buildTestWorkflows({ baseline, bundleCode, casesPack, repoRoot = REPO_ROOT }) {
  const { copies, records, omitted } = collectRealNodeCopies(baseline);
  const { included, excluded } = expandWorkflowCases(casesPack, repoRoot);
  const workflows = [];
  const entries = [];
  included.forEach((caseSpec, i) => {
    const number = i + 1;
    const wf = buildTestWorkflow({ caseSpec, number, bundleCode, copies });
    const validation = validateIsolatedWorkflow(wf, { bundleCode });
    if (!validation.ok) {
      throw new Error(`test workflow ${wf.id} (${caseSpec.case_id}) failed validation: ${validation.problems.join('; ')}`);
    }
    // Verify copied real nodes are parameter-identical to the baseline.
    for (const r of records) {
      const n = wf.nodes.find((x) => x.name === r.name);
      if (!n) continue;
      if (sha256(stableStringify(n.parameters)) !== r.parameters_sha256) {
        throw new Error(`test workflow ${wf.id}: copied node "${r.name}" differs from baseline`);
      }
    }
    const label = caseSpec.variant_id ? `${caseSpec.case_id}+${caseSpec.variant_id}` : caseSpec.case_id;
    const fileName = `${String(number).padStart(2, '0')}-${label.replace(/[^A-Za-z0-9._+-]/g, '_')}.json`;
    workflows.push({ fileName, workflow: wf });
    entries.push({
      number,
      workflow_id: wf.id,
      file: fileName,
      case_id: caseSpec.case_id,
      variant_id: caseSpec.variant_id,
      selected: syntheticParentBase(caseSpec).tasksSelected,
      synthetic_positions_stand_in: syntheticParentBase(caseSpec).positionsStandIn,
      response_origin: caseSpec.response_origin,
      expected: caseSpec.expected,
      node_count: wf.nodes.length,
      url_like_strings_in_code_literals: validation.url_like_strings_in_code_literals,
    });
  });
  return {
    workflows,
    manifest: {
      kind: 'tasks-isolated-test-workflows-manifest',
      builder_version: BUILDER_VERSION,
      engine_note:
        'Workflows are inactive, Manual Trigger only, zero credentials, only code v2 / if v2.2 / manualTrigger v1 nodes. ' +
        'One workflow per case because $(name).first() reads only the first item.',
      bundle_sha256: sha256(bundleCode),
      copied_real_nodes: records,
      omitted_optional_nodes: omitted,
      excluded_cases: excluded,
      workflows: entries,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { flags: new Set(), values: {} };
  const valued = new Set(['--recognizer', '--adapter', '--bundle']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.includes('=') && valued.has(a.split('=')[0])) {
      const [k, ...rest] = a.split('=');
      args.values[k] = rest.join('=');
    } else if (valued.has(a)) {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
      args.values[a] = argv[++i];
    } else if (a.startsWith('--')) {
      args.flags.add(a);
    } else {
      throw new Error(`unexpected argument ${a}`);
    }
  }
  return args;
}

function writeFileEnsured(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function fileRecord(p) {
  const buf = fs.readFileSync(p);
  return { path: p, bytes: buf.length, sha256: sha256(buf) };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const recognizerPath = args.values['--recognizer'] || DEFAULT_RECOGNIZER_PATH;
  const adapterPath = args.values['--adapter'] || DEFAULT_ADAPTER_PATH;
  const bundlePath = resolveRepoPath(args.values['--bundle'] || DEFAULT_BUNDLE_PATH);
  const { code, manifest: bundleManifest } = buildBundleFromFiles({ recognizerPath, adapterPath });
  const out = { builder_version: BUILDER_VERSION, bundle: bundleManifest };

  if (args.flags.has('--check')) {
    const current = fs.existsSync(bundlePath) ? readText(bundlePath) : null;
    const fresh = current === code;
    out.check = { bundle_path: toPosixRelative(bundlePath), fresh, tracked_sha256: current === null ? null : sha256(current) };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    if (!fresh) {
      process.stderr.write('STALE: tracked tasks-normalize bundle differs from regenerated bundle; run --bundle-only\n');
      return 1;
    }
    return 0;
  }

  if (args.flags.has('--bundle-only')) {
    writeFileEnsured(bundlePath, code);
    out.wrote = [fileRecord(bundlePath)];
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  }

  throw new Error('usage: --bundle-only | --check [--recognizer <file>] [--adapter <file>] [--bundle <file>]');
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`ERROR: ${err && err.message ? err.message : err}\n`);
      process.exit(2);
    }
  );
}
