import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BLOCKED_CLOUD_GLOBALS,
  createCodeGsSandbox,
  createSidebarSandbox
} from '../../tools/offline/apps-script-sandbox.mjs';

const SYNTHETIC_TRACKER_URL = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER_SHEET_01/edit#gid=0';
const SYNTHETIC_DOC_URL = 'https://docs.google.com/document/d/SYNTHETIC_REPORT_DOC_01/edit';
const SYNTHETIC_POS_SHEET_URL = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_POSITIONS_SHEET_01/edit';
const SYNTHETIC_TRAF_SHEET_URL = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRAFFIC_SHEET_01/edit';
const SYNTHETIC_FOLDER_URL = 'https://drive.google.com/drive/folders/SYNTHETIC_FOLDER_01';

function createSeededRpcHandlers(overrides = {}) {
  const projects = overrides.projects || [
    {
      project_key: 'tv1:101',
      name: 'Synthetic Alpha',
      display_name: 'Synthetic Alpha (tv1)',
      url: 'https://alpha.example.test'
    },
    {
      project_key: 'tv2:202',
      name: 'Synthetic Beta',
      display_name: 'Synthetic Beta (tv2)',
      url: 'https://beta.example.test'
    }
  ];

  const gscProperties = overrides.gscProperties || [
    {
      siteProperty: 'sc-domain:alpha.example.test',
      propertyType: 'domain',
      permissionLevel: 'siteOwner',
      displayName: 'alpha.example.test'
    },
    {
      siteProperty: 'https://alpha.example.test/',
      propertyType: 'url_prefix',
      permissionLevel: 'siteFullUser',
      displayName: 'https://alpha.example.test/'
    },
    {
      siteProperty: 'https://beta.example.test/shop/',
      propertyType: 'url_prefix',
      permissionLevel: 'siteFullUser',
      displayName: 'https://beta.example.test/shop/'
    }
  ];

  const profiles = overrides.profiles || [
    {
      profile_id: 'prof_alpha',
      profile_name: 'Alpha Saved Profile',
      topvisor_project_key: 'tv1:101',
      topvisor_project_name: 'Synthetic Alpha',
      topvisor_project_url: 'https://alpha.example.test',
      gsc_property: 'sc-domain:alpha.example.test',
      task_sheet_url: SYNTHETIC_TRACKER_URL,
      is_active: true
    }
  ];

  const submittedPayloads = [];

  return {
    submittedPayloads,
    handlers: {
      getTopvisorProjects: () => ({ count: projects.length, projects }),
      getGscProperties: () => ({ count: gscProperties.length, properties: gscProperties }),
      getSeoProjectProfiles: () => ({ count: profiles.length, profiles }),
      getTopvisorPositionDates: (projectKey, from, to) => {
        if (typeof overrides.getTopvisorPositionDates === 'function') {
          return overrides.getTopvisorPositionDates(projectKey, from, to);
        }
        return {
          projectKey,
          projectName: 'Synthetic Alpha',
          dates: ['2026-09-09', '2026-09-15', '2026-10-08'],
          commonDates: ['2026-09-09', '2026-09-15', '2026-10-08'],
          configurations: [
            {
              configuration_id: 'region:0',
              region_index: 0,
              lang: 'ru',
              searcher_name: 'Google',
              region_name: 'Synthetic City',
              country_code: 'RU',
              device: 0,
              available_dates: ['2026-09-09', '2026-09-15', '2026-10-08'],
              requested_from_available: true,
              requested_to_available: true,
              requested_period_ready: true
            }
          ],
          missingConfigurations: [],
          requiresUserAction: false,
          commonPeriodReady: true,
          periodCheckEnabled: true,
          count: 3,
          firstDate: '2026-09-09',
          lastDate: '2026-10-08'
        };
      },
      getGscAvailableDates: siteProperty => ({
        siteProperty,
        propertyType: siteProperty.startsWith('sc-domain:') ? 'domain' : 'url_prefix',
        projectName: siteProperty,
        dates: ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01'],
        count: 4,
        firstDate: '2026-07-01',
        lastDate: '2026-10-01'
      }),
      getReportCalendarMarks: (sourceIdentity, reportType) => ({
        sourceIdentity,
        reportType,
        periods: [],
        boundaryDates: [],
        count: 0
      }),
      createSeoProjectProfile: payload => ({
        ok: true,
        profile: { ...payload, profile_id: 'prof_created_01' }
      }),
      updateSeoProjectProfile: payload => ({
        ok: true,
        profile: { ...payload }
      }),
      deleteSeoProjectProfile: () => ({ ok: true }),
      runSeoReport: data => {
        const snapshot = JSON.parse(JSON.stringify(data));
        submittedPayloads.push(snapshot);
        if (typeof overrides.runSeoReport === 'function') {
          return overrides.runSeoReport(snapshot);
        }
        return {
          ok: true,
          status: 'success',
          message: 'Отчёт сформирован.',
          resultUrl: SYNTHETIC_DOC_URL,
          executionId: '9001',
          warnings: [],
          moduleResults: []
        };
      },
      ...(overrides.extraHandlers || {})
    }
  };
}

