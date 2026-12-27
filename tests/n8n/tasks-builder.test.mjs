// Public test lane for the tasks-normalize bundle generator,
// isolated test-workflow generator and node:vm DOUBLE runner.
// Requires only tracked files: no private workflow, no network, no n8n.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  REPO_ROOT as BUILDER_REPO_ROOT,
  DEFAULT_BUNDLE_PATH,
  DEFAULT_RECOGNIZER_PATH,
  DEFAULT_ADAPTER_PATH,
  FORBIDDEN_BUNDLE_PATTERNS,
  TARGET_NODE_NAME,
  CONTEXT_NODE_NAME,
  ASSERTION_NODE_NAME,
  ALLOWED_TEST_NODE_TYPES,
  SIDECAR_FIELD,
  buildBundle,
  buildBundleFromFiles,
  buildTestWorkflows,
  buildAssertionCode,
  TEST_NODE_NAMES,
  expandWorkflowCases,
  convertReferenceRows,
  scanForbidden,
  sha256,
  validateIsolatedWorkflow,
} from '../../tools/n8n/build-tasks-candidate.mjs';
import { runWorkflowVm, evaluateCondition, extractN8nExecuteOutput, ENGINE } from '../../tools/n8n/run-workflow-vm.mjs';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '../..');
const require = createRequire(import.meta.url);

const BUNDLE_FILE = path.join(REPO_ROOT, DEFAULT_BUNDLE_PATH);
const MINIMAL_WORKFLOW_FILE = path.join(REPO_ROOT, 'fixtures/n8n/minimal-workflow-fixture.json');
const CASES_FILE = path.join(REPO_ROOT, 'fixtures/n8n/tasks-adapter-cases.json');

const readText = (p) => fs.readFileSync(p, 'utf8');
const trackedBundle = () => readText(BUNDLE_FILE);
const casesPack = () => JSON.parse(readText(CASES_FILE));
const clone = (v) => JSON.parse(JSON.stringify(v));

// Public synthetic named-node snapshots for the assertion Code body. These are
// deliberately not engine evidence. The facade models the acquired 214/105/148
// contract without publishing those private Code bodies in a fixture.
function assertionSnapshots(caseId) {
  const spec = expandWorkflowCases(casesPack(), REPO_ROOT).included.find((c) => c.case_id === caseId);
  assert.ok(spec, caseId);
  spec.selected = true;
  const nodes = { [TEST_NODE_NAMES.context092]: clone(spec.context) };
  let finalizer;
  if (spec.expected.path === 'metadata_error') {
    finalizer = { ...clone(spec.context), report_type: 'tasks', status: 'error', report_url: null };
    nodes[TEST_NODE_NAMES.finalizeError104] = finalizer;
  } else {
    const adapter = require('../../src/n8n/tasks-adapter.js');
    const recognizer = require('../../src/tracker/tracker-recognition.js');
    const normalized = clone(adapter.runTasksNormalize(clone(spec.response), clone(spec.context), recognizer, {})[0].json);
    nodes[TARGET_NODE_NAME] = normalized;
    nodes[TEST_NODE_NAMES.read094] = clone(spec.response);
    finalizer = clone(normalized);
    if (normalized.status === 'error') nodes[TEST_NODE_NAMES.finalizeError104] = finalizer;
    else {
      const tc = normalized.tasks_context_v2;
      finalizer.analysis_context = {
        schema_version: tc.schema_version, source: tc.source, source_provided: true,
        project: tc.project, period: tc.period,
        completed: normalized.completed, waiting_client: normalized.waiting_client,
        waiting_client_groups: normalized.waiting_client_groups, next_plan: normalized.next_plan,
        counts: normalized.counts, metrics: normalized.metrics, status_groups: normalized.status_groups,
        current_tasks: tc.current_tasks, next_tasks: tc.next_tasks, warnings: normalized.warnings.filter(Boolean),
      };
      nodes[TEST_NODE_NAMES.finalize214] = finalizer;
    }
  }
  const response = {
    status: finalizer.status, error_code: finalizer.error_code, message: finalizer.message,
    stage: finalizer.stage, result_url: null, analysis_context: finalizer.analysis_context || null,
    warnings: (finalizer.warnings || []).filter(Boolean), ok: finalizer.status !== 'error', accepted: finalizer.status !== 'error',
  };
  nodes[TEST_NODE_NAMES.response105] = clone(response);
  nodes[TEST_NODE_NAMES.parent148] = { report_context_v2: {
    tasks: { status: response.status, source_provided: true, result_url: null, error_code: response.error_code || null,
      ...(response.analysis_context || {}), warnings: response.warnings },
    availability: { degraded: response.status === 'error', sources: { tasks: { selected: true } } },
    warnings: [],
  } };
  return { spec, nodes: clone(nodes) };
}

