'use strict';

const TRACKER_COLUMNS = { 'П': 'ABCDEFGHIJ', 'Трекер': 'ABCDEFGHIJK' };
const TRACKER_BACKGROUND_FIELDS = 'backgroundColor,backgroundColorStyle';

function trackerGridUrl(spreadsheetId, sheetName, columns = null, rowCount = null) {
  if (typeof spreadsheetId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(spreadsheetId) ||
      !Object.hasOwn(TRACKER_COLUMNS, sheetName)) return '';
  const end = TRACKER_COLUMNS[sheetName].at(-1);
  const fullGrid = columns === null && rowCount === null;
  let ranges;
  if (fullGrid) {
    ranges = [`'${sheetName}'!A:${end}`];
  } else {
    if (!Array.isArray(columns) || !columns.length || !columns.every(column =>
      typeof column === 'string' && /^[A-Z]$/.test(column) && column <= end
    ) || !Number.isSafeInteger(rowCount) || rowCount < 1) return '';
    ranges = [...new Set(columns)].map(column => `'${sheetName}'!${column}1:${column}${rowCount}`);
  }
  const background = fullGrid ? ',' + TRACKER_BACKGROUND_FIELDS : '';
  const effective = fullGrid ? 'effectiveFormat(' + TRACKER_BACKGROUND_FIELDS + '),' : '';
  const fields = 'sheets(properties(title),data(startRow,startColumn,rowData(values(' +
    'formattedValue,userEnteredValue(stringValue),hyperlink,userEnteredFormat(textFormat(link(uri))' + background + '),' +
    effective +
    'textFormatRuns(startIndex,format(link(uri))),chipRuns(startIndex,chip(richLinkProperties(uri)))))))';
  return 'https://sheets.googleapis.com/v4/spreadsheets/' + spreadsheetId + '?' +
    ranges.map(range => 'ranges=' + encodeURIComponent(range)).join('&') +
    '&fields=' + encodeURIComponent(fields);
}

function trackerSummaryGridUrl(spreadsheetId, sheetName, rowCount) {
  if (!Object.hasOwn(TRACKER_COLUMNS, sheetName)) return '';
  return trackerGridUrl(spreadsheetId, sheetName, [...TRACKER_COLUMNS[sheetName]], rowCount);
}

// Keep the destination spelling unchanged. This validator works inside the
// n8n Code sandbox, which does not expose the host's URL constructor.
const HOST_LABEL = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?';
const HTTP_HOST = new RegExp('^https?://(' + HOST_LABEL + '(?:\\.' + HOST_LABEL +
  ')*\\.?|\\[[0-9a-f:.]+\\])(?::([0-9]{1,5}))?(?=[/?#]|$)', 'iu');

function isHttpTarget(url) {
  if (typeof url !== 'string' || /[\s<>"`{}\\^|\u0000-\u001f\u007f]/u.test(url)) return false;
  const authority = HTTP_HOST.exec(url);
  if (!authority || (authority[2] && Number(authority[2]) > 65535)) return false;
  const hostname = authority[1];
  if (hostname.startsWith('[')) {
    const halves = hostname.slice(1, -1).split('::');
    const groups = halves.flatMap(half => half ? half.split(':') : []);
    const last = groups.at(-1) ?? '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(last) && last.split('.').every(part => Number(part) <= 255)) {
      groups.splice(-1, 1, '0', '0');
    }
    return halves.length <= 2 && groups.every(group => /^[0-9a-f]{1,4}$/i.test(group)) &&
      (halves.length === 2 ? groups.length < 8 : groups.length === 8);
  }
  return !/^\d[\d.]*$/.test(hostname) ||
    (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) && hostname.split('.').every(part => Number(part) <= 255));
}

function taskReferenceLinks(reference, start = 0, spans = []) {
  if (typeof reference !== 'string') return [];
  const links = [];
  const add = (from, to, url) => {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > reference.length ||
        !isHttpTarget(url) || links.some(link => from < link.end && link.start < to)) return;
    links.push({ start: from, end: to, url });
  };
  if (Array.isArray(spans)) {
    for (const span of spans) {
      if (span) add(span.start, span.end, span.url);
    }
  }
  for (const match of reference.matchAll(/\S+/g)) {
    add(match.index, match.index + match[0].length, match[0]);
  }
  return links.sort((a, b) => a.start - b.start).map(link =>
    ({ start: start + link.start, end: start + link.end, url: link.url }));
}

