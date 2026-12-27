export function isTrafficSheetCreationFailure(module) {
  return module?.report_type === 'traffic' &&
    module.status === 'error' &&
    module.error_code === 'TRAFFIC_SPREADSHEET_CREATE_FAILED' &&
    module.source_provided !== false &&
    !module.result_url;
}