async function runAssertionSnapshot({ spec, nodes }) {
  const sandbox = vm.createContext({ __nodes: JSON.stringify(nodes) }, { codeGeneration: { strings: false, wasm: false } });
  const script = new vm.Script('const nodes = JSON.parse(__nodes); const $ = (name) => ({ isExecuted: name in nodes, first: () => ({ json: nodes[name] }) });\n' +
    '(async () => {\n' + buildAssertionCode(spec) + '\n})().then((items) => JSON.stringify(items[0].json));');
  return JSON.parse(await script.runInContext(sandbox, { timeout: 10000 }));
}

function inlineCases() {
  const { included } = expandWorkflowCases(casesPack(), REPO_ROOT);
  return included.filter((c) => c.response !== null && c.response_origin.kind !== 'tracked_reference_fixture');
}

// Executes the tasks-normalize Code body in a bare context, exactly as an n8n Code node body
// (wrapped in an async function) with only $input and $() doubles.
function runBundleInBareVm(code, response, ctx) {
  const sandbox = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  sandbox.__responseJson = JSON.stringify(response);
  sandbox.__ctxJson = JSON.stringify(ctx);
  const prelude =
    'const $input = { first: () => ({ json: JSON.parse(__responseJson) }), all: () => [{ json: JSON.parse(__responseJson) }] };\n' +
    `const $ = (name) => { if (name !== ${JSON.stringify(CONTEXT_NODE_NAME)}) throw new Error('unexpected lookup ' + name);` +
    ' return { first: () => ({ json: JSON.parse(__ctxJson) }) }; };\n';
  const script = new vm.Script(`${prelude}(async () => {\n${code}\n})().then((r) => JSON.stringify(r));`);
  return script.runInContext(sandbox, { timeout: 10000 }).then((s) => JSON.parse(s));
}

