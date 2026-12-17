import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { normalizeName } from './nameSimilarity.js';

export function cellToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object' && val !== null) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (obj.result !== undefined) return cellToString(obj.result);
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((r: { text?: string }) => r.text || '').join('').trim();
    }
  }
  return String(val).trim();
}

export function parseExcelNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = cellToString(val).replace(/\s/g, '').replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function parseOptionalId(val: unknown): number | null {
  const s = cellToString(val).replace(/^#/, '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function parseActiveFlag(val: unknown): boolean {
  const norm = normalizeName(cellToString(val));
  if (!norm) return true;
  return !['inativo', 'nao', 'false', '0', 'off'].includes(norm);
}

export async function loadFirstWorksheetFromStream(filePath: string): Promise<ExcelJS.Worksheet> {
  const wb = new ExcelJS.Workbook();
  const rs = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  await wb.xlsx.read(rs);
  const ws = wb.worksheets[0];
  if (!ws) {
    throw new Error('Planilha XLSX vazia (nenhuma aba encontrada).');
  }
  return ws;
}

export async function loadFirstWorksheetFromBuffer(buffer: Buffer): Promise<ExcelJS.Worksheet> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const ws = wb.worksheets[0];
  if (!ws) {
    throw new Error('Planilha XLSX vazia (nenhuma aba encontrada).');
  }
  return ws;
}
