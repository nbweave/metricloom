#!/usr/bin/env node
// Local node:vm test double runner for isolated synthetic n8n workflows.
//
// THIS IS NOT n8n. It walks the workflow connections and executes Code nodes inside
// node:vm with narrow $input / $() / $execution doubles, evaluating IF v2.2
// conditions (string equals/notEmpty, boolean true/false under strict type validation).
// Every result is labelled engine:'node-vm-double'.
//
// Usage:
//   node tools/n8n/run-workflow-vm.mjs <workflow.json | suite.json | directory> [--out <file>]
//        [--assert-node "Tasks | Assertions"] [--timeout-ms 10000]
// Exit code: 0 when every workflow finished and its assertion node reported passed:true.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ENGINE = 'node-vm-double';
export const ENGINE_DISCLAIMER =
  'Not n8n: node:vm execution of the workflow graph with $input/$()/$execution doubles.';
export const DEFAULT_ASSERT_NODE = 'Tasks | Assertions';
const MAX_NODE_EXECUTIONS = 500;

const SUPPORTED = Object.freeze({
  'n8n-nodes-base.manualTrigger': [1],
  'n8n-nodes-base.code': [2],
  'n8n-nodes-base.if': [2.2],
});

function makeLookup(workflow, runData) {
  const names = new Set((workflow.nodes || []).map((n) => n.name));
  // Returns a JSON string of the first output of the latest run, '' for an unexecuted node,
  // and null for a node that does not exist in the workflow.
  return function lookup(name) {
    if (!names.has(name)) return null;
    const runs = runData.get(name);
    if (!runs || runs.length === 0) return '';
    const last = runs[runs.length - 1];
    return JSON.stringify((last[0] || []).map((i) => i.json));
  };
}

const PRELUDE = `
const $ = (name) => {
  const raw = __lookup(String(name));
  if (raw === null) throw new Error('Referenced node does not exist: ' + name);
  const executed = raw !== '';
  const items = executed ? JSON.parse(raw).map((json) => ({ json })) : [];
  const need = () => { if (!executed) throw new Error('Referenced node is unexecuted: ' + name); };
  return {
    isExecuted: executed,
    first: () => { need(); return items[0]; },
    last: () => { need(); return items[items.length - 1]; },
    all: () => { need(); return items; },
    get item() { need(); return items[0]; },
  };
};
const $execution = Object.freeze({ id: __executionId, mode: 'manual' });
const $workflow = Object.freeze({ id: __workflowId, name: __workflowName, active: false });
const console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
`;

function createSandbox(workflow, runData, extra, executionId) {
  return vm.createContext(
    {
      __lookup: makeLookup(workflow, runData),
      __executionId: executionId,
      __workflowId: String(workflow.id || ''),
      __workflowName: String(workflow.name || ''),
      ...extra,
    },
    { codeGeneration: { strings: false, wasm: false } }
  );
}

async function runCodeNode(workflow, node, inputItems, runData, opts) {
  const params = node.parameters || {};
  const mode = params.mode || 'runOnceForAllItems';
  if (mode !== 'runOnceForAllItems') throw new Error(`Code node ${node.name}: unsupported mode ${mode}`);
  const sandbox = createSandbox(workflow, runData, { __inputJson: JSON.stringify(inputItems.map((i) => i.json)) }, opts.executionId);
  const source =
    PRELUDE +
    `const $input = (() => { const items = JSON.parse(__inputJson).map((json) => ({ json }));
  return { all: () => items, first: () => items[0], last: () => items[items.length - 1], get item() { return items[0]; } }; })();\n` +
    `(async () => {\n${params.jsCode}\n})().then((r) => JSON.stringify(r === undefined ? null : r));`;
  const script = new vm.Script(source, { filename: `${node.name}.code.js` });
  const serialized = await script.runInContext(sandbox, { timeout: opts.timeoutMs });
  const result = JSON.parse(serialized);
  if (!Array.isArray(result)) throw new Error(`Code node ${node.name} did not return an array`);
  return result.map((item, i) => {
    if (item && typeof item === 'object' && !Array.isArray(item) && item.json && typeof item.json === 'object') {
      return { json: item.json };
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) return { json: item };
    throw new Error(`Code node ${node.name} returned a non-object item at index ${i}`);
  });
}

function evaluateValue(raw, workflow, runData, itemJson, opts) {
  if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;
  const body = raw.slice(1);
  const m = body.match(/^\s*\{\{([\s\S]*)\}\}\s*$/);
  if (!m) throw new Error(`unsupported expression form: ${body.slice(0, 40)}`);
  const sandbox = createSandbox(workflow, runData, { __itemJson: JSON.stringify(itemJson) }, opts.executionId);
  const source = PRELUDE + `const $json = JSON.parse(__itemJson);\nJSON.stringify({ v: (${m[1]}) });`;
  const out = new vm.Script(source, { filename: 'if-expression.js' }).runInContext(sandbox, { timeout: opts.timeoutMs });
  return JSON.parse(out).v;
}

function typeOfValue(v) {
  if (v === null || v === undefined) return 'null';
  return Array.isArray(v) ? 'array' : typeof v;
}