describe('Sidebar.html DOM seeding, initializePanel, and fail-closed sandbox barriers', () => {
  it('seeds all real HTML id="..." elements from Sidebar.html.txt and blocks all network/cloud globals', () => {
    const sandbox = createSidebarSandbox({ fixedNowIso: '2026-11-12T12:00:00Z' });

    const requiredIds = [
      'spreadsheetName',
      'panelBoot',
      'panelError',
      'panelErrorDetails',
      'panelErrorLog',
      'profileId',
      'deleteProfileButton',
      'profileStatus',
      'createProfileButton',
      'updateProfileButton',
      'profileCreatePanel',
      'profileName',
      'saveNewProfileButton',
      'reportType',
      'projectFields',
      'projectSearch',
      'projectSuggestions',
      'projectKey',
      'projectCount',
      'gscPropertyFields',
      'gscPropertySearch',
      'gscPropertySuggestions',
      'gscProperty',
      'gscPropertyCount',
      'periodFields',
      'periodFrom',
      'periodTo',
      'positionsCalendarFields',
      'positionDatesStatus',
      'positionCalendar',
      'positionMismatchPanel',
      'positionMismatchText',
      'positionOverrideRows',
      'gscCalendarFields',
      'gscCurrentMonth',
      'gscComparisonMonth',
      'gscMonthsCount',
      'gscMonthCalendar',
      'gscCalendarYear',
      'gscMonthGrid',
      'gscMonthSelection',
      'gscDatesStatus',
      'gscHistoryStatus',
      'monthFields',
      'month',
      'taskFields',
      'taskSheetUrl',
      'submitButton',
      'status'
    ];

    for (const id of requiredIds) {
      assert.ok(sandbox.elementsById.has(id), `Expected #${id} in parsed Sidebar DOM`);
    }

    assert.equal(sandbox.getElement('submitButton').disabled, true);
    assert.equal(sandbox.getElement('gscMonthsCount').value, '1');
    assert.equal(sandbox.getElement('projectFields').classList.contains('hidden'), true);

    for (const globalName of BLOCKED_CLOUD_GLOBALS) {
      const target = sandbox.window[globalName];
      if (globalName === 'fetch') {
        assert.throws(() => target('https://example.test'), { code: 'OFFLINE_SANDBOX_BLOCKED' });
      } else if (globalName === 'XMLHttpRequest' || globalName === 'WebSocket') {
        assert.throws(() => new target('wss://example.test'), { code: 'OFFLINE_SANDBOX_BLOCKED' });
      } else {
        assert.throws(() => target.anyProperty, { code: 'OFFLINE_SANDBOX_BLOCKED' });
      }
    }

    assert.throws(
      () => sandbox.window.google.script.run.runSeoReport({}),
      { code: 'OFFLINE_SANDBOX_BLOCKED' }
    );
  });

  it('handles initializePanel() deterministically with missing google global vs unstubbed blocked RPCs', () => {
    const noGoogle = createSidebarSandbox({ omitGoogleGlobal: true });
    noGoogle.call('initializePanel');
    assert.equal(noGoogle.getElement('panelBoot').hidden, true);
    assert.equal(noGoogle.getElement('panelError').hidden, false);
    assert.match(noGoogle.getElement('panelError').textContent, /Связь с Google Apps Script недоступна/);
    assert.equal(noGoogle.getElement('submitButton').disabled, true);

    const blockedRpc = createSidebarSandbox({ autoInit: true });
    assert.equal(blockedRpc.getElement('panelBoot').hidden, true);
    assert.equal(blockedRpc.getElement('submitButton').disabled, false);
    // loadProjects, loadGscProperties, loadProfiles all hit OFFLINE_SANDBOX_BLOCKED and routed to onFailure cleanly:
    assert.equal(blockedRpc.blockedAttempts.length, 3);
    assert.match(blockedRpc.getElement('profileStatus').textContent, /Профили недоступны/);
  });
});