describe('tasks-normalize bundle', () => {
  test('tool and test agree on repository root', () => {
    assert.equal(BUILDER_REPO_ROOT, REPO_ROOT);
  });

  test('tracked bundle is fresh and byte-stable (regenerate with --bundle-only)', () => {
    const a = buildBundleFromFiles();
    const b = buildBundleFromFiles();
    assert.equal(a.code, b.code, 'bundle generation must be deterministic');
    assert.equal(trackedBundle(), a.code, 'tracked bundle is stale: run node tools/n8n/build-tasks-candidate.mjs --bundle-only');
  });

  test('header records source hashes and versions; sources embedded verbatim', () => {
    const code = trackedBundle();
    const recognizer = readText(path.join(REPO_ROOT, DEFAULT_RECOGNIZER_PATH));
    const adapter = readText(path.join(REPO_ROOT, DEFAULT_ADAPTER_PATH));
    assert.ok(code.includes(`recognizer: ${DEFAULT_RECOGNIZER_PATH} sha256=${sha256(recognizer)}`));
    assert.ok(code.includes(`adapter: ${DEFAULT_ADAPTER_PATH} sha256=${sha256(adapter)}`));
    assert.match(code, /TRACKER_RECOGNITION_VERSION=\S+/);
    assert.match(code, /TASKS_ADAPTER_VERSION=\S+/);
    assert.ok(code.includes(recognizer), 'recognizer source must be embedded verbatim');
    assert.ok(code.includes(adapter), 'adapter source must be embedded verbatim');
    assert.ok(code.includes(`$('${CONTEXT_NODE_NAME}').first().json`));
    assert.ok(code.includes('__tasksAdapter.runTasksNormalize(response, ctx, __trackerRecognizer, {})'));
  });

  test('bundle contains no forbidden host/module/eval tokens', () => {
    assert.deepEqual(scanForbidden(trackedBundle(), FORBIDDEN_BUNDLE_PATTERNS), []);
  });

  test('buildBundle rejects sources with forbidden tokens', () => {
    assert.throws(
      () => buildBundle({
        recognizerSource: "var TRACKER_RECOGNITION_VERSION = 'x'; var TRACKER_REAL_SCHEMA_CANDIDATE_VERSION = 'y';",
        adapterSource: "var TASKS_ADAPTER_VERSION = 'a'; var TASKS_SIDECAR_SCHEMA_VERSION = 'b'; require('fs');",
      }),
      /forbidden tokens/
    );
  });

  test('bundle runs in a bare vm context and matches the pure adapter core for every inline case', async () => {
    const code = trackedBundle();
    const recognizer = require('../../src/tracker/tracker-recognition.js');
    const adapter = require('../../src/n8n/tasks-adapter.js');
    const cases = inlineCases();
    assert.ok(cases.length >= 10, 'expected inline synthetic cases');
    for (const c of cases) {
      const items = await runBundleInBareVm(code, c.response, c.context);
      assert.ok(Array.isArray(items) && items.length === 1, `${c.case_id}: one item`);
      const json = items[0].json;
      assert.equal(json.report_type, 'tasks', c.case_id);
      assert.ok(['success', 'empty', 'error'].includes(json.status), `${c.case_id}: status ${json.status}`);
      assert.ok(json[SIDECAR_FIELD] && typeof json[SIDECAR_FIELD] === 'object', `${c.case_id}: sidecar present`);
      assert.deepEqual(JSON.parse(JSON.stringify(json)), json, `${c.case_id}: JSON-safe`);
      const direct = JSON.parse(JSON.stringify(
        adapter.runTasksNormalize(JSON.parse(JSON.stringify(c.response)), JSON.parse(JSON.stringify(c.context)), recognizer, {})
      ));
      assert.deepEqual(items, direct, `${c.case_id}: bundle output equals pure adapter output`);
    }
  });

  test('bundle normalizes both evidenced Tracker layouts to identical current and next tasks', async () => {
    const { response, context } = inlineCases().find((spec) => spec.case_id === 'N8N-TC-03A' && !spec.variant_id);
    const oldOrder = clone(response);
    const currentLink = 'https://example.invalid/synthetic-current';
    const nextLink = 'https://example.invalid/synthetic-next';
    oldOrder.values[4][5] = currentLink;
    oldOrder.values.at(-1)[5] = nextLink;
    const linkFirst = clone(oldOrder);
    for (const row of linkFirst.values) {
      if (row.length >= 5) [row[4], row[5]] = [row[5] ?? '', row[4]];
    }

    const code = trackedBundle();
    const [{ json: oldItem }] = await runBundleInBareVm(code, oldOrder, context);
    const [{ json: item }] = await runBundleInBareVm(code, linkFirst, context);
    const { [SIDECAR_FIELD]: evidence, ...report } = item;
    const { [SIDECAR_FIELD]: oldEvidence, ...oldReport } = oldItem;
    assert.equal(report.status, 'success');
    assert.deepEqual(report, oldReport);
    assert.equal(evidence.schema_resolution.task_status_col, 'F');
    assert.equal(evidence.schema_resolution.deliverable_ref_col, 'E');
    assert.equal(evidence.partition.column_schema.file_status_col, 'G');
    assert.deepEqual(evidence.partition.row_accounting, oldEvidence.partition.row_accounting);
    const currentTask = report.tasks_context_v2.current_tasks.find((row) => row.link === currentLink);
    assert.equal(currentTask.statuses.task, 'Выполнено');
    assert.equal(currentTask.statuses.file, 'Согласовано');
    assert.equal(report.tasks_context_v2.next_tasks[0].link, nextLink);
    assert.equal(report.tasks_context_v2.next_tasks[0].statuses.task, 'В работе');

    const schema = { ...evidence.schema_resolution.column_schema };
    const [{ json: corroborated }] = await runBundleInBareVm(code, linkFirst, {
      ...context, column_schema: schema,
    });
    assert.equal(corroborated.status, 'success');
    const [{ json: contradicted }] = await runBundleInBareVm(code, linkFirst, {
      ...context, column_schema: 'working_month_leading',
    });
    assert.equal(contradicted.error_code, 'TASK_PERIOD_AMBIGUOUS');

    for (const header of [
      [...linkFirst.values[0].slice(0, 4), '', 'Статус по задаче', 'Статус файла'],
      [...linkFirst.values[0].slice(0, 4), 'Ссылка на документ', '', 'Статус файла'],
      [...linkFirst.values[0].slice(0, 4), 'Ссылка на документ', 'Ссылка', 'Статус файла'],
    ]) {
      const partial = { ...linkFirst, values: [header, ...linkFirst.values.slice(1)] };
      for (const declared of [context, { ...context, column_schema: schema }]) {
        const [{ json: rejected }] = await runBundleInBareVm(code, partial, declared);
        assert.equal(rejected.error_code, 'TASK_PERIOD_AMBIGUOUS');
        assert.equal(rejected.tasks_ready, false);
      }
    }
  });

  test('bundle keeps the read-error envelope', async () => {
    const c = inlineCases().find((x) => x.response && x.response.error);
    assert.ok(c, 'fixture pack has a read-error case');
    const [{ json }] = await runBundleInBareVm(trackedBundle(), c.response, c.context);
    assert.equal(json.status, 'error');
    assert.equal(json.error_code, 'TASK_SHEET_READ_ERROR');
    assert.equal(json.tasks_ready, false);
    assert.equal(json.report_url, null);
  });
});