// Some reads return chip offsets against the expanded text, including
// non-chip runs. The next run supplies the end of the current label.
function expandedChipSpans(display, runs) {
  const starts = runs.map((run, i) => run?.startIndex === undefined && i === 0 ? 0 : run?.startIndex);
  if (!runs.every((run, i) => {
    const start = starts[i];
    if (!run || typeof run !== 'object' || Array.isArray(run) ||
        !Number.isInteger(start) || start < 0 || start > display.length ||
        (i > 0 && start <= starts[i - 1])) return false;
    if (start === display.length && (i !== runs.length - 1 || Object.keys(run.chip ?? {}).length)) return false;
    const before = display.charCodeAt(start - 1);
    const after = display.charCodeAt(start);
    return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
  })) return [];
  return runs.map((run, i) => ({
    start: starts[i],
    end: starts[i + 1] ?? display.length,
    url: run.chip?.richLinkProperties?.uri,
  }));
}

// For strings containing the write-format @ placeholders, align the
// unchanged segments around the placeholders to recover the displayed spans.
function alignChipLabels(raw, display, chips) {
  const anchors = [
    raw.slice(0, chips[0].start),
    ...chips.slice(1).map((chip, i) => raw.slice(chips[i].start + 1, chip.start)),
    raw.slice(chips.at(-1).start + 1),
  ];
  if (!display.startsWith(anchors[0]) || !display.endsWith(anchors.at(-1))) return null;
  const last = display.length - anchors.at(-1).length;
  let offset = anchors[0].length;
  const labels = [];
  for (let i = 0; i < chips.length; i++) {
    const anchor = anchors[i + 1];
    let end = last;
    if (i < chips.length - 1) {
      if (!anchor) return null;
      end = display.indexOf(anchor, offset + 1);
      if (end < 0 || end + anchor.length >= last) return null;
      const duplicate = display.indexOf(anchor, end + 1);
      if (duplicate >= 0 && duplicate + anchor.length < last) return null;
    }
    if (end <= offset) return null;
    labels.push({ start: offset, end });
    offset = end + anchor.length;
  }
  return labels;
}

function cellLinkSpans(cell, collapseWhitespace) {
  const display = cell.formattedValue;
  const raw = cell.userEnteredValue?.stringValue;
  const cellTarget = cell.userEnteredFormat?.textFormat?.link?.uri;
  const reference = display.trim();
  const leading = display.length - display.trimStart().length;
  if (!reference) return [];
  const spans = [];
  const add = (from, to, url) => {
    if (!isHttpTarget(url)) return;
    const label = display.slice(from, to);
    if (!label.trim()) return;
    const first = from + label.length - label.trimStart().length - leading;
    const last = from + label.trimEnd().length - leading;
    const offset = index => collapseWhitespace
      ? reference.slice(0, index).replace(/\s+/g, ' ').length
      : index;
    spans.push({ start: offset(first), end: offset(last), url });
  };

  const chipRuns = cell.chipRuns ?? [];
  const richChips = chipRuns.filter(run => run?.chip?.richLinkProperties?.uri !== undefined);
  const textRuns = cell.textFormatRuns ?? [];
  if (richChips.length && raw === display) {
    for (const span of expandedChipSpans(display, chipRuns)) {
      add(span.start, span.end, span.url);
    }
  } else if (richChips.length) {
    const chips = richChips.map(run => ({ start: run.startIndex ?? 0, url: run.chip.richLinkProperties.uri }));
    if (typeof raw === 'string' && chips.every((chip, i) =>
      Number.isInteger(chip.start) && raw[chip.start] === '@' && (i === 0 || chips[i - 1].start < chip.start)
    )) {
      const labels = alignChipLabels(raw, display, chips);
      labels?.forEach((label, i) => add(label.start, label.end, chips[i].url));
    }
  }
  if (raw === display) {
    if (cellTarget) add(0, textRuns[0]?.startIndex ?? (textRuns.length ? 0 : display.length), cellTarget);
    textRuns.forEach((run, i) => {
      const start = run?.startIndex ?? 0;
      const end = i + 1 < textRuns.length ? textRuns[i + 1]?.startIndex : display.length;
      if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= display.length) {
        add(start, end, run?.format?.link?.uri ?? cellTarget);
      }
    });
  }

  // Sheets resolves the cell hyperlink itself, including HYPERLINK formulas.
  // Rich runs supply precise spans for mixed links in a single cell.
  if (!richChips.length && !textRuns.some(run => run?.format?.link?.uri) &&
      !spans.length) add(0, display.length, cell.hyperlink ?? cellTarget);
  return spans;
}

