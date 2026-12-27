import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const patchSource = readFileSync(new URL('../../src/n8n/positions-gsc-format.code.js', import.meta.url), 'utf8');

const preparedName = 'Подготовить Google Sheet позиций';
const createdName = 'Google Sheets | создать отчёт';
const addedName = 'Positions | HTTP | добавить листы';
const formattedName = 'Подготовить форматирование Google Sheet';
const errorHandler = 'Async | Подготовить контролируемую ошибку';

function run(source, input, named) {
  const items = runInNewContext(`(function () {\n${source}\n})()`, {
    $input: { first: () => input },
    $: name => {
      assert.ok(Object.hasOwn(named, name), `Unexpected named lookup ${name}`);
      return { first: () => named[name] };
    }
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  assert.equal(items.length, 1);
  return JSON.parse(JSON.stringify(items[0]));
}

test('query style uses decimal positions and a signed position change over its data rows', () => {
  const calls = [];
  runInNewContext(patchSource, {
    spec: { type: 'gsc_queries' },
    sheetId: 17,
    size: { rows: 5, columns: 4 },
    COLORS: { headerGray: 'header color', queryGray: 'query color' },
    setColumnWidth: (...args) => calls.push(['width', ...args]),
    fillRange: (...args) => calls.push(['fill', ...args]),
    numberFormat: (...args) => calls.push(['number', ...args])
  });
  assert.deepEqual(calls, [
    ['width', 17, 0, 1, 360],
    ['width', 17, 1, 4, 175],
    ['fill', 17, 0, 2, 0, 4, 'header color'],
    ['fill', 17, 2, 5, 0, 1, 'query color'],
    ['number', 17, 2, 5, 1, 3, '0.00'],
    ['number', 17, 2, 5, 3, 4, '+0.00;-0.00;0.00']
  ]);
});

test('query style has no effect on the existing spec types', () => {
  for (const type of ['summary', 'topvisor_region', 'gsc_period']) {
    runInNewContext(patchSource, { spec: { type } });
  }
});

test('current-only GSC detail formats current positions and its TOP block without comparison formats', () => {
  const calls = [];
  runInNewContext(patchSource, {
    spec: { type: 'gsc_queries', filter_columns: 2, query_rows: 3, top_block_rows: [2], coverage_row: 10 },
    sheetId: 17, size: { rows: 11, columns: 4 },
    COLORS: { headerGray: 'header', queryGray: 'query', mauve: 'top' },
    setColumnWidth: (...args) => calls.push(['width', ...args]),
    fillRange: (...args) => calls.push(['fill', ...args]),
    numberFormat: (...args) => calls.push(['number', ...args])
  });
  assert.deepEqual(calls.filter(([kind]) => kind === 'number'), [
    ['number', 17, 2, 5, 1, 2, '0.00'], ['number', 17, 3, 7, 3, 4, '0']
  ]);
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['fill', 17, 2, 3, 2, 4, 'top'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['fill', 17, 3, 7, 2, 3, 'top'])));
  assert.ok(calls.some(call => JSON.stringify(call) === JSON.stringify(['fill', 17, 2, 5, 0, 1, 'query'])));
});

test('paired GSC detail keeps signed changes confined to query rows and formats both independent TOP blocks', () => {
  const numbers = [];
  runInNewContext(patchSource, {
    spec: { type: 'gsc_queries', filter_columns: 4, query_rows: 1, top_block_rows: [2, 9], coverage_row: 17 },
    sheetId: 17, size: { rows: 18, columns: 6 }, COLORS: {},
    setColumnWidth: () => {}, fillRange: () => {}, numberFormat: (...args) => numbers.push(args)
  });
  assert.deepEqual(numbers, [
    [17, 2, 3, 1, 3, '0.00'], [17, 2, 3, 3, 4, '+0.00;-0.00;0.00'],
    [17, 3, 7, 5, 6, '0'], [17, 10, 14, 5, 6, '0']
  ]);
});
