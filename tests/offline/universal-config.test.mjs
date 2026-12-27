import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodeGsSandbox } from '../../tools/offline/apps-script-sandbox.mjs';
import {
  classifyTrackerSheetFormat,
  recognizeTrackerHeading,
  resolveTrackerColumnSchema,
  partitionTrackerSheet
} from '../../src/tracker/tracker-recognition.js';

test('Code.gs exposes centralized SETTINGS and accepts configurable Topvisor account prefixes', () => {
  const sandbox = createCodeGsSandbox({
    scriptProperties: {
      N8N_SEO_POSITION_DATES_URL: 'https://n8n.example.test/webhook/position-dates'
    },
    urlFetchHandler: () => ({
      statusCode: 200,
      body: { ok: true, dates: ['2026-09-01', '2026-09-30'], count: 2 }
    })
  });

  const settings = sandbox.getSettings();
  assert.equal(typeof settings.PANEL_TITLE, 'string');
  assert.equal(typeof settings.SIDEBAR_TITLE, 'string');
  assert.equal(typeof settings.MENU_OPEN_PANEL_LABEL, 'string');
  assert.equal(typeof settings.MENU_TEST_CONNECTION_LABEL, 'string');
  assert.equal(typeof settings.HISTORY_SHEET_NAME, 'string');
  assert.ok(settings.REPORT_MODE_LABELS && typeof settings.REPORT_MODE_LABELS.tasks === 'string');

  for (const validKey of ['tv1:101', 'tv2:202', 'acct1:303', 'client_eu:404', 'agency-prod:505']) {
    assert.equal(sandbox.call('isValidProjectKey_', validKey), true, `Expected ${validKey} to be valid`);
    const res = sandbox.call('getTopvisorPositionDates', validKey, '2026-09-01', '2026-09-30');
    assert.equal(res.count, 2);
  }

  for (const invalidKey of ['', '12345', 'tv1:0', 'TV1:10', 'bad prefix:10', ':10', 'acct:abc', '1acct:10']) {
    assert.equal(sandbox.call('isValidProjectKey_', invalidKey), false, `Expected ${invalidKey} to be invalid`);
    assert.throws(() => sandbox.call('getTopvisorPositionDates', invalidKey), /PROJECT_KEY_INVALID|Некорректно выбран проект/);
  }
});

test('tracker-recognition supports English locale sheets, headers, and month headings alongside Russian', () => {
  const planClassification = classifyTrackerSheetFormat(['Plan', 'Notes']);
  assert.equal(planClassification.status, 'ok');
  assert.equal(planClassification.format, 'plan');
  assert.equal(planClassification.selected_sheet, 'Plan');

  const trackerClassification = classifyTrackerSheetFormat(['Tracker', 'Archive']);
  assert.equal(trackerClassification.status, 'ok');
  assert.equal(trackerClassification.format, 'tracker');
  assert.equal(trackerClassification.selected_sheet, 'Tracker');

  const heading1 = recognizeTrackerHeading('Work plan for September 2026');
  assert.equal(heading1.heading_kind, 'named_month_with_year');
  assert.equal(heading1.named_year_month, '2026-09');

  const heading2 = recognizeTrackerHeading('October 2026');
  assert.equal(heading2.heading_kind, 'named_month_with_year');
  assert.equal(heading2.named_year_month, '2026-10');

  const enRows = [
    ['Task', 'Start date', 'End date', 'Task status', 'Doc link', 'Assignee', 'File status'],
    ['Work plan for September 2026'],
    ['Audit technical crawlability', '01.09.2026', '15.09.2026', 'Done', 'https://docs.google.com/document/d/SYNTHETIC_EN_001/edit', 'Assignee-01', 'Approved'],
    ['October 2026'],
    ['Update category metadata', '05.10.2026', '20.10.2026', 'In progress', '', 'Assignee-02', '']
  ];

  const schema = resolveTrackerColumnSchema(enRows, { sheetFormat: 'plan' });
  assert.equal(schema.status, 'ok');
  assert.equal(schema.column_schema.task_col, 'A');
  assert.equal(schema.column_schema.start_date_col, 'B');
  assert.equal(schema.column_schema.end_date_col, 'C');
  assert.equal(schema.column_schema.task_status_col, 'D');
  assert.equal(schema.schema_id, 'task_leading');
  assert.equal(schema.detection_mode, 'header_detected');
  assert.equal(schema.column_schema.deliverable_ref_col, 'E');
  assert.equal(schema.column_schema.file_status_col, 'G');

  const partition = partitionTrackerSheet(enRows, { sheetFormat: 'plan' });
  assert.equal(partition.blocks.length, 2);
  assert.equal(partition.blocks[0].heading.named_year_month, '2026-09');
  assert.equal(partition.blocks[0].task_bearing_row_count, 1);
  assert.equal(partition.blocks[1].heading.named_year_month, '2026-10');
  assert.equal(partition.blocks[1].task_bearing_row_count, 1);
});