function trackerGridCells(response, expectedSheetName) {
  if (response?.error || !Array.isArray(response?.sheets)) return null;
  const sheets = response.sheets.filter(sheet => sheet?.properties?.title === expectedSheetName);
  if (sheets.length !== 1 || !Object.hasOwn(TRACKER_COLUMNS, expectedSheetName) ||
      (sheets[0].data !== undefined && !Array.isArray(sheets[0].data))) return null;
  const cells = [];
  const endCol = TRACKER_COLUMNS[expectedSheetName].at(-1).charCodeAt(0) - 65;
  for (const grid of sheets[0].data ?? []) {
    const startRow = grid?.startRow ?? 0;
    const startColumn = grid?.startColumn ?? 0;
    if (!grid || !Number.isSafeInteger(startRow) || startRow < 0 ||
        !Number.isInteger(startColumn) || startColumn < 0 || startColumn > endCol ||
        (grid.rowData !== undefined && !Array.isArray(grid.rowData))) return null;
    for (const [rowOffset, row] of (grid.rowData ?? []).entries()) {
      if (!row || (row.values !== undefined && !Array.isArray(row.values))) return null;
      for (const [colOffset, cell] of (row.values ?? []).entries()) {
        const col = startColumn + colOffset;
        if (col > endCol) return null;
        if (typeof cell?.formattedValue !== 'string' && !cell?.userEnteredFormat && !cell?.effectiveFormat) continue;
        if ((cell.chipRuns !== undefined && !Array.isArray(cell.chipRuns)) ||
            (cell.textFormatRuns !== undefined && !Array.isArray(cell.textFormatRuns))) return null;
        cells.push({ row: startRow + rowOffset, col, cell });
      }
    }
  }
  return cells;
}

function cellCoordinate(row, col) {
  return String.fromCharCode(65 + col) + (row + 1);
}

function indexTrackerLinks(cells, primaryValues, collapseWhitespace) {
  const result = {};
  for (const { row, col, cell } of cells) {
    if (typeof cell.formattedValue !== 'string' ||
        (primaryValues && cell.formattedValue !== primaryValues[row]?.[col])) continue;
    const spans = cellLinkSpans(cell, collapseWhitespace);
    if (spans.length) result[cellCoordinate(row, col)] = spans;
  }
  return result;
}

function uniqueTrackerRows(rows, taskIndex, columns) {
  const positions = new Map();
  for (const [row, values] of rows) {
    if (!String(values?.[taskIndex] ?? '').trim()) continue;
    const key = JSON.stringify(Array.from(columns, (_, col) => String(values[col] ?? '')));
    positions.set(key, positions.has(key) ? null : row);
  }
  return positions;
}

function readTrackerGrid(response, expectedSheetName, primaryValues, collapseWhitespace = false, taskColumn) {
  const cells = trackerGridCells(response, expectedSheetName);
  if (!cells || !Array.isArray(primaryValues)) return null;
  if (taskColumn === undefined) return indexTrackerLinks(cells, primaryValues, collapseWhitespace);
  const columns = TRACKER_COLUMNS[expectedSheetName];
  if (typeof taskColumn !== 'string' || taskColumn.length !== 1) return {};
  const taskIndex = columns.indexOf(taskColumn);
  if (taskIndex === -1) return {};

  const summaryCells = cells.filter(({ cell }) => typeof cell.formattedValue === 'string');
  const gridRows = new Map();
  const overlappingRows = new Set();
  for (const { row, col, cell } of summaryCells) {
    const values = gridRows.get(row) ?? [];
    if (Object.hasOwn(values, col)) overlappingRows.add(row);
    values[col] = cell.formattedValue;
    gridRows.set(row, values);
  }

  // Match unique row identities at the original coordinates. Identical rows
  // can exchange hidden link targets while leaving both visible reads equal.
  const gridPositions = uniqueTrackerRows(gridRows, taskIndex, columns);
  const matchingRows = new Set();
  for (const [key, row] of uniqueTrackerRows(primaryValues.entries(), taskIndex, columns)) {
    if (row !== null && gridPositions.get(key) === row && !overlappingRows.has(row)) matchingRows.add(row);
  }
  return indexTrackerLinks(summaryCells.filter(({ row }) => matchingRows.has(row)), primaryValues, collapseWhitespace);
}

