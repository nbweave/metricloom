function styleTopvisorRegion(sheetId, title, size, mainColumns) {
  const values = writtenValues(title);
  const hasComparison = mainColumns === 5;
  const positionEnd = hasComparison ? 4 : 3;

  fillRange(sheetId, 0, Math.min(2, size.rows), 0, positionEnd, COLORS.headerGray);

  const lastMainRow = findLastMainDataRow(values, 2, mainColumns);
  if (lastMainRow >= 2) {
    fillRange(sheetId, 2, lastMainRow + 1, 0, 1, COLORS.queryGray);
    fillRange(sheetId, 2, lastMainRow + 1, 2, positionEnd, COLORS.yellow);
  }

  for (const headerRow of (hasComparison ? [2, 9] : [2])) {
    fillRange(sheetId, headerRow, headerRow + 1, mainColumns, mainColumns + 2, COLORS.mauve);
    fillRange(sheetId, headerRow + 1, headerRow + 5, mainColumns, mainColumns + 1, COLORS.mauve);
  }
}
