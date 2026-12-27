export function normalizePositionConfigurationIds(ids) {
  if (ids === undefined) return { ok: true };

  const valid = id => typeof id === 'string' &&
    /^region:(0|[1-9]\d*)$/.test(id) &&
    Number.isSafeInteger(Number(id.slice('region:'.length)));
  if (!Array.isArray(ids) || !ids.length || ![...ids].every(valid) ||
      new Set(ids).size !== ids.length) {
    return {
      ok: false,
      code: 'POSITION_CONFIGURATION_IDS_INVALID',
      message: 'Выберите одну или несколько конфигураций Topvisor из списка.'
    };
  }

  return { ok: true, ids: [...ids].sort() };
}

export function selectPositionConfigurations(regions, ids) {
  if (!ids) return { ok: true, regions };

  const selectedIds = new Set(ids);
  const selectedRegions = regions.filter(region => selectedIds.has(region.configuration_id));
  const matchedIds = new Set(selectedRegions.map(region => region.configuration_id));

  if (matchedIds.size !== selectedIds.size || selectedRegions.length !== selectedIds.size) {
    return {
      ok: false,
      code: 'POSITION_CONFIGURATION_NOT_FOUND',
      message: 'Некоторые выбранные конфигурации Topvisor недоступны. Обновите выбор проекта.'
    };
  }

  return { ok: true, regions: selectedRegions };
}
