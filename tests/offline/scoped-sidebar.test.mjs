import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInContext } from 'node:vm';
import {
  createCodeGsSandbox,
  createSidebarSandbox,
  parseSidebarHtmlSnapshot
} from '../../tools/offline/apps-script-sandbox.mjs';

const TRACKER = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRACKER/edit';
const OTHER_TRACKER = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_OTHER_TRACKER/edit';
const PROPERTY = 'sc-domain:example.test';
const PROJECT = 'tv1:101';

const markup = readFileSync(new URL('../../src/apps-script/Sidebar.html', import.meta.url), 'utf8');
const controls = new Map(parseSidebarHtmlSnapshot(markup).elementSpecs.map(({ attrs }) => [attrs.id, attrs]));

function createPanel(runReport = () => ({ status: 'success' })) {
  const submitted = [];
  const profiles = ['first', 'second'].map(profile_id => ({
    profile_id,
    profile_name: profile_id,
    task_sheet_url: TRACKER,
    is_active: true
  }));
  const sandbox = createSidebarSandbox({
    target: 'candidate',
    autoInit: true,
    rpcHandlers: {
      getTopvisorProjects: () => ({ projects: [{ project_key: PROJECT, name: 'Synthetic project' }] }),
      getGscProperties: () => ({ properties: [{ siteProperty: PROPERTY }] }),
      getSeoProjectProfiles: () => ({ profiles }),
      getReportCalendarMarks: () => ({ periods: [] }),
      getTopvisorPositionDates: () => ({ dates: [], configurations: [], periodCheckEnabled: true }),
      getGscAvailableDates: () => ({ dates: [] }),
      runSeoReport: data => {
        submitted.push(data);
        return runReport(data);
      }
    }
  });

  function dispatch(id, event) {
    const handler = controls.get(id)[`on${event}`];
    assert.ok(handler, `#${id} has an inline ${event} handler`);
    runInContext(handler, sandbox.context);
  }

  function set(id, value, event = 'change') {
    sandbox.getElement(id).value = value;
    dispatch(id, event);
  }

  const checkbox = sandbox.getElement('tasksResolutionOptIn');
  function optIn(checked = true) {
    assert.equal(checkbox.disabled, false);
    checkbox.checked = checked;
    dispatch(checkbox.id, 'change');
    assert.equal(checkbox.checked, checked);
  }

  function submit() {
    const previousCount = submitted.length;
    dispatch('submitButton', 'click');
    assert.equal(submitted.length, previousCount + 1, sandbox.getElement('status').textContent);
    return submitted.at(-1);
  }

  set('reportType', 'tasks');
  return { sandbox, checkbox, optIn, set, submit };
}

it('requires a tracker, effective month and explicit checkbox change before forwarding opt-in', () => {
  const { sandbox, checkbox, optIn, set, submit } = createPanel();
  const fields = sandbox.getElement('tasksResolutionFields');
  assert.equal(checkbox.type, 'checkbox');
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, true);
  assert.equal(fields.classList.contains('hidden'), true);

  set('month', '2026-09', 'input');
  set('taskSheetUrl', 'https://example.test/not-a-tracker', 'input');
  assert.equal(checkbox.disabled, true);

  set('taskSheetUrl', TRACKER, 'input');
  assert.equal(fields.classList.contains('hidden'), false);
  assert.equal(checkbox.disabled, false);
  assert.match(sandbox.getElement('tasksResolutionHelp').textContent, /только заранее выбранные строки.*2026-09.*устарела/);
  assert.equal(Object.hasOwn(submit(), 'tasks_resolution_opt_in'), false);

  checkbox.checked = true;
  assert.equal(Object.hasOwn(submit(), 'tasks_resolution_opt_in'), false);

  optIn();
  const formData = submit();
  assert.equal(formData.tasks_resolution_opt_in, true);
  const serverPayload = createCodeGsSandbox({ target: 'candidate' }).call('buildPayload_', formData);
  assert.equal(serverPayload.month, '2026-09');
  assert.equal(serverPayload.task_sheet_url, TRACKER);
  assert.equal(serverPayload.tasks_resolution_opt_in, true);

  optIn(false);
  assert.equal(Object.hasOwn(submit(), 'tasks_resolution_opt_in'), false);
});