describe('isolated test workflows', () => {
  const build = () =>
    buildTestWorkflows({
      baseline: JSON.parse(readText(MINIMAL_WORKFLOW_FILE)),
      bundleCode: trackedBundle(),
      casesPack: casesPack(),
      repoRoot: REPO_ROOT,
    });

  test('every workflow is inactive, credential-free and uses only proven node types', () => {
    const { workflows, manifest } = build();
    assert.ok(workflows.length >= 20);
    const ids = new Set();
    for (const { workflow: wf } of workflows) {
      assert.equal(wf.active, false);
      assert.deepEqual(wf.settings, { executionOrder: 'v1' });
      assert.equal(wf.id.length, 16);
      assert.ok(!ids.has(wf.id), 'unique ids');
      ids.add(wf.id);
      for (const n of wf.nodes) {
        assert.equal(ALLOWED_TEST_NODE_TYPES[n.type], n.typeVersion, `${wf.id} ${n.name} ${n.type}`);
        assert.ok(!('credentials' in n), `${wf.id} ${n.name} has no credentials`);
        assert.ok(!/httpRequest|googleDrive|googleSheets|webhook|respondToWebhook|executeWorkflow|langchain|openAi|dataTable/i.test(n.type));
      }
      assert.equal(wf.nodes.filter((n) => n.type === 'n8n-nodes-base.manualTrigger').length, 1);
      assert.equal(wf.nodes.find((n) => n.name === TARGET_NODE_NAME).parameters.jsCode, trackedBundle());
      assert.ok(wf.nodes.some((n) => n.name === ASSERTION_NODE_NAME));
      assert.ok(!wf.nodes.some((n) => n.name === 'Unrelated | Node'));
      assert.deepEqual(validateIsolatedWorkflow(wf, { bundleCode: trackedBundle() }).problems, []);
    }
    for (const ex of manifest.excluded_cases) assert.match(ex.reason, /adapter options/);
  });

  test('generation is deterministic', () => {
    assert.equal(JSON.stringify(build().workflows), JSON.stringify(build().workflows));
  });

  test('validator rejects credentials, active workflows and network node types', () => {
    const { workflows } = build();
    const wf = JSON.parse(JSON.stringify(workflows[0].workflow));
    wf.active = true;
    wf.nodes[1].credentials = { googleSheetsOAuth2Api: { id: 'X', name: 'X' } };
    wf.nodes.push({ id: 'x', name: 'Net', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.4, position: [0, 0], parameters: { url: 'https://example.invalid' } });
    const v = validateIsolatedWorkflow(wf);
    assert.equal(v.ok, false);
    assert.ok(v.problems.some((p) => /active/.test(p)));
    assert.ok(v.problems.some((p) => /credentials/.test(p)));
    assert.ok(v.problems.some((p) => /httpRequest/.test(p)));
  });

  test('reference rows convert to FORMATTED_VALUE arrays with trimmed trailing cells', () => {
    assert.deepEqual(convertReferenceRows([{ cells: { A: 'a', C: 'c' } }, ['x', '', ''], { cells: {} }], 'plan'), [['a', '', 'c'], ['x'], []]);
    assert.deepEqual(convertReferenceRows([['a', '', '', '', '', '', '', '', '', '', 'k', 'L']], 'tracker')[0].length, 11);
  });
});

