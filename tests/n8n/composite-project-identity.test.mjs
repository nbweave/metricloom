import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const contextCode = readFileSync(new URL('../../src/n8n/composite-context.code.js', import.meta.url), 'utf8');
const childNodes = {
  positions: ['All | Запустить Positions', 'Final Tasks | Positions не указаны'],
  traffic: ['All | Запустить Traffic', 'Final Tasks | Traffic не указан'],
  tasks: ['All | Запустить Tasks', 'All | Tasks не указаны']
};

function runContext({
  trackerName = 'example.test',
  positionsName = 'Display Label',
  positionsUrl,
  trafficUrl,
  trafficProperty,
  requestedProperty,
  usePositions = true,
  useTraffic = false,
  useTasks = true,
  tasksStatus = 'success',
  warnings = []
} = {}) {
  const nodes = {
    'All | Подготовить запуск': {
      positions_source_provided: usePositions,
      traffic_source_provided: useTraffic,
      tasks_source_provided: useTasks,
      gsc_property: requestedProperty,
      warnings
    }
  };
  const inputs = [
    ['positions', usePositions, { project_name: positionsName, analysis_context: { project_url: positionsUrl } }],
    ['traffic', useTraffic, {
      project_name: 'Search Console Label',
      analysis_context: { project_url: trafficUrl, site_property: trafficProperty }
    }],
    ['tasks', useTasks, { project_name: trackerName, status: tasksStatus }]
  ];
  for (const [type, selected, data] of inputs) {
    nodes[childNodes[type][selected ? 0 : 1]] = {
      status: 'success',
      source_provided: selected,
      ...data
    };
  }
  const result = runInNewContext(`(() => {\n${contextCode}\n})()`, {
    $: name => ({ first: () => ({ json: nodes[name] }) })
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  return structuredClone(result[0].json);
}

function assertAlignment(output, status) {
  const alignment = output.source_alignment.tasks;
  assert.equal(alignment.status, status);
  assert.deepEqual(output.report_context_v2.source_alignment.tasks, alignment);
  assert.equal(alignment.blocking, false);
  assert.equal(output.has_source_alignment_warning, status === 'different_name');
  if (status === 'different_name') {
    assert.match(alignment.message, /отличается от проекта итогового отчёта/);
    assert.ok(output.warnings.includes(alignment.message));
  } else {
    assert.equal(alignment.message, null);
  }
}

test('a website hostname matches the tracker title despite the Positions display label', () => {
  const positionsUrl = 'HTTPS://WWW.Example.Test.:8443/site?q=x#details';
  const output = runContext({
    trackerName: ' Example.TEST. ',
    positionsUrl,
    warnings: ['An unrelated warning']
  });
  assertAlignment(output, 'match');
  assert.equal(output.project_name, 'Display Label');
  assert.equal(output.project_url, positionsUrl);
  assert.deepEqual(output.warnings, ['An unrelated warning']);
});

test('an unrelated Topvisor label aligns with the bare tracker title through its site URL', () => {
  const output = runContext({
    positionsName: 'Alfa',
    positionsUrl: 'https://fleet-example.test',
    trackerName: 'fleet-example.test'
  });
  assertAlignment(output, 'match');
  assert.equal(output.project_name, 'Alfa');
  assert.deepEqual(output.warnings, []);
});

test('a Traffic property supplies domain evidence with or without a project URL', () => {
  for (const traffic of [
    { requestedProperty: 'sc-domain:example.test' },
    { trafficProperty: 'https://www.example.test/path/' },
    { trafficUrl: 'example.test' }
  ]) {
    assertAlignment(runContext({ usePositions: false, useTraffic: true, ...traffic }), 'match');
  }
});

test('multiple selected sources supply an exact match when their hosts agree', () => {
  assertAlignment(runContext({
    positionsUrl: 'https://www.example.test/',
    useTraffic: true,
    trafficUrl: 'https://example.test/account/',
    trafficProperty: 'sc-domain:EXAMPLE.test',
    requestedProperty: 'https://example.test/'
  }), 'match');
});

test('conflicting selected-source hosts keep the manual tracker warning', () => {
  for (const conflict of [
    { trafficUrl: 'https://other.test/' },
    { trafficProperty: 'sc-domain:blog.example.test' },
    { requestedProperty: 'https://example.test.other.test/' }
  ]) {
    assertAlignment(runContext({
      positionsUrl: 'example.test',
      useTraffic: true,
      ...conflict
    }), 'different_name');
  }
});

test('strong host conflicts take priority over overlapping legacy names', () => {
  assertAlignment(runContext({
    positionsName: 'blog.example.test',
    positionsUrl: 'https://blog.example.test'
  }), 'different_name');
  assertAlignment(runContext({
    positionsName: 'example.test',
    positionsUrl: 'https://example.test',
    useTraffic: true,
    requestedProperty: 'sc-domain:blog.example.test'
  }), 'different_name');
});

test('an unknown selected host leaves the old name decision unless another host disagrees', () => {
  const options = {
    useTraffic: true,
    positionsUrl: 'https://example.test'
  };
  assertAlignment(runContext(options), 'different_name');
  assertAlignment(runContext({ ...options, positionsName: 'Example.test positions' }), 'match');
  assertAlignment(runContext({
    ...options,
    positionsName: 'Example.test positions',
    positionsUrl: 'https://other.test'
  }), 'different_name');
});

test('unselected Traffic configuration cannot supply or veto evidence', () => {
  assertAlignment(runContext({
    positionsUrl: 'https://other.test',
    requestedProperty: 'sc-domain:example.test'
  }), 'different_name');
  assertAlignment(runContext({
    positionsUrl: 'https://example.test',
    trafficUrl: 'https://other.test',
    requestedProperty: 'sc-domain:other.test'
  }), 'match');
});

test('overlapping domains, parent domains and unrelated subdomains keep the warning', () => {
  for (const [trackerName, positionsUrl] of [
    ['example.test', 'https://example.test.other.test'],
    ['example.test', 'https://not-example.test'],
    ['example.test', 'https://example-test.test'],
    ['example.test', 'https://blog.example.test'],
    ['blog.example.test', 'https://example.test'],
    ['blog.example.test', 'https://shop.example.test']
  ]) {
    assertAlignment(runContext({ trackerName, positionsUrl }), 'different_name');
  }
  assertAlignment(runContext({
    trackerName: 'blog.example.test',
    positionsUrl: 'https://blog.example.test'
  }), 'match');
});

test('invalid source identities and tracker titles without an unambiguous hostname keep the warning', () => {
  for (const positionsUrl of [
    null,
    'FTP://example.test/',
    'https://example.test@other.test/',
    'https://other.test/path/example.test',
    'https://other.test/?redirect=https://example.test',
    'https://example.test:65536/',
    'https://other.test\\@example.test/',
    'https://%65xample.test/'
  ]) {
    assertAlignment(runContext({ positionsUrl }), 'different_name');
  }
  for (const trackerName of ['example.test or other.test', 'work@example.test', 'https://example.test/']) {
    assertAlignment(runContext({ trackerName, positionsUrl: 'https://example.test/' }), 'different_name');
  }
});

test('legacy name matches and alignment states are preserved', () => {
  assertAlignment(runContext({ trackerName: 'Дисплей', positionsName: 'ДИСПЛЕЙ' }), 'match');
  assertAlignment(runContext({
    trackerName: 'Display Label tracker',
    positionsUrl: 'https://other.test'
  }), 'match');
  assertAlignment(runContext({ positionsName: 'blog.example.test' }), 'match');
  assertAlignment(runContext({ trackerName: '...' }), 'unknown');
  assertAlignment(runContext({ trackerName: '' }), 'unknown');
  assertAlignment(runContext({ useTasks: false }), 'not_provided');
  assertAlignment(runContext({ tasksStatus: 'error' }), 'unavailable');
  assertAlignment(runContext({ usePositions: false }), 'tracker_only');
});