it('resets consent for tracker, month, profile, source and report-type changes', () => {
  const { checkbox, optIn, set, submit } = createPanel();
  set('profileId', 'first');
  set('month', '2026-09', 'input');
  optIn();

  for (const [id, alternate, original, event] of [
    ['taskSheetUrl', OTHER_TRACKER, TRACKER, 'input'],
    ['month', '2026-08', '2026-09', 'input'],
    ['profileId', 'second', 'first', 'change'],
    ['gscProperty', PROPERTY, '', 'change'],
    ['projectKey', PROJECT, '', 'change'],
    ['reportType', 'traffic', 'tasks', 'change']
  ]) {
    set(id, alternate, event);
    assert.equal(checkbox.checked, false, id);
    set(id, original, event);
    assert.equal(checkbox.checked, false, id);
    assert.equal(Object.hasOwn(submit(), 'tasks_resolution_opt_in'), false, id);
    optIn();
  }
});

it('tracks the existing GSC and Topvisor fallback months and requires a task month in explicit GSC mode', () => {
  const { sandbox, checkbox, optIn, set, submit } = createPanel();
  const help = sandbox.getElement('tasksResolutionHelp');
  set('taskSheetUrl', TRACKER, 'input');
  assert.equal(checkbox.disabled, true);

  set('gscProperty', PROPERTY);
  sandbox.call('selectGscMonth', '2026-09');
  assert.match(help.textContent, /2026-09/);
  optIn();
  sandbox.call('selectGscMonth', '2026-10');
  assert.equal(checkbox.checked, false);
  assert.match(help.textContent, /2026-10/);

  optIn();
  set('gscPeriodMode', 'explicit');
  assert.equal(checkbox.disabled, true);
  assert.equal(checkbox.checked, false);
  set('gscPeriodMode', 'calendar');
  assert.equal(checkbox.disabled, false);
  assert.equal(checkbox.checked, false);

  set('projectKey', PROJECT);
  sandbox.call('selectPositionDate', '2026-07-15');
  assert.match(help.textContent, /2026-07/);
  optIn();
  sandbox.call('selectPositionDate', '2026-08-15');
  assert.equal(checkbox.checked, false);
  assert.match(help.textContent, /2026-08/);
  optIn();
  const formData = submit();
  const serverPayload = createCodeGsSandbox({ target: 'candidate' }).call('buildPayload_', formData);
  assert.equal(serverPayload.month, '2026-08');
  assert.equal(serverPayload.tasks_resolution_opt_in, true);
});

it('rechecks eligibility at submit even if a control changes without its normal event', () => {
  const { sandbox, checkbox, optIn, set, submit } = createPanel();
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  optIn();
  sandbox.getElement('month').value = '2026-10';
  assert.equal(Object.hasOwn(submit(), 'tasks_resolution_opt_in'), false);
  assert.equal(checkbox.checked, false);

  set('gscProperty', PROPERTY);
  optIn();
  sandbox.getElement('taskSheetUrl').value = '';
  const data = submit();
  assert.equal(data.task_sheet_url, '');
  assert.equal(Object.hasOwn(data, 'tasks_resolution_opt_in'), false);
  assert.equal(checkbox.disabled, true);
});

const SOURCE_TOKEN = 'sha256:' + 'a'.repeat(64);
const REFRESHED_TOKEN = 'sha256:' + 'b'.repeat(64);

const AMBIGUOUS_TRACKER = {
  status: 'error',
  errorCode: 'ALL_SELECTED_SOURCES_FAILED',
  moduleResults: [{ report_type: 'tasks', status: 'error', error_code: 'TASK_PERIOD_AMBIGUOUS' }],
  tasksBlockCandidates: {
    source_token: SOURCE_TOKEN,
    current: [
      { heading: 'Сентябрь', row: 57, working_month: 4, task_count: 2 },
      { heading: 'Сентябрь', row: 86, working_month: 5, task_count: 3 }
    ],
    next: [{ heading: 'Октябрь', row: 120, task_count: 1 }]
  }
};