describe('generated assertion Code body corruption detection', () => {
  test('unchanged task, plan, paired Tracker and metadata-error snapshots pass', async () => {
    for (const id of ['N8N-TC-10B', 'N8N-TC-01-2026-09', 'N8N-TC-01-2026-11',
      'N8N-TC-02', 'N8N-TC-02-K-overlay', 'N8N-TC-07A', 'N8N-TC-07C', 'N8N-TC-12-metadata-error']) {
      const summary = await runAssertionSnapshot(assertionSnapshots(id));
      assert.equal(summary.passed, true, `${id}: ${summary.failed_checks.join(', ')}`);
      const text = JSON.stringify(summary);
      assert.ok(!/SYN задача|Task-SYN-|https:\/\//.test(text), 'summary omits task prose and links');
    }
  });

  function mutatePlanEvidence(snapshots, mutate) {
    const sidecar = snapshots.nodes[TARGET_NODE_NAME][SIDECAR_FIELD];
    mutate(sidecar);
    snapshots.nodes[TEST_NODE_NAMES.finalize214][SIDECAR_FIELD] = clone(sidecar);
  }

  function currentTaskContexts(snapshots) {
    const nodes = snapshots.nodes;
    return [nodes[TARGET_NODE_NAME].tasks_context_v2,
      nodes[TEST_NODE_NAMES.finalize214].analysis_context,
      nodes[TEST_NODE_NAMES.response105].analysis_context,
      nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks];
  }

  test('named Plan fixture validates the two current and four next source blocks', async () => {
    const snapshots = assertionSnapshots('N8N-TC-01-2026-09');
    const evidence = snapshots.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].automatic_plan_selection;
    assert.deepEqual(evidence.current.selected_blocks.map((b) => b.banner_row_number), [116, 145]);
    assert.deepEqual(evidence.next.selected_blocks.map((b) => b.banner_row_number), [58, 72, 97, 101]);
    const result = await runAssertionSnapshot(snapshots);
    assert.equal(result.passed, true, result.failed_checks.join(', '));
    assert.ok(result.checks.some((c) => c.name === 'expected_ledger_counts.banner_plus_in_block_content_row_count' && c.ok));
  });

  const corruptions = [
    ['same-length empty current tasks', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.current_tasks = s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.current_tasks.map(() => ({})); }, 'parent148_current_tasks_exact'],
    ['deleted next tasks', 'N8N-TC-10B', (s) => { delete s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.next_tasks; }, 'parent148_next_tasks_exact'],
    ['changed nested task status', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.current_tasks[1].statuses.task = 'corrupt'; }, 'parent148_current_tasks_exact'],
    ['changed next task date', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.next_tasks[0].dates.start = null; }, 'parent148_next_tasks_exact'],
    ['missing required field across every hop', 'N8N-TC-10B', (s) => {
      for (const tasks of [s.nodes[TARGET_NODE_NAME].tasks_context_v2.current_tasks,
        s.nodes[TEST_NODE_NAMES.finalize214].analysis_context.current_tasks,
        s.nodes[TEST_NODE_NAMES.response105].analysis_context.current_tasks,
        s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.current_tasks]) delete tasks[0].statuses.file;
    }, 'current_tasks_required_fields'],
    ['empty finalizer sidecar', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.finalize214][SIDECAR_FIELD] = {}; }, 'sidecar_carried_to_finalizer'],
    ['changed finalizer context', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.finalize214].analysis_context.next_tasks = []; }, 'analysis_context_95_to_214_exact'],
    ['changed node105 context', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.response105].analysis_context.project.name = 'corrupt'; }, 'analysis_context_214_to_105_exact'],
    ['changed parent facade period', 'N8N-TC-10B', (s) => { s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.period.current_from = 'corrupt'; }, 'parent148_consumes_analysis_context'],
    ['empty recognition partition', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition = {}; }, 'expected_counts.task_rows'],
    ['wrong raw row length', 'N8N-TC-02-K-overlay', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].raw_ledger.rows[2].raw_length--; }, 'raw_ledger_source_coordinates_exact'],
    ['wrong absolute row', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].raw_ledger.rows[2].row_number = 1; }, 'raw_ledger_source_coordinates_exact'],
    ['wrong K coordinate', 'N8N-TC-02-K-overlay', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].raw_ledger.rows[2].populated_coordinates.find((p) => p.col_letter === 'K').a1 = 'K1'; }, 'raw_ledger_source_coordinates_exact'],
    ['lost short-row evidence', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].raw_ledger.short_row_numbers = []; }, 'raw_ledger_source_coordinates_exact'],
    ['wrong task count', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks[0].task_bearing_row_count--; }, 'expected_counts.task_rows'],
    ['wrong date-pair count', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks[0].complete_date_pair_count--; }, 'expected_counts.complete_date_pairs'],
    ['wrong undated count', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks[0].undated_task_row_count--; }, 'expected_counts.undated_tasks'],
    ['fabricated paired-heading year', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks[0].heading.calendar_year = 2026; }, 'reference_paired_headings'],
    ['lost trailing stub', 'N8N-TC-02', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks.at(-1).is_trailing_empty_stub = false; }, 'reference_trailing_stub'],
    ['lost plan boundary', 'N8N-TC-01-2026-09', (s) => { s.nodes[TARGET_NODE_NAME][SIDECAR_FIELD].partition.blocks.splice(2, 1); }, 'reference_plan_boundaries'],
    ['wrong named Plan block ownership with an otherwise exact row', 'N8N-TC-01-2026-09', (s) => {
      mutatePlanEvidence(s, ({ mapped_row_coordinates: mapped }) => {
        mapped.current.at(-1).banner_row_number = mapped.current_marker_row_number;
      });
    }, 'mapped_current_source_coordinates'],
    ['cross-period coordinate from a valid next block', 'N8N-TC-01-2026-09', (s) => {
      mutatePlanEvidence(s, ({ mapped_row_coordinates: mapped }) => {
        mapped.current[0] = clone(mapped.next[0]);
      });
    }, 'mapped_current_source_coordinates'],
    ['out-of-order coordinates in the named Plan merged slice', 'N8N-TC-01-2026-09', (s) => {
      mutatePlanEvidence(s, ({ mapped_row_coordinates: mapped }) => {
        [mapped.current[0], mapped.current[1]] = [mapped.current[1], mapped.current[0]];
      });
    }, 'mapped_current_source_coordinates'],
    ['named Plan row omitted from both mapping and all public contexts', 'N8N-TC-01-2026-09', (s) => {
      const row = currentTaskContexts(s)[0].current_tasks.at(-1).source_order;
      mutatePlanEvidence(s, ({ mapped_row_coordinates: mapped }) => {
        mapped.current = mapped.current.filter((r) => r.row_number !== row);
      });
      for (const context of currentTaskContexts(s)) {
        context.current_tasks = context.current_tasks.filter((task) => task.source_order !== row);
      }
    }, 'mapped_current_public_task_rows'],
    ['named Plan link changed in every context', 'N8N-TC-01-2026-09', (s) => {
      for (const context of currentTaskContexts(s)) context.current_tasks.at(-1).link = 'https://example.invalid/replaced';
    }, 'mapped_current_public_task_rows'],
    ['named Plan supplemental boundary claims extra rows', 'N8N-TC-01-2026-09', (s) => {
      mutatePlanEvidence(s, ({ automatic_plan_selection: selection }) => {
        selection.next.selected_blocks[0].block_end_row++;
      });
    }, 'mapped_next_selected_blocks'],
    ['named Plan subgroup claims the primary month role', 'N8N-TC-01-2026-09', (s) => {
      mutatePlanEvidence(s, ({ automatic_plan_selection: selection }) => {
        selection.current.selected_blocks.at(-1).selection_basis = 'explicit_named_month';
      });
    }, 'mapped_current_selected_blocks'],
    ['unavailable named Plan next period claims a mapped row', 'N8N-TC-01-2026-11', (s) => {
      mutatePlanEvidence(s, ({ mapped_row_coordinates: mapped }) => {
        mapped.next = [clone(mapped.current[0])];
      });
    }, 'mapped_next_source_coordinates'],
    ['named Plan fixture ledger expectation disagrees with the block catalog', 'N8N-TC-01-2026-09', (s) => {
      s.spec.expected.ledger_counts.banner_plus_in_block_content_row_count--;
    }, 'expected_ledger_counts.banner_plus_in_block_content_row_count'],
    ['unknown numeric count requirement', 'N8N-TC-02', (s) => { s.spec.expected.counts.unimplemented_count = 0; }, 'expected_counts.unimplemented_count'],
    ['unknown structural requirement', 'N8N-TC-02', (s) => { s.spec.expected.sidecar.unimplemented_field = true; }, 'supported_sidecar_expectation.unimplemented_field'],
    ['recognizer executes after metadata failure', 'N8N-TC-12-metadata-error', (s) => { s.nodes[TARGET_NODE_NAME] = {}; }, 'metadata_error_routing'],
    ['metadata error code changed', 'N8N-TC-12-metadata-error', (s) => { s.nodes[TEST_NODE_NAMES.response105].error_code = 'TASKS_ERROR'; }, 'metadata_error_envelope'],
  ];
  for (const [label, id, mutate, failedCheck] of corruptions) {
    test(`fails on ${label}`, async () => {
      const snapshots = assertionSnapshots(id);
      mutate(snapshots);
      const summary = await runAssertionSnapshot(snapshots);
      assert.equal(summary.passed, false, label);
      assert.ok(summary.failed_checks.includes(failedCheck), `${label}: ${summary.failed_checks.join(', ')}`);
    });
  }

  test('node148 warning replacement follows its deliberate facade transformation', async () => {
    const s = assertionSnapshots('N8N-TC-10B');
    s.nodes[TEST_NODE_NAMES.response105].warnings = ['SYN facade warning'];
    s.nodes[TEST_NODE_NAMES.parent148].report_context_v2.tasks.warnings = ['SYN facade warning'];
    const summary = await runAssertionSnapshot(s);
    assert.equal(summary.passed, true, summary.failed_checks.join(', '));
  });

  test('metadata fixture generates the existing real IF error route without recognition', async () => {
    const spec = expandWorkflowCases(casesPack(), REPO_ROOT).included.find((c) => c.expected.path === 'metadata_error');
    assert.equal(spec.response, null);
    const { workflows } = buildTestWorkflows({ baseline: JSON.parse(readText(MINIMAL_WORKFLOW_FILE)),
      bundleCode: buildBundleFromFiles().code, casesPack: { cases: [casesPack().cases.find((c) => c.case_id === spec.case_id)] }, repoRoot: REPO_ROOT });
    const r = await runWorkflowVm(workflows[0].workflow);
    assert.equal(r.finished, true, r.error || '');
    assert.ok(r.executed_nodes.includes(TEST_NODE_NAMES.finalizeError104));
    assert.ok(r.executed_nodes.includes(TEST_NODE_NAMES.response105));
    assert.ok(r.executed_nodes.includes(TEST_NODE_NAMES.parent148));
    assert.ok(!r.executed_nodes.includes(TARGET_NODE_NAME));
    assert.ok(!r.executed_nodes.includes(TEST_NODE_NAMES.finalize214));
  });
});