function hasGrayBackground(cell) {
  for (const format of [cell.effectiveFormat, cell.userEnteredFormat]) {
    const style = format?.backgroundColorStyle;
    if (style?.themeColor) return false;
    const color = style?.rgbColor ?? format?.backgroundColor;
    if (!color) continue;
    const { red = 0, green = 0, blue = 0, alpha = 1 } = color;
    return Number.isFinite(red) && red > 0 && red < 1 && red === green && red === blue && alpha > 0;
  }
  return false;
}

function readTrackerGridValues(response, expectedSheetName) {
  const cells = trackerGridCells(response, expectedSheetName);
  if (!cells) return { error: true };
  const values = [];
  const grayCells = new Set();
  for (const { row, col, cell } of cells) {
    if (hasGrayBackground(cell)) grayCells.add(cellCoordinate(row, col));
    if (typeof cell.formattedValue !== 'string') continue;
    values[row] ??= [];
    while (values[row].length < col) values[row].push('');
    values[row][col] = cell.formattedValue;
  }
  for (let i = 0; i < values.length; i++) values[i] ??= [];
  return { range: `'${expectedSheetName}'!A:${TRACKER_COLUMNS[expectedSheetName].at(-1)}`, values,
    tracker_links: indexTrackerLinks(cells, null, false), tracker_gray_cells: [...grayCells] };
}

// The selection evidence maps each accepted task's existing source order
// to its worksheet row, including the block-relative legacy layouts.
function applyTasksTrackerLinks(items, grid, values, sheetName) {
  const result = items[0]?.json;
  if (!result?.tasks_ready || result.status !== 'success') return items;
  const evidence = result._tasks_recognition_evidence;
  const schema = evidence?.partition?.column_schema;
  const links = readTrackerGrid(grid, sheetName, values, true, schema?.task_col ?? null);
  if (links === null) {
    const warning = 'Не удалось прочитать ссылки из ячеек трекера. Явные URL в отчёте сохранены.';
    return [{ json: { ...result, warnings: [...(result.warnings ?? []), warning] } }];
  }

  const selection = evidence?.mapped_row_coordinates;
  const linkColumn = schema?.deliverable_ref_col;
  if (!selection || !Object.keys(links).length) return items;

  const renderedText = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  function spansFor(coordinate, value) {
    const spans = links[coordinate];
    if (!spans?.length) return;
    const row = Number(coordinate.slice(1)) - 1;
    const col = coordinate.charCodeAt(0) - 65;
    if (renderedText(values[row]?.[col]) === renderedText(value)) return spans;
  }
  function mapTasks(tasks, coordinates) {
    const source = new Map((coordinates ?? []).map(entry => [entry.source_order, entry]));
    function attach(task) {
      const entry = source.get(task.source_order);
      const titleCoordinate = entry?.source_coordinate ?? (entry && schema.task_col + entry.row_number);
      const linkCoordinate = entry?.link_coordinate ?? (entry && linkColumn + entry.row_number);
      const titleSpans = spansFor(titleCoordinate, task.task);
      const spans = spansFor(linkCoordinate, task.link);
      const children = task.children?.length ? { children: task.children.map(attach) } : {};
      return { ...task, ...children, ...(titleSpans && { task_link_spans: titleSpans }),
        ...(spans && { link_spans: spans }) };
    }
    return (tasks ?? []).map(attach);
  }

  return [{ json: { ...result,
    completed: mapTasks(result.completed, selection.current),
    waiting_client: mapTasks(result.waiting_client, selection.current),
    waiting_client_groups: (result.waiting_client_groups ?? []).map(group => ({
      ...group, tasks: mapTasks(group.tasks, selection.current),
    })),
    next_plan: mapTasks(result.next_plan, selection.next),
  } }];
}

module.exports = {
  trackerGridUrl, trackerSummaryGridUrl, readTrackerGrid, readTrackerGridValues, taskReferenceLinks, applyTasksTrackerLinks,
};