it('offers automatic and known tracker block selection before any report is run', () => {
  const { sandbox, optIn, set, submit } = createPanel();
  const mode = sandbox.getElement('tasksBlockSelectionMode');
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  assert.equal(mode.value, 'automatic');
  assert.equal(mode.options.find(option => option.value === 'candidates').disabled, true);
  assert.equal(Object.hasOwn(submit(), 'tasks_block_selection'), false);

  optIn();
  set('tasksBlockSelectionMode', 'manual');
  assert.equal(sandbox.getElement('tasksBlockManualFields').classList.contains('hidden'), false);
  assert.equal(sandbox.getElement('tasksResolutionOptIn').checked, false);
  sandbox.getElement('tasksBlockCurrentHeading').value = ' Сентябрь ';
  sandbox.getElement('tasksBlockCurrentWorkingMonth').value = '4';
  sandbox.getElement('tasksBlockNextWorkingMonth').value = '5';
  const form = submit();
  assert.deepEqual(structuredClone(form.tasks_block_selection), {
    current: [{ heading: 'Сентябрь', working_month: 4 }],
    next: [{ working_month: 5 }]
  });
  assert.equal(Object.hasOwn(form, 'tasks_resolution_opt_in'), false);

  sandbox.getElement('tasksBlockNextWorkingMonth').value = '';
  assert.deepEqual(structuredClone(submit().tasks_block_selection.next), []);
  sandbox.getElement('tasksBlockCurrentWorkingMonth').value = '2.5';
  sandbox.call('submitReport');
  assert.match(sandbox.getElement('status').textContent, /целый номер рабочего месяца/);

  set('tasksBlockSelectionMode', 'automatic');
  assert.equal(Object.hasOwn(submit(), 'tasks_block_selection'), false);
});

it('renders returned candidates by heading and count, keeps automatic default, and uses only selected blocks', () => {
  const { sandbox, set, submit } = createPanel(() => AMBIGUOUS_TRACKER);
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  assert.equal(Object.hasOwn(submit(), 'tasks_block_selection'), false);

  const mode = sandbox.getElement('tasksBlockSelectionMode');
  const option = mode.options.find(item => item.value === 'candidates');
  const current = sandbox.getElement('tasksBlockCurrentCandidates');
  const next = sandbox.getElement('tasksBlockNextCandidates');
  assert.equal(mode.value, 'automatic');
  assert.equal(option.hidden, false);
  assert.match(sandbox.getElement('status').innerHTML, /Выбрать из найденных/);
  assert.match(current.textContent, /Сентябрь, рабочий месяц 4, задач 2/);
  assert.doesNotMatch(current.textContent, /57|86/);

  set('tasksBlockSelectionMode', 'candidates');
  assert.equal(sandbox.getElement('tasksBlockCandidatesFields').classList.contains('hidden'), false);
  current.children[0].children[0].checked = true;
  current.children[1].children[0].checked = true;
  next.children[0].children[0].checked = true;
  assert.deepEqual(structuredClone(submit().tasks_block_selection), {
    current: [
      { heading: 'Сентябрь', row: 57, working_month: 4 },
      { heading: 'Сентябрь', row: 86, working_month: 5 }
    ],
    next: [{ heading: 'Октябрь', row: 120 }],
    source_token: SOURCE_TOKEN
  });

  set('taskSheetUrl', OTHER_TRACKER, 'input');
  set('taskSheetUrl', TRACKER, 'input');
  assert.equal(mode.value, 'automatic');
  assert.equal(option.disabled, true);
  assert.equal(current.children.length, 0);
  assert.equal(next.children.length, 0);
  assert.equal(Object.hasOwn(submit(), 'tasks_block_selection'), false);
});

it('discards block choices from an earlier run after switching away from and back to its context', () => {
  const panel = createPanel(() => {
    panel.set('month', '2026-10', 'input');
    panel.set('month', '2026-09', 'input');
    return AMBIGUOUS_TRACKER;
  });
  const { sandbox, set, submit } = panel;
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  submit();
  const mode = sandbox.getElement('tasksBlockSelectionMode');
  assert.equal(mode.options.find(item => item.value === 'candidates').disabled, true);
  assert.equal(sandbox.getElement('tasksBlockCurrentCandidates').children.length, 0);

  set('tasksBlockSelectionMode', 'manual');
  sandbox.getElement('tasksBlockCurrentHeading').value = 'Сентябрь';
  sandbox.getElement('month').value = '2026-10';
  assert.equal(Object.hasOwn(submit(), 'tasks_block_selection'), false);
  assert.equal(mode.value, 'automatic');
  assert.equal(sandbox.getElement('tasksBlockCurrentHeading').value, '');
});