export function evaluateCondition(cond, options, left, right) {
  const op = cond.operator || {};
  const strict = (options && options.typeValidation) === 'strict';
  const caseSensitive = !options || options.caseSensitive !== false;
  if (op.type === 'string') {
    if (strict && typeOfValue(left) !== 'string') throw new Error(`Wrong type: '${typeOfValue(left)}' is not a string`);
    const l = String(left ?? '');
    const r = String(right ?? '');
    const L = caseSensitive ? l : l.toLowerCase();
    const R = caseSensitive ? r : r.toLowerCase();
    switch (op.operation) {
      case 'equals': return L === R;
      case 'notEquals': return L !== R;
      case 'notEmpty': return l.length > 0;
      case 'empty': return l.length === 0;
      default: throw new Error(`unsupported string operation ${op.operation}`);
    }
  }
  if (op.type === 'boolean') {
    if (strict && typeOfValue(left) !== 'boolean') throw new Error(`Wrong type: '${typeOfValue(left)}' is not a boolean`);
    switch (op.operation) {
      case 'true': return left === true;
      case 'false': return left === false;
      default: throw new Error(`unsupported boolean operation ${op.operation}`);
    }
  }
  throw new Error(`unsupported operator type ${op.type}`);
}

function runIfNode(workflow, node, inputItems, runData, opts) {
  const conds = (node.parameters && node.parameters.conditions) || {};
  const list = Array.isArray(conds.conditions) ? conds.conditions : [];
  const combinator = conds.combinator || 'and';
  if (list.length === 0) throw new Error(`IF node ${node.name} has no conditions`);
  const trueItems = [];
  const falseItems = [];
  for (const item of inputItems) {
    const results = list.map((c) => {
      const left = evaluateValue(c.leftValue, workflow, runData, item.json, opts);
      const right = evaluateValue(c.rightValue, workflow, runData, item.json, opts);
      return evaluateCondition(c, conds.options, left, right);
    });
    const pass = combinator === 'or' ? results.some(Boolean) : results.every(Boolean);
    (pass ? trueItems : falseItems).push({ json: item.json });
  }
  return [trueItems, falseItems];
}

export async function runWorkflowVm(workflow, { timeoutMs = 10000, executionId = 'VM-DOUBLE-0001', assertNode = DEFAULT_ASSERT_NODE } = {}) {
  const byName = new Map((workflow.nodes || []).map((n) => [n.name, n]));
  const runData = new Map();
  const order = [];
  let executions = 0;
  const opts = { timeoutMs, executionId };
  const result = {
    engine: ENGINE,
    engine_disclaimer: ENGINE_DISCLAIMER,
    workflow_id: workflow.id || null,
    workflow_name: workflow.name || null,
    finished: false,
    status: 'error',
    error: null,
    executed_nodes: order,
    last_node_executed: null,
    assertion: null,
  };

  async function execute(name, inputItems) {
    if (++executions > MAX_NODE_EXECUTIONS) throw new Error('node execution limit exceeded');
    const node = byName.get(name);
    if (!node) throw new Error(`connection to unknown node ${name}`);
    const versions = SUPPORTED[node.type];
    if (!versions || !versions.includes(node.typeVersion)) {
      throw new Error(`unsupported node ${name}: ${node.type} v${node.typeVersion}`);
    }
    if (node.credentials) throw new Error(`node ${name} has credentials; refusing`);
    let outputs;
    try {
      if (node.type === 'n8n-nodes-base.manualTrigger') outputs = [[{ json: {} }]];
      else if (node.type === 'n8n-nodes-base.code') outputs = [await runCodeNode(workflow, node, inputItems, runData, opts)];
      else outputs = runIfNode(workflow, node, inputItems, runData, opts);
    } catch (err) {
      const e = new Error(`node "${name}" failed: ${err && err.message ? err.message : err}`);
      e.nodeName = name;
      throw e;
    }
    // JSON transport between nodes, as stored execution data would be.
    outputs = JSON.parse(JSON.stringify(outputs));
    if (!runData.has(name)) runData.set(name, []);
    runData.get(name).push(outputs);
    order.push(name);
    result.last_node_executed = name;
    const conns = (workflow.connections && workflow.connections[name] && workflow.connections[name].main) || [];
    for (let o = 0; o < outputs.length; o++) {
      if (!outputs[o] || outputs[o].length === 0) continue;
      for (const c of conns[o] || []) await execute(c.node, outputs[o]);
    }
  }

  try {
    const triggers = (workflow.nodes || []).filter((n) => n.type === 'n8n-nodes-base.manualTrigger');
    if (triggers.length !== 1) throw new Error(`expected exactly one manual trigger, found ${triggers.length}`);
    if (workflow.active !== false) throw new Error('workflow is not inactive');
    await execute(triggers[0].name, []);
    result.finished = true;
    result.status = 'success';
  } catch (err) {
    result.error = err && err.message ? err.message : String(err);
  }
  const assertRuns = runData.get(assertNode);
  if (assertRuns && assertRuns.length) {
    const items = assertRuns[assertRuns.length - 1][0] || [];
    result.assertion = items.length ? items[0].json : null;
  }
  result.run_data_node_names = [...runData.keys()];
  result.run_data_json_bytes = Buffer.byteLength(JSON.stringify([...runData.entries()]), 'utf8');
  return result;
}