describe('Sidebar.html calendar boundaries, fixedNowIso latestCompletedGscMonth(), and GSC month ranges', () => {
  it('computes leap/non-leap February, 30/31-day months, Dec<->Jan rollover, and rejects <1000 years', () => {
    const sandbox = createSidebarSandbox({ fixedNowIso: '2026-11-12T12:00:00Z' });

    assert.deepEqual(sandbox.call('gscMonthPeriod', '2024-02'), {
      month: '2024-02',
      from: '2024-02-01',
      to: '2024-02-29',
      dayCount: 29
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '2000-02'), {
      month: '2000-02',
      from: '2000-02-01',
      to: '2000-02-29',
      dayCount: 29
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '2025-02'), {
      month: '2025-02',
      from: '2025-02-01',
      to: '2025-02-28',
      dayCount: 28
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '2026-02'), {
      month: '2026-02',
      from: '2026-02-01',
      to: '2026-02-28',
      dayCount: 28
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '1900-02'), {
      month: '1900-02',
      from: '1900-02-01',
      to: '1900-02-28',
      dayCount: 28
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '2026-04'), {
      month: '2026-04',
      from: '2026-04-01',
      to: '2026-04-30',
      dayCount: 30
    });
    assert.deepEqual(sandbox.call('gscMonthPeriod', '2026-10'), {
      month: '2026-10',
      from: '2026-10-01',
      to: '2026-10-31',
      dayCount: 31
    });

    assert.equal(sandbox.call('shiftGscMonth', '2025-12', 1), '2026-01');
    assert.equal(sandbox.call('shiftGscMonth', '2026-01', -1), '2025-12');

    // Unlike Code.gs validateMonth_, Sidebar isValidMonthValue strictly rejects <1000 years:
    assert.equal(sandbox.call('isValidMonthValue', '0050-02'), false);
    assert.equal(sandbox.call('isValidMonthValue', '0999-12'), false);
    assert.equal(sandbox.call('gscMonthPeriod', '0050-02'), null);

    // Calendar ISO date checks match leap rules and reject <1000 years:
    assert.equal(sandbox.call('isValidCalendarDate', '2024-02-29'), true);
    assert.equal(sandbox.call('isValidCalendarDate', '2000-02-29'), true);
    assert.equal(sandbox.call('isValidCalendarDate', '2026-02-29'), false);
    assert.equal(sandbox.call('isValidCalendarDate', '1900-02-29'), false);
    assert.equal(sandbox.call('isValidCalendarDate', '2026-04-31'), false);
    assert.equal(sandbox.call('isValidCalendarDate', '0999-12-31'), false);
  });

  it('deterministically computes latestCompletedGscMonth() across year-rollover and leap-March boundaries', () => {
    const janRollover = createSidebarSandbox({ fixedNowIso: '2026-01-01T12:00:00Z' });
    assert.equal(janRollover.call('latestCompletedGscMonth'), '2025-12');

    // Ongoing month 2026-01 and future 2026-02 are blocked by setGscRange:
    janRollover.call('setGscRange', '2026-01', '2026-01');
    assert.equal(janRollover.getElement('gscCurrentMonth').value, '');
    janRollover.call('setGscRange', '2025-12', '2025-12');
    assert.equal(janRollover.getElement('gscCurrentMonth').value, '2025-12');
    assert.equal(janRollover.getElement('gscComparisonMonth').value, '2025-11');

    const marchAfterLeapFeb = createSidebarSandbox({ fixedNowIso: '2024-03-01T12:00:00Z' });
    assert.equal(marchAfterLeapFeb.call('latestCompletedGscMonth'), '2024-02');
    marchAfterLeapFeb.getElement('reportType').value = 'traffic';
    marchAfterLeapFeb.call('setGscRange', '2024-02', '2024-02');
    assert.equal(marchAfterLeapFeb.getElement('periodFrom').value, '2024-02-01');
    assert.equal(marchAfterLeapFeb.getElement('periodTo').value, '2024-02-29');
  });

  it('implements single-month vs multi-month two-click GSC selection (M_last vs M_first, no prior N-month window) and >120 warning', () => {
    const { handlers } = createSeededRpcHandlers();
    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    sandbox.getElement('reportType').value = 'traffic';
    sandbox.call('updateForm');
    sandbox.getElement('gscProperty').value = 'sc-domain:alpha.example.test';
    sandbox.call('onGscPropertyChanged');

    // Default after selecting GSC property on 2026-11-12 is latest completed month 2026-10 (count=1, comparison=2026-09)
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-10');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-09');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '1');
    assert.equal(sandbox.getElement('periodFrom').value, '2026-10-01');
    assert.equal(sandbox.getElement('periodTo').value, '2026-10-31');

    // Click 1 starts new range at 2026-07; Click 2 completes range at 2026-10 (count = 4, comparison = 2026-07)
    sandbox.call('selectGscMonth', '2026-07');
    assert.equal(sandbox.getState().gscRangeAwaitingEnd, true);
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-07');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-06');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '1');

    sandbox.call('selectGscMonth', '2026-10');
    assert.equal(sandbox.getState().gscRangeAwaitingEnd, false);
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-10');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-07');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '4');
    // Active period in traffic mode stays the final calendar month M_last (2026-10-01..2026-10-31):
    assert.equal(sandbox.getElement('periodFrom').value, '2026-10-01');
    assert.equal(sandbox.getElement('periodTo').value, '2026-10-31');
    assert.match(
      sandbox.getElement('gscDatesStatus').textContent,
      /Основное сравнение KPI: 2026-10 против 2026-07[\s\S]*Отдельный предыдущий период на 4 месяцев не создаётся/
    );

    // Clicking ongoing month 2026-11 is ignored and preserves the 2026-07..2026-10 selection:
    sandbox.call('selectGscMonth', '2026-11');
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-10');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '4');

    // Reversed two-click order (later month first, earlier month second) normalizes to first..last:
    sandbox.call('selectGscMonth', '2026-09');
    sandbox.call('selectGscMonth', '2026-06');
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-09');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-06');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '4');

    // >120 months is selectable in UI state with status warning, then rejected on validateReportRequest:
    sandbox.call('setGscRange', '2015-01', '2025-12', false);
    assert.equal(sandbox.getElement('gscMonthsCount').value, '132');
    assert.match(sandbox.getElement('gscDatesStatus').textContent, /не более 120 месяцев/);
    assert.throws(
      () =>
        sandbox.call('validateReportRequest', {
          report_type: 'traffic',
          gsc_property: 'sc-domain:alpha.example.test',
          traffic_month: '2025-12',
          traffic_comparison_month: '2015-01',
          traffic_months_count: '132',
          period_from: '2025-12-01',
          period_to: '2025-12-31'
        }),
      /от 1 до 120/
    );
  });

  it('[DISCREPANCY #5] single-month 1000-01 produces comparison 0999-12 in setGscRange and fails Sidebar validateReportRequest (unlike Code.gs)', () => {
    const { handlers } = createSeededRpcHandlers();
    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    sandbox.getElement('reportType').value = 'traffic';
    sandbox.call('updateForm');
    sandbox.getElement('gscProperty').value = 'sc-domain:alpha.example.test';
    sandbox.call('onGscPropertyChanged');

    sandbox.call('setGscRange', '1000-01', '1000-01', false);
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '1000-01');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '');

    assert.throws(
      () =>
        sandbox.call('validateReportRequest', {
          report_type: 'traffic',
          gsc_property: 'sc-domain:alpha.example.test',
          traffic_month: '1000-01',
          traffic_comparison_month: '0999-12',
          traffic_months_count: '1',
          period_from: '1000-01-01',
          period_to: '1000-01-31'
        }),
      /Выберите месяц сравнения трафика/
    );
  });
});