it('keeps the GSC-only composite period while excluding a previously entered tracker month and selection', () => {
  const { sandbox, set, submit } = createPanel();
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-06', 'input');
  set('tasksBlockSelectionMode', 'manual');
  sandbox.getElement('tasksBlockCurrentHeading').value = 'Июнь';
  set('gscProperty', PROPERTY);
  sandbox.call('setGscRange', '2026-09', '2026-10', false);
  set('taskSheetUrl', '', 'input');

  assert.equal(sandbox.getElement('month').value, '2026-06');
  assert.equal(sandbox.getElement('monthFields').classList.contains('hidden'), true);
  const form = submit();
  assert.equal(form.month, '');
  assert.equal(Object.hasOwn(form, 'tasks_block_selection'), false);
  const server = createCodeGsSandbox({ target: 'candidate' });
  const payload = server.call('buildPayload_', { ...form, month: '2026-06' });
  assert.deepEqual([payload.month, payload.period_from, payload.period_to], [null, '2026-10-01', '2026-10-31']);
  assert.deepEqual([payload.traffic_month, payload.traffic_comparison_month, payload.traffic_months_count],
    ['2026-10', '2026-09', 2]);
});

const MISSING_COMPARISON = 'За выбранный период сравнения GSC не вернул итоговые данные.';
const DISPLAYED_COMPARISON = 'За выбранный период сравнения Google Search Console не вернул итоговые данные.';
const COMPOSITE_REPORT = 'https://docs.google.com/document/d/SYNTHETIC_FINAL/edit';
const TRAFFIC_REPORT = 'https://docs.google.com/spreadsheets/d/SYNTHETIC_TRAFFIC/edit';

function submitCompositeWithWarnings(summarySuffix = '', additionalWarnings = []) {
  const terminalResponse = {
    report_type: 'tasks',
    status: 'success',
    job_status: 'done',
    message: `Итоговый клиентский SEO-отчёт сформирован с замечаниями. ${MISSING_COMPARISON}${summarySuffix}`,
    warnings: [MISSING_COMPARISON, ...additionalWarnings],
    result_url: COMPOSITE_REPORT,
    module_results: [{
      report_type: 'traffic',
      status: 'success',
      source_provided: true,
      result_url: TRAFFIC_REPORT,
      warnings: [MISSING_COMPARISON]
    }]
  };
  const server = createCodeGsSandbox({ target: 'candidate' });
  const { sandbox, set, submit } = createPanel(form =>
    server.call('normalizeN8nReportResponse_', terminalResponse, 200, form));
  set('gscProperty', PROPERTY);
  sandbox.call('setGscRange', '2026-09', '2026-10', false);
  submit();
  return sandbox.getElement('status');
}

it('shows the Composite missing-comparison notice once and keeps warning styling and report links', () => {
  const status = submitCompositeWithWarnings();

  assert.equal(status.textContent.split(DISPLAYED_COMPARISON).length - 1, 1, status.innerHTML);
  assert.equal(status.classList.contains('warning'), true);
  assert.doesNotMatch(status.innerHTML, /<strong>Замечания:<\/strong>/u);
  assert.ok(status.innerHTML.includes(`href="${COMPOSITE_REPORT}">Итоговый отчёт — открыть</a>`));
  assert.ok(status.innerHTML.includes(`href="${TRAFFIC_REPORT}">Трафик / GSC — открыть</a>`));
});