describe('node:vm double runner', () => {
  test('IF condition semantics follow strict type validation', () => {
    const opts = { caseSensitive: true, typeValidation: 'strict' };
    assert.equal(evaluateCondition({ operator: { type: 'string', operation: 'equals' } }, opts, 'true', 'true'), true);
    assert.equal(evaluateCondition({ operator: { type: 'string', operation: 'equals' } }, opts, 'false', 'true'), false);
    assert.equal(evaluateCondition({ operator: { type: 'string', operation: 'notEmpty' } }, opts, '', ''), false);
    assert.equal(evaluateCondition({ operator: { type: 'boolean', operation: 'true' } }, opts, true, ''), true);
    assert.throws(() => evaluateCondition({ operator: { type: 'boolean', operation: 'true' } }, opts, 'true', ''), /Wrong type/);
  });

  test('extracts the assertion node from real n8n execute stdout (parser only, synthetic text)', () => {
    const exec = {
      data: { resultData: { runData: {
        'Manual Trigger': [{ executionStatus: 'success', data: { main: [[{ json: {} }]] } }],
        [ASSERTION_NODE_NAME]: [{ executionStatus: 'success', data: { main: [[{ json: { case_id: 'SYN', passed: true } }]] } }],
      }, lastNodeExecuted: ASSERTION_NODE_NAME } },
      mode: 'cli', status: 'success', finished: true,
    };
    const stdout = 'Registered runner "JS Task Runner"\n' + JSON.stringify(exec, null, 2) + '\n';
    const x = extractN8nExecuteOutput(stdout);
    assert.equal(x.engine, 'n8n-cli-execute-output');
    assert.equal(x.real_engine_pass, true);
    assert.deepEqual(x.assertion, { case_id: 'SYN', passed: true });
    exec.finished = false;
    assert.equal(extractN8nExecuteOutput(JSON.stringify(exec, null, 2)).real_engine_pass, false);
    assert.throws(() => extractN8nExecuteOutput('"--id" has to be set!\n'), /no execution JSON/);
  });

  test('executes a generated workflow graph and reports the assertion node, labelled as a double', async () => {
    const { workflows } = buildTestWorkflows({
      baseline: JSON.parse(readText(MINIMAL_WORKFLOW_FILE)),
      bundleCode: trackedBundle(),
      casesPack: casesPack(),
      repoRoot: REPO_ROOT,
    });
    const selected = workflows.find(({ workflow }) => !workflow.nodes.some((n) => n.name === 'All | Запустить Positions'));
    const r = await runWorkflowVm(selected.workflow);
    assert.equal(r.engine, ENGINE);
    assert.equal(r.engine, 'node-vm-double');
    assert.match(r.engine_disclaimer, /Not n8n/);
    assert.equal(r.finished, true, r.error || '');
    assert.ok(r.executed_nodes.includes(TARGET_NODE_NAME));
    assert.ok(r.assertion && typeof r.assertion === 'object');
    assert.equal(r.assertion.synthetic, true);
    assert.equal(r.assertion.observed.sidecar_present_at_95, true);
    assert.ok(Array.isArray(r.assertion.checks) && r.assertion.checks.length > 5);
  });
});
