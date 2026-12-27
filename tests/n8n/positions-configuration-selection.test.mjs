import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizePositionConfigurationIds,
  selectPositionConfigurations
} from '../../src/n8n/positions-configuration-selection.mjs';

const selected = ['region:0', 'region:2'];
const invalidLists = [
  null, [], 'region:0', {}, [null], ['region:01'], ['region:-1'], ['region:9007199254740992'],
  ['region:1 ', 'region:2'], ['__proto__'], ['region:2', 'region:2']
];

test('Positions configuration scope distinguishes all, valid exact subsets and invalid requests', () => {
  assert.deepEqual(normalizePositionConfigurationIds(undefined), { ok: true });
  assert.deepEqual(normalizePositionConfigurationIds([...selected].reverse()), { ok: true, ids: selected });
  for (const list of invalidLists) {
    assert.equal(normalizePositionConfigurationIds(list).code, 'POSITION_CONFIGURATION_IDS_INVALID');
  }
  const regions = [0, 1, 2].map(region_index => ({ configuration_id: 'region:' + region_index, region_index }));
  assert.deepEqual(selectPositionConfigurations(regions).regions, regions);
  assert.deepEqual(selectPositionConfigurations(regions, ['region:2']).regions, [regions[2]]);
  assert.equal(selectPositionConfigurations(regions, ['region:4']).code, 'POSITION_CONFIGURATION_NOT_FOUND');
  assert.equal(selectPositionConfigurations([...regions, regions[0]], selected).code, 'POSITION_CONFIGURATION_NOT_FOUND');
});
