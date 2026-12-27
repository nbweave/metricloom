// A successful Drive parent read is authoritative, including after a timed-out move.
// Each retry reads fresh parents before deciding which parents to remove.
export function prepareCompositeStorage(input, reportType) {
  const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
  const labels = { positions: 'Позиции', traffic: 'Трафик', tasks: 'Задачи' };
  const result = { ...input, warnings: [...(Array.isArray(input.warnings) ? input.warnings : [])] };
  const reconciliation = input.storage_reconciliation || { status: 'verified', files: [] };
  result.storage_reconciliation = { ...reconciliation, files: [...reconciliation.files] };
  const module = (Array.isArray(input.module_results) ? input.module_results : [])
    .find(item => item.report_type === reportType);
  const selected = typeof input[`${reportType}_source_provided`] === 'boolean'
    ? input[`${reportType}_source_provided`]
    : module?.source_provided !== false;
  const state = { report_type: reportType, file_id: null, needs_move: false, verified: false };
  result._composite_storage = state;
  if (!module || !selected) return result;
  // Internal Tasks results carry their input tracker ID and create no report.
  if (reportType === 'tasks' && !module.result_url) return result;

  const reportLink = reportType === 'tasks'
    ? /^https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]{1,200})(?:[/?#]|$)/
    : /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{1,200})(?:[/?#]|$)/;
  const url = typeof module.result_url === 'string' ? reportLink.exec(module.result_url) : null;
  const spreadsheet = reportType === 'tasks' ? null : safeId(module.spreadsheet_id);
  const document = safeId(module.document_id);
  const explicit = spreadsheet || document;
  const fileId = explicit || url?.[1];
  const sourceTracker = reportType === 'tasks' &&
    (fileId === safeId(module.spreadsheet_id) || fileId === safeId(module.analysis_context?.source?.spreadsheet_id));
  // Never choose between conflicting identities, and never follow a returned URL.
  if (!fileId || sourceTracker || (module.result_url && !url) || (spreadsheet && document && spreadsheet !== document) || (explicit && url && explicit !== url[1])) {
    if (module.result_url || module.spreadsheet_id || module.document_id || module.status !== 'error') {
      const warning = `${labels[reportType]}: не удалось определить созданный файл для общей папки. Ссылка на отдельный отчёт сохранена, если она доступна.`;
      if (!result.warnings.includes(warning)) result.warnings.push(warning);
      result.storage_reconciliation.status = 'partial';
      result.storage_reconciliation.files.push({ report_type: reportType, status: 'file_id_unavailable' });
    }
    return result;
  }
  if (!safeId(input.storage_project_folder_id)) throw new Error('COMPOSITE_STORAGE_TARGET_INVALID');
  state.file_id = fileId;
  return result;
}

export function inspectCompositeStorage(input, response, finalAttempt = false) {
  const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
  const state = { ...input._composite_storage, needs_move: false, remove_parents: [] };
  const target = input.storage_project_folder_id;
  if (!safeId(state.file_id) || !safeId(target)) throw new Error('COMPOSITE_STORAGE_ID_INVALID');
  const status = response?.statusCode;
  const file = response?.body;
  const hasParents = Boolean(file && Object.hasOwn(file, 'parents'));
  const valid = Number.isInteger(status) && status >= 200 && status < 300 &&
    file && typeof file === 'object' && !file.error && file.id === state.file_id &&
    file.trashed === false && (!hasParents || (Array.isArray(file.parents) && file.parents.every(safeId)));
  // Drive omits parents for a parentless file. It still needs a move and readback.
  const parents = valid && hasParents ? [...new Set(file.parents)] : [];
  state.verified = Boolean(valid && hasParents && parents.length === 1 && parents[0] === target);
  state.needs_move = Boolean(valid && !state.verified);
  state.remove_parents = parents.filter(id => id !== target);
  const output = { ...input, _composite_storage: state };
  if (!finalAttempt) return output;

  const reconciliation = input.storage_reconciliation || { status: 'verified', files: [] };
  output.storage_reconciliation = {
    status: state.verified ? reconciliation.status : 'partial',
    files: [...reconciliation.files, {
      report_type: state.report_type, file_id: state.file_id,
      status: state.verified ? 'verified' : 'unverified',
      verified_parents: valid && hasParents ? parents : null
    }]
  };
  if (state.verified) {
    output.module_results = input.module_results.map(module => module.report_type === state.report_type ? {
      ...module,
      storage_project_folder_id: target,
      storage_month_folder_id: input.storage_month_folder_id,
      storage_project_folder: input.storage_project_folder,
      storage_month_folder: input.storage_month_folder
    } : module);
  } else {
    const labels = { positions: 'Позиции', traffic: 'Трафик', tasks: 'Задачи' };
    const warning = `${labels[state.report_type]}: не подтверждено сохранение файла в общей папке итогового отчёта после повторной попытки. Ссылка на отдельный отчёт сохранена, если она доступна.`;
    output.warnings = [...new Set([...(Array.isArray(input.warnings) ? input.warnings : []), warning])];
  }
  return output;
}

export function prepareCompositeStorageBatch(input) {
  let context = input;
  const artifacts = [];
  for (const type of ['positions', 'traffic', 'tasks']) {
    context = prepareCompositeStorage(context, type);
    if (context._composite_storage.file_id) artifacts.push(context._composite_storage);
  }
  const { _composite_storage, ...base } = context;
  base._composite_storage_expected = artifacts.map(state => ({ report_type: state.report_type, file_id: state.file_id }));
  return artifacts.length
    ? artifacts.map(state => ({ ...base, _composite_storage: state }))
    : [{ ...base, _composite_storage: { file_id: null, needs_move: false } }];
}

export function collectCompositeStorageBatch(items) {
  const base = items[0];
  if (!base) throw new Error('COMPOSITE_STORAGE_RESULT_MISSING');
  const warnings = [...new Set(items.flatMap(item => Array.isArray(item.warnings) ? item.warnings : []))];
  const files = new Map();
  for (const item of items) for (const file of item.storage_reconciliation?.files || []) {
    files.set(`${file.report_type}:${file.file_id || ''}`, file);
  }
  const expected = base._composite_storage_expected || [];
  const missing = expected.filter(file => !files.has(`${file.report_type}:${file.file_id}`));
  if (missing.length) {
    warnings.push('Не для всех созданных файлов получен результат проверки общей папки. Ссылки на отдельные отчёты сохранены, если они доступны.');
    for (const file of missing) files.set(`${file.report_type}:${file.file_id}`, { ...file, status: 'unverified', verified_parents: null });
  }
  const moduleResults = (base.module_results || []).map(module => {
    const verified = items.find(item => item.storage_reconciliation?.files.some(file =>
      file.report_type === module.report_type && file.status === 'verified'));
    return verified?.module_results.find(item => item.report_type === module.report_type) || module;
  });
  const { _composite_storage, _composite_storage_expected, ...output } = base;
  return {
    ...output, module_results: moduleResults, warnings,
    storage_reconciliation: {
      status: missing.length || items.some(item => item.storage_reconciliation?.status === 'partial') ? 'partial' : 'verified',
      files: [...files.values()]
    }
  };
}