it('retains unrelated and partially overlapping Composite warnings and escapes response text', () => {
  const overlappingWarning = 'Проверьте настройки проекта';
  const unsafeWarning = `Недоступен ресурс <img src=x onerror="alert('warning')"> & данные`;
  const status = submitCompositeWithWarnings(
    ` ${overlappingWarning} перед следующим запуском. <b>Диагностика</b>`,
    [overlappingWarning, unsafeWarning]);

  assert.equal(status.classList.contains('warning'), true);
  assert.ok(status.innerHTML.includes(`<li>${overlappingWarning}</li>`));
  assert.match(status.innerHTML, /<li>Недоступен ресурс &lt;img src=x onerror=&quot;alert\(&#39;warning&#39;\)&quot;&gt; &amp; данные<\/li>/u);
  assert.match(status.innerHTML, /&lt;b&gt;Диагностика&lt;\/b&gt;/u);
  assert.doesNotMatch(status.innerHTML, /<img\b|<b>Диагностика/u);
  assert.equal(status.textContent.split(DISPLAYED_COMPARISON).length - 1, 1, status.innerHTML);
});

it('displays both distinct GSC notices once when the summary already contains both sentences', () => {
  const partial = 'Трафик: не удалось загрузить часть дополнительных данных Google Search Console.';
  const status = submitCompositeWithWarnings(` ${partial}`, [partial]);
  for (const notice of [DISPLAYED_COMPARISON, partial]) {
    assert.equal(status.textContent.split(notice).length - 1, 1);
  }
  assert.equal(status.classList.contains('warning'), true);
  assert.doesNotMatch(status.innerHTML, /<strong>Замечания:<\/strong>/u);
});

it('distinguishes duplicate labels by sheet row and requires reselection with a refreshed source token', () => {
  const duplicateOptions = {
    ...AMBIGUOUS_TRACKER.tasksBlockCandidates,
    current: [
      { heading: 'Сентябрь', row: 57, task_count: 2 },
      { heading: 'Сентябрь', row: 86, task_count: 2 }
    ]
  };
  const { sandbox, set, submit } = createPanel(data => {
    if (data.tasks_block_selection?.source_token === REFRESHED_TOKEN) return { status: 'success' };
    return {
      ...AMBIGUOUS_TRACKER,
      tasksBlockCandidates: {
        ...duplicateOptions,
        source_token: data.tasks_block_selection ? REFRESHED_TOKEN : SOURCE_TOKEN
      }
    };
  });
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  submit();

  set('tasksBlockSelectionMode', 'candidates');
  const current = sandbox.getElement('tasksBlockCurrentCandidates');
  const next = sandbox.getElement('tasksBlockNextCandidates');
  assert.match(current.textContent, /строка 57/);
  assert.match(current.textContent, /строка 86/);
  assert.doesNotMatch(next.textContent, /строка 120/);
  assert.doesNotMatch(current.textContent, /sha256/);
  current.children[0].children[0].checked = true;
  assert.equal(submit().tasks_block_selection.source_token, SOURCE_TOKEN);

  assert.match(sandbox.getElement('status').innerHTML, /Трекер изменился.*обновлённого списка/);
  assert.equal(current.children[0].children[0].checked, false);
  sandbox.call('submitReport');
  assert.match(sandbox.getElement('status').textContent, /Укажите блок за отчётный месяц/);
  current.children[1].children[0].checked = true;
  assert.deepEqual(structuredClone(submit().tasks_block_selection), {
    current: [{ heading: 'Сентябрь', row: 86 }],
    next: [],
    source_token: REFRESHED_TOKEN
  });
});

it('rejects malformed or oversized candidate catalogs and leaves fresh manual selection available', () => {
  let candidates = { ...AMBIGUOUS_TRACKER.tasksBlockCandidates, source_token: 'stale' };
  const { sandbox, set, submit } = createPanel(() => ({
    ...AMBIGUOUS_TRACKER, tasksBlockCandidates: candidates
  }));
  set('taskSheetUrl', TRACKER, 'input');
  set('month', '2026-09', 'input');
  const mode = sandbox.getElement('tasksBlockSelectionMode');
  const option = mode.options.find(item => item.value === 'candidates');
  submit();
  assert.equal(option.disabled, true);

  candidates = {
    ...AMBIGUOUS_TRACKER.tasksBlockCandidates,
    current: Array.from({ length: 41 }, (_, index) => ({
      heading: 'Сентябрь', row: index + 1, task_count: 1
    }))
  };
  submit();
  assert.equal(option.disabled, true);
  assert.equal(sandbox.getElement('tasksBlockCurrentCandidates').children.length, 0);

  set('tasksBlockSelectionMode', 'manual');
  sandbox.getElement('tasksBlockCurrentHeading').value = 'Сентябрь';
  const selection = submit().tasks_block_selection;
  assert.deepEqual(structuredClone(selection), { current: [{ heading: 'Сентябрь' }], next: [] });
});
