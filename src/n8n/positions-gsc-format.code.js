  if (spec.type === 'gsc_queries') {
    const mainColumns = spec.filter_columns === 2 ? 2 : 4;
    const queryEnd = Number.isInteger(spec.query_rows) ? Math.min(size.rows, spec.query_rows + 2) : size.rows;
    setColumnWidth(sheetId, 0, 1, 360);
    setColumnWidth(sheetId, 1, mainColumns, 175);

    fillRange(sheetId, 0, Math.min(2, size.rows), 0, mainColumns, COLORS.headerGray);
    fillRange(sheetId, 2, queryEnd, 0, 1, COLORS.queryGray);

    numberFormat(sheetId, 2, queryEnd, 1, mainColumns === 2 ? 2 : 3, '0.00');
    if (mainColumns === 4) numberFormat(sheetId, 2, queryEnd, 3, 4, '+0.00;-0.00;0.00');

    if (Array.isArray(spec.top_block_rows)) {
      setColumnWidth(sheetId, mainColumns, mainColumns + 2, 175);
      fillRange(sheetId, 0, Math.min(1, size.rows), mainColumns, mainColumns + 2, COLORS.headerGray);
      for (const headerRow of spec.top_block_rows) {
        fillRange(sheetId, headerRow, headerRow + 1, mainColumns, mainColumns + 2, COLORS.mauve);
        fillRange(sheetId, headerRow + 1, headerRow + 5, mainColumns, mainColumns + 1, COLORS.mauve);
        numberFormat(sheetId, headerRow + 1, headerRow + 5, mainColumns + 1, mainColumns + 2, '0');
      }
      fillRange(sheetId, spec.coverage_row, spec.coverage_row + 1, mainColumns, mainColumns + 1, COLORS.mauve);
    }
  }
