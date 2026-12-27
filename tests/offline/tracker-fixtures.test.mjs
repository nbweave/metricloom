import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const STRUCTURAL_PATH = path.join(REPO_ROOT, 'fixtures/tracker/plan-sheet-structural-cases.json');
const UNRESOLVED_PATH = path.join(REPO_ROOT, 'fixtures/tracker/unresolved-business-cases.json');

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return { raw, data: JSON.parse(raw) };
}

function collectAllStrings(node, currentPath = '$', out = []) {
  if (typeof node === 'string') {
    out.push({ path: currentPath, value: node });
  } else if (Array.isArray(node)) {
    node.forEach((item, idx) => collectAllStrings(item, `${currentPath}[${idx}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node)) {
      collectAllStrings(val, `${currentPath}.${key}`, out);
    }
  }
  return out;
}

function collectPRowObjects(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectPRowObjects(item, out);
  } else if (node && typeof node === 'object') {
    if (
      node.source_sheet === 'П' &&
      typeof node.row_number === 'number' &&
      node.cells &&
      typeof node.cells === 'object'
    ) {
      out.push(node);
    }
    for (const val of Object.values(node)) {
      collectPRowObjects(val, out);
    }
  }
  return out;
}

test('tracker fixture directory contains JSON fixtures only and zero .xlsx exports', () => {
  const trackerDir = path.join(REPO_ROOT, 'fixtures/tracker');
  const entries = fs.readdirSync(trackerDir);
  assert.ok(entries.includes('plan-sheet-structural-cases.json'));
  assert.ok(entries.includes('unresolved-business-cases.json'));
  for (const name of entries) {
    assert.ok(!name.toLowerCase().endsWith('.xlsx'), `Forbidden binary workbook in fixtures: ${name}`);
  }
});

test('plan-sheet-structural-cases.json preserves structural metadata and column schema', () => {
  const { data: structural } = readJson(STRUCTURAL_PATH);

  assert.equal(structural.stage_id, 'tracker-structural');
  assert.equal(typeof structural.epistemic_disclaimer, 'string');
  assert.equal(structural.provenance.source_kind, 'SANITIZED_STRUCTURAL_FIXTURE');
  assert.deepEqual(structural.provenance.retained_sheets, ['П', 'план', 'план (раб)']);

  // Column schema A:J
  const cols = structural.column_schema_p.columns;
  assert.deepEqual(Object.keys(cols), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
  assert.equal(cols.A.header, 'Задача');
  assert.equal(cols.B.header, 'Дата начала');
  assert.equal(cols.C.header, 'Дата окончания');
  assert.equal(cols.D.header, 'Статус по задаче');
  assert.equal(cols.E.header, 'Ссылка на документ');
  assert.equal(cols.F.header, 'Исполнитель');
  assert.equal(cols.G.header, 'Статус файла');
  assert.equal(cols.H.header, 'Дата согласования файла');
  assert.match(cols.I.header, /^Реализация/);
  assert.equal(cols.J.header, 'Дата реализации');

  // Verified sheet counts across 'П', 'план', 'план (раб)'
  const counts = structural.verified_sheet_counts;
  assert.equal(counts['П'].populated_range, 'A1:J357');
  assert.equal(counts['П'].populated_cells, 1471);
  assert.equal(counts['П'].formula_cells, 0);
  const rb = counts['П'].row_breakdown_1_to_357;
  assert.equal(
    rb.header_rows + rb.section_banner_rows + rb.completely_empty_rows + rb.non_banner_non_empty_rows,
    357
  );
  assert.equal(rb.section_banner_rows, 22);
  assert.equal(rb.non_banner_non_empty_rows, 329);

  assert.equal(counts['план'].populated_range, 'A1:L31');
  assert.equal(counts['план'].populated_cells, 128);
  assert.equal(counts['план'].formula_cells, 37);

  assert.equal(counts['план (раб)'].populated_range, 'A1:L47');
  assert.equal(counts['план (раб)'].populated_cells, 214);
  assert.equal(counts['план (раб)'].formula_cells, 57);
});

test('structural categories (a)-(g) are complete and verify dated Oct-9 diagnostic headerRegex against all 22 banners', () => {
  const { data: structural } = readJson(STRUCTURAL_PATH);
  const cats = structural.categories;

  const expectedCategoryKeys = [
    'a_regular_named_month_headings_and_banner_catalog',
    'b_additional_and_monthly_subblocks',
    'c_unnumbered_substreams_yearless_and_dated_tracker_shape',
    'd_carryovers_undated_completed_non_dates_and_orphan_row',
    'e_cross_month_task_dates',
    'f_sibling_capacity_budget_tabs',
    'g_observed_status_pairs_inventory',
  ];
  assert.deepEqual(Object.keys(cats), expectedCategoryKeys);
  assert.deepEqual(
    expectedCategoryKeys.map((k) => cats[k].category_code),
    ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  );
  assert.ok(Array.isArray(structural.structural_cases));
  assert.equal(structural.structural_cases.length, 7);
  assert.deepEqual(
    structural.structural_cases.map((c) => c.category_code),
    ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  );

  // (a) Regular named-month headings + 22 section banners tested against dated 2026-10-09 diagnostic regex
  const catA = cats.a_regular_named_month_headings_and_banner_catalog;
  const oct9HeaderRegex = new RegExp(
    catA.dated_2026_10_09_diagnostic_header_regex.pattern,
    catA.dated_2026_10_09_diagnostic_header_regex.flags
  );
  // Positive control proving the dated Oct-9 regex matches explicit (DD.MM.YYYY - DD.MM.YYYY)
  assert.equal(oct9HeaderRegex.test('План работ на 8 месяц (01.09.2026 - 30.09.2026)'), true);

  assert.equal(catA.all_22_section_banners.length, 22);
  let matchedCount = 0;
  for (const banner of catA.all_22_section_banners) {
    assert.equal(banner.source_sheet, 'П');
    assert.match(banner.source_range, /^A\d+:J\d+$/);
    assert.equal(banner.cell_types.A, 's');
    assert.equal(banner.bold, true);
    const actualMatch = oct9HeaderRegex.test(banner.sanitized_header_text);
    assert.equal(actualMatch, false, `Expected 0/22 matches for Oct-9 regex at row ${banner.row_number}`);
    assert.equal(banner.dated_2026_10_09_diagnostic_regex_match, false);
    if (actualMatch) matchedCount += 1;
  }
  assert.equal(matchedCount, 0);
  assert.equal(catA.dated_2026_10_09_diagnostic_header_regex.dated_2026_10_09_diagnostic_regex_match_count, 0);

  const featuredRowsA = new Map(catA.featured_regular_headings.map((r) => [r.row_number, r]));
  assert.equal(featuredRowsA.get(116)?.cells.A, 'План работ на 8 месяц (сентябрь 2026)');
  assert.equal(featuredRowsA.get(17)?.cells.A, 'План работ на 10 месяц (ноябрь 2026)');

  // (b) Multi-block monthly sub-blocks for Month 10 and Month 9
  const catB = cats.b_additional_and_monthly_subblocks;
  assert.deepEqual(
    catB.month_10_november_2026_subblocks.banners.map((r) => r.row_number),
    [3, 17, 41, 44]
  );
  assert.deepEqual(
    catB.month_9_october_2026_subblocks.banners.map((r) => r.row_number),
    [58, 72, 97, 101]
  );

  // (c) Unnumbered trailing substream blocks, yearless Month 1, and dated_diagnostic_derived 'Трекер'
  const catC = cats.c_unnumbered_substreams_yearless_and_dated_tracker_shape;
  assert.deepEqual(
    catC.unnumbered_trailing_substream_blocks.map((b) => b.banner.row_number),
    [186, 226, 264, 292]
  );
  assert.equal(catC.yearless_month_1_block.banner.row_number, 343);
  assert.equal(catC.yearless_month_1_block.banner.cells.A, 'План работ на 1 месяц (февраль)');

  const derivedTracker = catC.dated_diagnostic_derived_tracker_shape;
  assert.equal(derivedTracker.evidence_kind, 'dated_diagnostic_derived');
  assert.equal(derivedTracker.source_sheet, 'Трекер');
  assert.equal(derivedTracker.direct_workbook_inspected, false);
  assert.equal(derivedTracker.access_status_note.tracked_blocked_sheet_google_id, 'SYNTHETIC_TRACKER_SHEET_ID');
  assert.equal(derivedTracker.access_status_note.http_status, 403);
  assert.equal(derivedTracker.synthetic_rows[0].cells.A, '1 месяц');

  // (d) Carryovers (58 = 54 + 4), undated completed, non-date values in date columns, and orphan pre-banner row A2
  const catD = cats.d_carryovers_undated_completed_non_dates_and_orphan_row;
  assert.equal(catD.carryover_summary.total_perenositsya_rows, 58);
  assert.equal(catD.carryover_summary.lacking_both_b_and_c_count, 54);
  assert.equal(catD.carryover_summary.lacking_both_b_and_c_row_numbers.length, 54);
  assert.equal(catD.carryover_summary.having_b_without_c_count, 4);
  assert.deepEqual(catD.carryover_summary.having_b_without_c_row_numbers, [67, 163, 164, 242]);
  assert.equal(catD.carryover_summary.having_c_end_date_count, 0);

  const row67 = catD.carryover_summary.all_4_carryover_rows_with_b_and_null_c.find((r) => r.row_number === 67);
  assert.equal(row67.cells.B, 5);
  assert.equal(row67.cell_types.B, 'n');
  assert.equal(row67.cells.C, null);
  assert.equal(row67.cells.D, 'Переносится');

  assert.deepEqual(
    catD.completed_rows_missing_dates.featured_rows.map((r) => r.row_number),
    [195, 310, 311]
  );
  for (const r of catD.completed_rows_missing_dates.featured_rows) {
    assert.equal(r.cells.B, null);
    assert.equal(r.cells.C, null);
    assert.equal(r.cells.D, 'Выполнено');
  }

  assert.deepEqual(
    catD.non_date_values_in_date_columns.featured_row_slices.map((r) => r.row_number),
    [8, 65, 67, 296]
  );
  assert.equal(catD.orphan_pre_banner_row.row_number, 2);
  assert.equal(catD.orphan_pre_banner_row.source_range, 'A2:J2');

  // (e) Cross-month task dates inside monthly block
  const catE = cats.e_cross_month_task_dates;
  const row4 = catE.month_10_cross_month_slice.rows.find((r) => r.row_number === 4);
  assert.equal(row4.cells.B, '2026-10-30');
  assert.equal(row4.cells.C, '2026-10-30');
  assert.equal(catE.month_10_cross_month_slice.enclosing_banner_calendar_month, '2026-11');
  assert.equal(catE.month_8_september_2026_full_block_slice.rows.length, 29);
  assert.equal(catE.month_8_september_2026_full_block_slice.rows[0].row_number, 116);
  assert.equal(catE.month_8_september_2026_full_block_slice.rows.at(-1).row_number, 144);

  // (f) Sibling capacity-budget tabs 'план' and 'план (раб)'
  const catF = cats.f_sibling_capacity_budget_tabs;
  assert.equal(catF.plan_tab_slice.source_sheet, 'план');
  assert.equal(catF.plan_tab_slice.source_range, 'A1:L10');
  const planRow2 = catF.plan_tab_slice.rows.find((r) => r.row_number === 2);
  assert.equal(planRow2.cells.A, 'Март');
  assert.equal(planRow2.cells.H, 'Март - доп. план');
  assert.equal(planRow2.cell_types.D, 'f');
  assert.equal(planRow2.cell_types.K, 'f');
  assert.equal(catF.plan_rab_tab_slice.source_sheet, 'план (раб)');
  assert.equal(catF.plan_rab_tab_slice.source_range, 'A1:L10');

  // (g) Observed (D, G) status pairs inventory
  const catG = cats.g_observed_status_pairs_inventory;
  assert.equal(catG.literal_ozhidaem_ot_klienta_in_col_d_count, 0);
  const totalFromPairs = catG.pairs.reduce((acc, p) => acc + p.count, 0);
  assert.equal(totalFromPairs, 329);
  assert.equal(catG.total_non_banner_non_empty_rows, 329);
  for (const p of catG.pairs) {
    assert.notEqual(
      typeof p.task_status_col_d === 'string' ? p.task_status_col_d.trim().toLowerCase() : '',
      'ожидаем от клиента'
    );
  }
});

test('unresolved-business-cases.json covers POLICY-01..04 with competing outcomes and null approved_expected_output', () => {
  const { data: unresolved } = readJson(UNRESOLVED_PATH);
  const requiredIds = ['POLICY-01', 'POLICY-02', 'POLICY-03', 'POLICY-04'];
  assert.deepEqual(unresolved.covered_policy_ids, requiredIds);
  assert.ok(Array.isArray(unresolved.cases) && unresolved.cases.length >= 4);

  const seenCaseIds = new Set();
  const seenDecIds = new Set();

  for (const item of unresolved.cases) {
    assert.equal(typeof item.case_id, 'string');
    assert.ok(item.case_id.length > 0 && !seenCaseIds.has(item.case_id), `Duplicate or empty case_id: ${item.case_id}`);
    seenCaseIds.add(item.case_id);

    assert.ok(requiredIds.includes(item.policy_id), `Unexpected policy_id: ${item.policy_id}`);
    seenDecIds.add(item.policy_id);

    assert.ok(typeof item.title === 'string' && item.title.trim().length > 10);
    assert.ok(typeof item.provenance_anchor === 'string' && item.provenance_anchor.trim().length > 5);
    assert.ok(item.sanitized_input && typeof item.sanitized_input === 'object');
    assert.ok(typeof item.owner_question === 'string' && item.owner_question.includes('?'));

    assert.ok(
      Array.isArray(item.competing_outcomes) &&
        item.competing_outcomes.length >= 2 &&
        item.competing_outcomes.length <= 3,
      `Case ${item.case_id} must provide 2-3 competing_outcomes`
    );
    const serializedOutputs = new Set(
      item.competing_outcomes.map((cand) => {
        assert.ok(typeof cand.candidate_id === 'string' && cand.candidate_id.length > 0);
        assert.ok(typeof cand.rule_summary === 'string' && cand.rule_summary.length > 10);
        assert.ok(cand.simulated_output && typeof cand.simulated_output === 'object');
        return JSON.stringify(cand.simulated_output);
      })
    );
    assert.equal(
      serializedOutputs.size,
      item.competing_outcomes.length,
      `Competing outcomes in ${item.case_id} must produce distinct simulated outputs`
    );

    assert.equal(item.resolution_status, 'UNRESOLVED_PENDING_OWNER_DECISION');
    assert.strictEqual(item.approved_expected_output, null);
  }

  for (const id of requiredIds) {
    assert.ok(seenDecIds.has(id), `Missing unresolved case coverage for ${id}`);
  }
});

test('strict sanitization holds across all fixture strings, URLs, domains, emails, Google IDs, and cells', () => {
  const { data: structural } = readJson(STRUCTURAL_PATH);
  const { data: unresolved } = readJson(UNRESOLVED_PATH);



  const allStrings = [
    ...collectAllStrings(structural, 'structural'),
    ...collectAllStrings(unresolved, 'unresolved'),
  ];

  const syntheticGoogleUrlRe = /^https:\/\/docs\.google\.com\/(document|spreadsheets)\/d\/SYNTHETIC_[A-Z0-9_]+\/edit$/;
  const urlExtractRe = /https?:\/\/[^\s"'<>)]+/g;
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const forbiddenTldDomainRe = /\b(?!docs\.google\.com\b)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ru|su|рф|net|org|pro|live|io|ai|dev|biz|info|me|co|uk|de|com)\b/i;
  const longIdTokenRe = /\b[A-Za-z0-9_-]{28,}\b/g;

  for (const { path: jsonPath, value } of allStrings) {
    // 1. Zero email addresses anywhere
    assert.equal(emailRe.test(value), false, `Forbidden email pattern at ${jsonPath}: ${value}`);

    // 2. Every http/https URL must be a SYNTHETIC_* Google Doc/Sheet URL
    const urls = value.match(urlExtractRe) || [];
    for (const u of urls) {
      assert.match(u, syntheticGoogleUrlRe, `Non-synthetic URL at ${jsonPath}: ${u}`);
    }

    // 3. Every domain-like literal outside validated synthetic Google URLs must use .test; no real client/service domains
    const valueWithoutValidSyntheticUrls = value.replace(
      /https:\/\/docs\.google\.com\/(?:document|spreadsheets)\/d\/SYNTHETIC_[A-Z0-9_]+\/edit/g,
      ''
    );
    assert.equal(
      forbiddenTldDomainRe.test(valueWithoutValidSyntheticUrls),
      false,
      `Forbidden non-.test domain at ${jsonPath}: ${value}`
    );

    if (value.startsWith('sc-domain:')) {
      assert.match(value, /^sc-domain:[a-z0-9-]+\.test$/, `Non-.test sc-domain at ${jsonPath}: ${value}`);
    }

    // 4. Long tokens (>=28 chars): allow only SYNTHETIC_*, snake_case schema descriptors, pinned SHA-256s, or tracked 403 tracker ID in access_status_note
    const longTokens = value.match(longIdTokenRe) || [];
    for (const tok of longTokens) {
      if (tok.startsWith('SYNTHETIC_')) continue;
      if (/^[A-Za-z]+(?:_[A-Za-z0-9]+){2,}$/.test(tok)) continue; // snake_case identifier/status enum
      if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+){3,}$/.test(tok)) continue; // hyphenated candidate/fixture ID
      assert.fail(`Forbidden real/untracked long ID token at ${jsonPath}: ${tok}`);
    }
  }

  // 5. Check every 'П' row fixture's A, E, F cells
  const bannerRowNums = new Set(
    structural.categories.a_regular_named_month_headings_and_banner_catalog.all_22_section_banners.map(
      (b) => b.row_number
    )
  );
  const pRows = collectPRowObjects(structural);
  assert.ok(pRows.length >= 45, 'Expected substantial coverage of sanitized П row objects');
  for (const rowObj of pRows) {
    if (!bannerRowNums.has(rowObj.row_number)) {
      assert.match(
        rowObj.cells.A,
        /-SYN-\d{3}$/,
        `Non-banner task title at row ${rowObj.row_number} must use deterministic *-SYN-RRR placeholder`
      );
    }
    if (rowObj.cells.F !== null) {
      assert.match(
        rowObj.cells.F,
        /^Executor-SYN-\d{2}$/,
        `Executor at row ${rowObj.row_number} must use Executor-SYN-NN placeholder`
      );
    }
    if (rowObj.cells.E !== null) {
      assert.ok(
        syntheticGoogleUrlRe.test(rowObj.cells.E) || /^Deliverable-Note-SYN-E\d{3}$/.test(rowObj.cells.E),
        `Deliverable E cell at row ${rowObj.row_number} must be synthetic`
      );
    }
  }
});
