import ExcelJS from 'exceljs';

export type PaymentControlExportColumn = {
  key: string;
  group: string;
  label: string;
  width: number;
  kind: 'text' | 'date' | 'money';
};

export type PaymentControlExportRow = Record<
  string,
  string | number | Date | null
>;

export async function paymentControlWorkbook(
  columns: PaymentControlExportColumn[],
  rows: PaymentControlExportRow[],
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Aristóteles';
  const sheet = workbook.addWorksheet('Control de pagos', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 2 }],
  });
  sheet.columns = columns.map((column) => ({
    key: column.key,
    width: column.width,
  }));
  const groupRow = sheet.getRow(1);
  const headerRow = sheet.getRow(2);
  columns.forEach((column, index) => {
    groupRow.getCell(index + 1).value = column.group;
    headerRow.getCell(index + 1).value = column.label;
  });
  let groupStart = 1;
  for (let index = 1; index <= columns.length; index += 1) {
    if (
      index === columns.length ||
      columns[index].group !== columns[groupStart - 1].group
    ) {
      if (index > groupStart) sheet.mergeCells(1, groupStart, 1, index);
      groupStart = index + 1;
    }
  }
  for (const row of rows)
    sheet.addRow(columns.map((column) => row[column.key] ?? null));

  const totals: (string | number | null)[] = columns.map((column) =>
    column.kind === 'money'
      ? rows.reduce(
          (sum, row) => {
            const value = row[column.key];
            return sum + (typeof value === 'number' ? value : 0);
          },
          0,
        )
      : null,
  );
  totals[0] = 'TOTAL GENERAL';
  const totalRow = sheet.addRow(totals);

  for (const row of [groupRow, headerRow]) {
    row.height = 30;
    row.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: row.number === 1 ? 'FF075985' : 'FF0E7490' },
      };
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
        wrapText: true,
      };
    });
  }
  columns.forEach((column, index) => {
    const excelColumn = sheet.getColumn(index + 1);
    if (column.kind === 'money') excelColumn.numFmt = '"S/" #,##0.00';
    if (column.kind === 'date') excelColumn.numFmt = 'dd/mm/yyyy';
    excelColumn.alignment = {
      vertical: 'middle',
      wrapText: column.kind === 'text',
    };
  });
  totalRow.height = 24;
  totalRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { bold: true, color: { argb: 'FF713F12' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    };
    cell.border = { top: { style: 'medium', color: { argb: 'FFF59E0B' } } };
  });
  sheet.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: 2, column: columns.length },
  };
  return workbook.xlsx.writeBuffer();
}