describe('Sidebar.html Topvisor vs GSC independence, all 7 composite tasks combinations, and overrides', () => {
  it('keeps Topvisor working dates (including cross-month and single-day) and GSC calendar months independent in composite tasks', () => {
    const { handlers } = createSeededRpcHandlers();
    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    sandbox.getElement('reportType').value = 'tasks';
    sandbox.call('updateForm');

    sandbox.getElement('projectKey').value = 'tv1:101';
    sandbox.call('onProjectChanged');

    // Single-day click first (2026-09-09..2026-09-09), then second click expands to cross-month (2026-09-09..2026-10-08)
    sandbox.call('selectPositionDate', '2026-09-09');
    assert.equal(sandbox.getElement('periodFrom').value, '2026-09-09');
    assert.equal(sandbox.getElement('periodTo').value, '2026-09-09');

    sandbox.call('selectPositionDate', '2026-10-08');
    assert.equal(sandbox.getElement('periodFrom').value, '2026-09-09');
    assert.equal(sandbox.getElement('periodTo').value, '2026-10-08');

    // Now select GSC property and set multi-month range 2026-06..2026-08
    sandbox.getElement('gscProperty').value = 'sc-domain:alpha.example.test';
    sandbox.call('onGscPropertyChanged');
    sandbox.call('setGscRange', '2026-06', '2026-08', false);

    // Both calendars are visible simultaneously and Topvisor cross-month period is NOT overwritten by GSC:
    assert.equal(sandbox.getElement('positionsCalendarFields').classList.contains('hidden'), false);
    assert.equal(sandbox.getElement('gscCalendarFields').classList.contains('hidden'), false);
    assert.equal(sandbox.getElement('periodFrom').value, '2026-09-09');
    assert.equal(sandbox.getElement('periodTo').value, '2026-10-08');
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-08');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-06');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '3');

    // Switching GSC property does NOT reset Topvisor dates:
    sandbox.getElement('gscProperty').value = 'https://beta.example.test/shop/';
    sandbox.call('onGscPropertyChanged');
    sandbox.call('setGscRange', '2026-07', '2026-09', false);
    assert.equal(sandbox.getElement('periodFrom').value, '2026-09-09');
    assert.equal(sandbox.getElement('periodTo').value, '2026-10-08');

    // Switching Topvisor project does NOT reset GSC months:
    sandbox.getElement('projectKey').value = 'tv2:202';
    sandbox.call('onProjectChanged');
    sandbox.call('selectPositionDate', '2026-09-15');
    assert.equal(sandbox.getElement('gscCurrentMonth').value, '2026-09');
    assert.equal(sandbox.getElement('gscComparisonMonth').value, '2026-07');
    assert.equal(sandbox.getElement('gscMonthsCount').value, '3');

    // Clearing Topvisor while GSC stays active switches #periodFrom/#periodTo to GSC calendar bounds:
    sandbox.getElement('projectKey').value = '';
    sandbox.call('onProjectChanged');
    assert.equal(sandbox.getElement('periodFrom').value, '2026-09-01');
    assert.equal(sandbox.getElement('periodTo').value, '2026-09-30');

    // Clearing GSC too (Tracker-only) clears #periodFrom/#periodTo to '':
    sandbox.getElement('gscProperty').value = '';
    sandbox.call('onGscPropertyChanged');
    assert.equal(sandbox.getElement('periodFrom').value, '');
    assert.equal(sandbox.getElement('periodTo').value, '');
  });

  it('submits all 7 non-empty composite tasks combinations end-to-end into Code.gs and rejects 0 sources / invalid inputs', () => {
    const codeGs = createCodeGsSandbox();
    const { handlers, submittedPayloads } = createSeededRpcHandlers();
    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    function resetCompositeForm() {
      sandbox.getElement('reportType').value = 'tasks';
      sandbox.getElement('projectKey').value = '';
      sandbox.getElement('gscProperty').value = '';
      sandbox.getElement('taskSheetUrl').value = '';
      sandbox.getElement('month').value = '';
      sandbox.call('updateForm');
    }

    // 0-source rejection
    resetCompositeForm();
    sandbox.call('submitReport');
    assert.equal(submittedPayloads.length, 0);
    assert.equal(sandbox.getElement('status').className, 'error');
    assert.match(sandbox.getElement('status').textContent, /хотя бы один источник/);

    const combinations = [
      {
        name: 'Topvisor-only',
        setup() {
          sandbox.getElement('projectKey').value = 'tv1:101';
          sandbox.call('onProjectChanged');
          sandbox.call('selectPositionDate', '2026-09-09');
          sandbox.call('selectPositionDate', '2026-10-08');
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, 'tv1:101');
          assert.equal(payload.gsc_property, null);
          assert.equal(payload.task_sheet_url, null);
          assert.equal(payload.period_from, '2026-09-09');
          assert.equal(payload.period_to, '2026-10-08');
          assert.equal(payload.month, null);
        }
      },
      {
        name: 'GSC-only',
        setup() {
          sandbox.getElement('gscProperty').value = 'https://alpha.example.test/';
          sandbox.call('onGscPropertyChanged');
          sandbox.call('setGscRange', '2026-08', '2026-08', false);
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, null);
          assert.equal(payload.gsc_property, 'https://alpha.example.test/');
          assert.equal(payload.period_from, '2026-08-01');
          assert.equal(payload.period_to, '2026-08-31');
          assert.equal(payload.traffic_month, '2026-08');
          assert.equal(payload.traffic_comparison_month, '2026-07');
          assert.equal(payload.traffic_months_count, 1);
        }
      },
      {
        name: 'Tracker-only',
        setup() {
          sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
          sandbox.getElement('month').value = '2026-09';
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, null);
          assert.equal(payload.gsc_property, null);
          assert.equal(payload.task_sheet_url, SYNTHETIC_TRACKER_URL);
          assert.equal(payload.period_from, null);
          assert.equal(payload.period_to, null);
          assert.equal(payload.month, '2026-09');
        }
      },
      {
        name: 'Topvisor+GSC',
        setup() {
          sandbox.getElement('projectKey').value = 'tv1:101';
          sandbox.call('onProjectChanged');
          sandbox.call('selectPositionDate', '2026-09-09');
          sandbox.call('selectPositionDate', '2026-10-08');
          sandbox.getElement('gscProperty').value = 'sc-domain:alpha.example.test';
          sandbox.call('onGscPropertyChanged');
          sandbox.call('setGscRange', '2026-07', '2026-08', false);
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, 'tv1:101');
          assert.equal(payload.gsc_property, 'sc-domain:alpha.example.test');
          assert.equal(payload.period_from, '2026-09-09');
          assert.equal(payload.period_to, '2026-10-08');
          assert.equal(payload.traffic_month, '2026-08');
          assert.equal(payload.traffic_comparison_month, '2026-07');
          assert.equal(payload.traffic_months_count, 2);
        }
      },
      {
        name: 'Topvisor+Tracker (month fallback to period_to)',
        setup() {
          sandbox.getElement('projectKey').value = 'tv1:101';
          sandbox.call('onProjectChanged');
          sandbox.call('selectPositionDate', '2026-09-09');
          sandbox.call('selectPositionDate', '2026-10-08');
          sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, 'tv1:101');
          assert.equal(payload.task_sheet_url, SYNTHETIC_TRACKER_URL);
          assert.equal(payload.month, '2026-10');
        }
      },
      {
        name: 'GSC+Tracker (month fallback to traffic_month)',
        setup() {
          sandbox.getElement('gscProperty').value = 'sc-domain:alpha.example.test';
          sandbox.call('onGscPropertyChanged');
          sandbox.call('setGscRange', '2026-08', '2026-08', false);
          sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
        },
        assertServerPayload(payload) {
          assert.equal(payload.gsc_property, 'sc-domain:alpha.example.test');
          assert.equal(payload.task_sheet_url, SYNTHETIC_TRACKER_URL);
          assert.equal(payload.period_from, '2026-08-01');
          assert.equal(payload.period_to, '2026-08-31');
          assert.equal(payload.month, '2026-08');
        }
      },
      {
        name: 'Topvisor+GSC+Tracker (explicit month overrides fallback)',
        setup() {
          sandbox.getElement('projectKey').value = 'tv2:202';
          sandbox.call('onProjectChanged');
          sandbox.call('selectPositionDate', '2026-09-15');
          sandbox.getElement('gscProperty').value = 'https://beta.example.test/shop/';
          sandbox.call('onGscPropertyChanged');
          sandbox.call('setGscRange', '2026-06', '2026-08', false);
          sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
          sandbox.getElement('month').value = '2026-07';
        },
        assertServerPayload(payload) {
          assert.equal(payload.project_key, 'tv2:202');
          assert.equal(payload.gsc_property, 'https://beta.example.test/shop/');
          assert.equal(payload.task_sheet_url, SYNTHETIC_TRACKER_URL);
          assert.equal(payload.period_from, '2026-09-15');
          assert.equal(payload.period_to, '2026-09-15');
          assert.equal(payload.traffic_month, '2026-08');
          assert.equal(payload.traffic_comparison_month, '2026-06');
          assert.equal(payload.traffic_months_count, 3);
          assert.equal(payload.month, '2026-07');
        }
      }
    ];

    for (const combo of combinations) {
      resetCompositeForm();
      combo.setup();
      const beforeCount = submittedPayloads.length;
      sandbox.call('submitReport');
      assert.equal(submittedPayloads.length, beforeCount + 1, `Expected submit for ${combo.name}`);
      const clientFormData = submittedPayloads[submittedPayloads.length - 1];

      // Verify Code.gs server contract accepts exact Sidebar formData:
      assert.equal(codeGs.call('validateFormData_', clientFormData), true, `Code.gs validate ${combo.name}`);
      const serverPayload = codeGs.call('buildPayload_', clientFormData);
      combo.assertServerPayload(serverPayload);
    }

    // Tracker-only blank month rejected on client
    resetCompositeForm();
    sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
    sandbox.call('submitReport');
    assert.equal(sandbox.getElement('status').className, 'error');
    assert.match(sandbox.getElement('status').textContent, /месяц задач/);

    // Invalid Google Sheets URL rejected on client
    sandbox.getElement('taskSheetUrl').value = 'https://example.test/not-sheets';
    sandbox.getElement('month').value = '2026-09';
    sandbox.call('submitReport');
    assert.match(sandbox.getElement('status').textContent, /Google Sheets/);

    // Ambiguous GSC domain search ('alpha.example.test' matches both sc-domain: and https://) does NOT auto-select sc-domain:
    resetCompositeForm();
    sandbox.getElement('gscPropertySearch').value = 'alpha.example.test';
    sandbox.call('filterGscProperties');
    assert.equal(sandbox.getElement('gscProperty').value, '');
    assert.equal(sandbox.getElement('gscPropertySuggestions').classList.contains('hidden'), false);
    assert.equal(sandbox.getElement('gscPropertySuggestions').children.length, 2);
  });

  it('enforces explicit per-region Topvisor date overrides without silent substitution in collectPositionOverrides', () => {
    const { handlers, submittedPayloads } = createSeededRpcHandlers({
      getTopvisorPositionDates: (projectKey, from, to) => {
        if (!from && !to) {
          return {
            projectKey,
            dates: ['2026-09-09', '2026-09-10', '2026-10-07', '2026-10-08'],
            commonDates: [],
            configurations: [],
            missingConfigurations: [],
            requiresUserAction: false,
            commonPeriodReady: false,
            periodCheckEnabled: true
          };
        }
        return {
          projectKey,
          dates: ['2026-09-09', '2026-09-10', '2026-10-07', '2026-10-08'],
          commonDates: [],
          configurations: [{ region_index: 1 }, { region_index: 2 }],
          missingConfigurations: [
            {
              configuration_id: 'region:1',
              region_index: 1,
              lang: 'ru',
              searcher_name: 'Google',
              region_name: 'Region One',
              missing_from: true,
              missing_to: false,
              available_dates: ['2026-09-10', '2026-10-08', '2026-10-12']
            },
            {
              configuration_id: 'region:2',
              region_index: 2,
              lang: 'en',
              searcher_name: 'Yandex',
              region_name: 'Region Two',
              missing_from: true,
              missing_to: true,
              available_dates: ['2026-09-11', '2026-10-07']
            }
          ],
          requiresUserAction: true,
          commonPeriodReady: false,
          periodCheckEnabled: true
        };
      }
    });

    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    sandbox.getElement('reportType').value = 'positions';
    sandbox.call('updateForm');
    sandbox.getElement('projectKey').value = 'tv1:101';
    sandbox.call('onProjectChanged');
    sandbox.call('selectPositionDate', '2026-09-09');
    sandbox.call('selectPositionDate', '2026-10-08');

    // Mismatch panel is shown with 2 override cards and submit is blocked until user chooses dates:
    assert.equal(sandbox.getElement('positionMismatchPanel').classList.contains('hidden'), false);
    assert.equal(sandbox.getElement('positionOverrideRows').children.length, 2);
    assert.throws(() => sandbox.call('collectPositionOverrides'), /начальную дату для Google \/ Region One/);

    // Choosing a date absent from available_dates is rejected:
    sandbox.call('setPositionOverride', 1, 'date_from', '2026-09-09');
    sandbox.call('setPositionOverride', 2, 'date_from', '2026-09-11');
    sandbox.call('setPositionOverride', 2, 'date_to', '2026-10-07');
    assert.throws(() => sandbox.call('collectPositionOverrides'), /недоступна/);

    // Choosing date_from > selectedPositionTo ('2026-10-12' > '2026-10-08') is rejected:
    sandbox.call('setPositionOverride', 1, 'date_from', '2026-10-12');
    assert.throws(() => sandbox.call('collectPositionOverrides'), /дата начала позже даты окончания/);

    // Choosing valid explicit overrides (including single-day equal override 2026-10-08..2026-10-08 on region:1) succeeds:
    sandbox.call('setPositionOverride', 1, 'date_from', '2026-10-08');
    const collected = sandbox.call('collectPositionOverrides');
    assert.deepEqual(collected, {
      'region:1': { date_from: '2026-10-08' },
      'region:2': { date_from: '2026-09-11', date_to: '2026-10-07' }
    });

    sandbox.call('submitReport');
    assert.equal(submittedPayloads.length, 1);
    assert.deepEqual(submittedPayloads[0].position_date_overrides, collected);
  });
});