// Parses the stdout of a REAL `n8n execute --id=<id> --rawOutput` run (log lines followed by
// the execution JSON) and extracts the assertion node output. This does not execute anything.
export function extractN8nExecuteOutput(stdoutText, assertNode = DEFAULT_ASSERT_NODE) {
  const lines = stdoutText.split(/\r?\n/);
  let parsed = null;
  for (let i = 0; i < lines.length && !parsed; i++) {
    if (lines[i] !== '{') continue;
    try {
      parsed = JSON.parse(lines.slice(i).join('\n'));
    } catch {
      // keep scanning
    }
  }
  if (!parsed) throw new Error('no execution JSON object found in n8n stdout');
  const runData = (parsed.data && parsed.data.resultData && parsed.data.resultData.runData) || {};
  const runs = runData[assertNode] || [];
  const last = runs.length ? runs[runs.length - 1] : null;
  const item = last && last.data && last.data.main && last.data.main[0] && last.data.main[0][0];
  return {
    engine: 'n8n-cli-execute-output',
    source_note: 'Parsed from real n8n execute stdout; validity depends on the isolated runtime that produced it.',
    finished: parsed.finished === true,
    status: parsed.status ?? null,
    mode: parsed.mode ?? null,
    last_node_executed: (parsed.data && parsed.data.resultData && parsed.data.resultData.lastNodeExecuted) || null,
    execution_error: (parsed.data && parsed.data.resultData && parsed.data.resultData.error && parsed.data.resultData.error.message) || null,
    executed_nodes: Object.keys(runData),
    assertion_node_status: last ? last.executionStatus ?? null : null,
    assertion: item ? item.json : null,
    real_engine_pass:
      parsed.finished === true && parsed.status === 'success' && Boolean(item && item.json && item.json.passed === true),
  };
}

function loadWorkflows(target) {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    return fs
      .readdirSync(target)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => JSON.parse(fs.readFileSync(path.join(target, f), 'utf8')));
  }
  const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
  return Array.isArray(parsed) ? parsed : [parsed];
}

export function summarize(r) {
  const a = r.assertion || {};
  return {
    engine: r.engine,
    workflow_id: r.workflow_id,
    case_id: a.case_id ?? null,
    variant_id: a.variant_id ?? null,
    finished: r.finished,
    status: r.status,
    error: r.error,
    passed: a.passed === true,
    failed_checks: a.failed_checks ?? null,
    observed: a.observed
      ? {
          status: a.observed.status,
          error_code: a.observed.error_code,
          tasks_ready: a.observed.tasks_ready,
          counts: a.observed.counts,
          reason_code: a.observed.reason_code,
          outcome_kind: a.observed.outcome_kind,
          row_accounting: a.observed.row_accounting,
        }
      : null,
    advisory: a.advisory ?? null,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let target = null;
  let outFile = null;
  let assertNode = DEFAULT_ASSERT_NODE;
  let timeoutMs = 10000;
  if (argv[0] === '--extract-n8n-output') {
    if (!argv[1]) throw new Error('usage: run-workflow-vm.mjs --extract-n8n-output <n8n-execute-stdout.txt>');
    const extracted = extractN8nExecuteOutput(fs.readFileSync(path.resolve(argv[1]), 'utf8'), argv[2] || DEFAULT_ASSERT_NODE);
    process.stdout.write(JSON.stringify(extracted, null, 2) + '\n');
    return extracted.real_engine_pass ? 0 : 1;
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') outFile = argv[++i];
    else if (a === '--assert-node') assertNode = argv[++i];
    else if (a === '--timeout-ms') timeoutMs = Number(argv[++i]);
    else if (!target) target = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!target) throw new Error('usage: run-workflow-vm.mjs <workflow.json|suite.json|dir> [--out file] [--assert-node name]');
  const workflows = loadWorkflows(path.resolve(target));
  const results = [];
  for (const wf of workflows) results.push(await runWorkflowVm(wf, { timeoutMs, assertNode }));
  const report = {
    engine: ENGINE,
    engine_disclaimer: ENGINE_DISCLAIMER,
    node_version: process.version,
    workflow_count: results.length,
    passed_count: results.filter((r) => r.finished && r.assertion && r.assertion.passed === true).length,
    results: results.map((r) => ({ ...summarize(r), executed_nodes: r.executed_nodes, assertion: r.assertion })),
  };
  const text = JSON.stringify(report, null, 2) + '\n';
  if (outFile) fs.writeFileSync(path.resolve(outFile), text);
  process.stdout.write(
    JSON.stringify({ engine: ENGINE, workflow_count: report.workflow_count, passed_count: report.passed_count, results: results.map(summarize) }, null, 2) + '\n'
  );
  return report.passed_count === report.workflow_count ? 0 : 1;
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
