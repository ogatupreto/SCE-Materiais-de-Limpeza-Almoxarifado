import ExcelJS from 'exceljs';

export interface ExcelColumn {
  header: string;
  key: string;
  width?: number;
}

export async function buildExcelBuffer(options: {
  sheetName: string;
  title: string;
  subtitle?: string;
  columns: ExcelColumn[];
  rows: Array<Record<string, unknown>>;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SCE Materiais de Limpeza (Almoxarifado)';
  wb.created = new Date();

  const ws = wb.addWorksheet(options.sheetName.slice(0, 31));

  // Título
  ws.addRow([options.title]);
  ws.getRow(1).font = { bold: true, size: 14 };
  if (options.subtitle) {
    ws.addRow([options.subtitle]);
    ws.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF475569' } };
  }
  ws.addRow([]);

  const headerRowIdx = ws.rowCount + 1;
  ws.columns = options.columns.map((c) => ({
    key: c.key,
    width: c.width || 20,
  }));

  const headerRow = ws.addRow(options.columns.map((c) => c.header));
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  headerRow.height = 22;

  for (const row of options.rows) {
    ws.addRow(options.columns.map((c) => row[c.key] ?? ''));
  }

  ws.views = [{ state: 'frozen', ySplit: headerRowIdx }];
  ws.autoFilter = {
    from: { row: headerRowIdx, column: 1 },
    to: { row: headerRowIdx, column: options.columns.length },
  };

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