describe('Sidebar.html optional source-only profiles & controlled composite error rendering', () => {
  it('enforces 8 source-only UI profile fields, 1..50 char name, unavailable catalog warnings, and non-destructive delete', () => {
    const { handlers } = createSeededRpcHandlers({
      profiles: [
        {
          profile_id: 'prof_alpha',
          profile_name: 'Alpha Saved Profile',
          topvisor_project_key: 'tv1:101',
          topvisor_project_name: 'Synthetic Alpha',
          topvisor_project_url: 'https://alpha.example.test',
          gsc_property: 'sc-domain:alpha.example.test',
          task_sheet_url: SYNTHETIC_TRACKER_URL,
          is_active: true
        },
        {
          profile_id: 'prof_missing_sources',
          profile_name: 'Legacy Missing Catalog Profile',
          topvisor_project_key: 'tv1:9999',
          topvisor_project_name: 'Archived TV Project',
          topvisor_project_url: 'https://archived.example.test',
          gsc_property: 'sc-domain:archived.example.test',
          task_sheet_url: SYNTHETIC_TRACKER_URL,
          is_active: true
        }
      ]
    });

    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    // Populate active reportType, dates, GSC range, and month, then buildProfilePayload:
    sandbox.getElement('reportType').value = 'tasks';
    sandbox.call('updateForm');
    sandbox.getElement('profileId').value = 'prof_alpha';
    sandbox.call('onProfileChanged');
    sandbox.call('selectPositionDate', '2026-09-09');
    sandbox.call('selectPositionDate', '2026-10-08');
    sandbox.call('setGscRange', '2026-07', '2026-09', false);
    sandbox.getElement('month').value = '2026-10';

    const uiProfilePayload = sandbox.call('buildProfilePayload', 'prof_alpha', 'Alpha Saved Profile');
    assert.deepEqual(Object.keys(uiProfilePayload), [
      'profile_id',
      'profile_name',
      'topvisor_project_key',
      'topvisor_project_name',
      'topvisor_project_url',
      'gsc_property',
      'task_sheet_url',
      'is_active'
    ]);
    assert.deepEqual(uiProfilePayload, {
      profile_id: 'prof_alpha',
      profile_name: 'Alpha Saved Profile',
      topvisor_project_key: 'tv1:101',
      topvisor_project_name: 'Synthetic Alpha',
      topvisor_project_url: 'https://alpha.example.test',
      gsc_property: 'sc-domain:alpha.example.test',
      task_sheet_url: SYNTHETIC_TRACKER_URL,
      is_active: true
    });

    // validateProfilePayload boundaries: empty name, >50 chars, 50 chars, 0 sources
    assert.equal(sandbox.call('validateProfilePayload', { ...uiProfilePayload, profile_name: '   ' }, true), false);
    assert.equal(
      sandbox.call('validateProfilePayload', { ...uiProfilePayload, profile_name: 'A'.repeat(51) }, true),
      false
    );
    assert.equal(
      sandbox.call('validateProfilePayload', { ...uiProfilePayload, profile_name: 'A'.repeat(50) }, true),
      true
    );
    assert.equal(
      sandbox.call(
        'validateProfilePayload',
        {
          profile_id: '',
          profile_name: 'No Sources',
          topvisor_project_key: '',
          topvisor_project_name: '',
          topvisor_project_url: '',
          gsc_property: '',
          task_sheet_url: '',
          is_active: true
        },
        true
      ),
      false
    );

    // [DISCREPANCY #6] validateProfilePayload does NOT validate task_sheet_url Google Sheets prefix on profile save:
    assert.equal(
      sandbox.call(
        'validateProfilePayload',
        {
          profile_id: '',
          profile_name: 'Arbitrary Tracker URL',
          topvisor_project_key: '',
          topvisor_project_name: '',
          topvisor_project_url: '',
          gsc_property: '',
          task_sheet_url: 'https://example.test/not-a-google-sheet',
          is_active: true
        },
        true
      ),
      true
    );

    // Selecting a profile whose Topvisor/GSC IDs are missing from live catalogs keeps synthetic <option>s + emits warnings,
    // while blocking submit until available catalog items are selected:
    sandbox.getElement('profileId').value = 'prof_missing_sources';
    sandbox.call('onProfileChanged');
    assert.equal(sandbox.getElement('projectKey').value, 'tv1:9999');
    assert.equal(sandbox.getElement('gscProperty').value, 'sc-domain:archived.example.test');
    assert.match(sandbox.getElement('profileStatus').textContent, /Topvisor-проект из профиля сейчас недоступен в каталоге/);
    assert.match(sandbox.getElement('profileStatus').textContent, /Ресурс GSC из профиля сейчас недоступен подключённому Google-аккаунту/);

    assert.throws(
      () =>
        sandbox.call('validateReportRequest', {
          report_type: 'positions',
          project_key: 'tv1:9999',
          period_from: '2026-09-01',
          period_to: '2026-09-30'
        }),
      /Выберите проект Topvisor из списка/
    );

    // Deleting a selected profile leaves current sources populated in the form:
    sandbox.call('deleteSelectedProfile');
    assert.equal(sandbox.getElement('profileId').value, '');
    assert.equal(sandbox.getElement('taskSheetUrl').value, SYNTHETIC_TRACKER_URL);
  });

  it('renders controlled composite error links vs warning-bearing success and documents tasks moduleResults blind spot', () => {
    let nextReportResult = {
      ok: false,
      status: 'error',
      errorCode: 'TASK_PERIOD_NOT_FOUND',
      message: 'Не найден блок месяца в трекере.',
      warnings: ['Модуль задач завершился с ошибкой.'],
      storageFolderUrl: SYNTHETIC_FOLDER_URL,
      resultUrl: null,
      moduleResults: [
        { report_type: 'positions', status: 'success', result_url: SYNTHETIC_POS_SHEET_URL },
        { report_type: 'traffic', status: 'success', result_url: SYNTHETIC_TRAF_SHEET_URL },
        { report_type: 'tasks', status: 'error', error_code: 'TASK_PERIOD_NOT_FOUND', result_url: 'https://docs.google.com/document/d/SYNTHETIC_IGNORED' }
      ]
    };

    const { handlers } = createSeededRpcHandlers({
      runSeoReport: () => nextReportResult
    });
    const sandbox = createSidebarSandbox({
      fixedNowIso: '2026-11-12T12:00:00Z',
      rpcHandlers: handlers,
      autoInit: true
    });

    sandbox.getElement('reportType').value = 'tasks';
    sandbox.getElement('taskSheetUrl').value = SYNTHETIC_TRACKER_URL;
    sandbox.getElement('month').value = '2026-09';
    sandbox.call('updateForm');
    sandbox.call('submitReport');

    const statusEl = sandbox.getElement('status');
    assert.equal(statusEl.className, 'error');
    assert.match(statusEl.innerHTML, /TASK_PERIOD_NOT_FOUND/);
    assert.match(statusEl.innerHTML, /Позиции Topvisor — открыть/);
    assert.match(statusEl.innerHTML, /Трафик \/ GSC — открыть/);
    assert.match(statusEl.innerHTML, /Открыть папку проекта/);
    // renderFinalReportLinks ignores moduleResults items with report_type === 'tasks':
    assert.doesNotMatch(statusEl.innerHTML, /SYNTHETIC_IGNORED/);

    // When parent status is 'success' with warnings, CSS class becomes 'warning':
    nextReportResult = {
      ok: true,
      status: 'success',
      message: 'Итоговый отчёт сформирован.',
      warnings: ['Нет задач за выбранный период.'],
      resultUrl: SYNTHETIC_DOC_URL,
      moduleResults: []
    };
    sandbox.call('submitReport');
    assert.equal(statusEl.className, 'warning');
    assert.match(statusEl.innerHTML, /Итоговый отчёт — открыть/);
  });
});
