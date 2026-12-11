import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-pdf-xlsx-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.PDF_OUTPUT_DIR = path.join(tmpDir, 'pdfs');

const { closeDb, getDb } = await import('../src/config/db.js');
const {
  buildDeliveryPdfFilename,
  generateAndSaveDeliveryPdf,
  sanitizeWindowsName,
} = await import('../src/services/pdfDeliveryService.js');
const { buildExcelBuffer } = await import('../src/services/excelReportService.js');

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('pdfDeliveryService — testes unitários', () => {
  it('sanitiza nomes para Windows removendo acentos e caracteres proibidos', () => {
    expect(sanitizeWindowsName('Posto São João / Bloco: A*?"<>|')).toBe('POSTO SAO JOAO BLOCO A');
    expect(sanitizeWindowsName('   Recepção   Central  ')).toBe('RECEPCAO CENTRAL');
  });

  it('monta o nome do PDF no padrão YYYYMMDD NOME_DO_POSTO NUMERO_DA_IMPRESSAO.pdf', () => {
    const dt = new Date(2026, 0, 5); // 2026-01-05
    expect(buildDeliveryPdfFilename(dt, 'Posto Norte / Ala 2', 3)).toBe('20260105 POSTO NORTE ALA 2 0003.pdf');
    expect(buildDeliveryPdfFilename(dt, '   ', 120)).toBe('20260105 POSTO 0120.pdf');
  });

  it('gera PDF A4 válido e salva em disco na pasta configurada', async () => {
    const res = await generateAndSaveDeliveryPdf({
      entregaId: 99,
      numeroImpressao: 42,
      dataHora: new Date(2026, 11, 11, 9, 15),
      posto: {
        nome: 'Posto Portaria Principal',
        codigo: 'PP-01',
        endereco_setor: 'Entrada Norte',
        responsavel: 'Maria Silva',
      },
      separadorNome: 'Carlos Almoxarife',
      observacoes: 'Entregar antes das 10h',
      itens: [
        { produto_id: 1, nome: 'Detergente Neutro', unidade: 'UN', quantidade: 10 },
        { produto_id: 2, nome: 'Álcool 70% 1L', unidade: 'UN', quantidade: 4 },
      ],
    });

    expect(res.filename).toBe('20261211 POSTO PORTARIA PRINCIPAL 0042.pdf');
    expect(fs.existsSync(res.fullPath)).toBe(true);
    expect(res.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(fs.statSync(res.fullPath).size).toBeGreaterThan(500);
  });
});

describe('excelReportService — testes unitários', () => {
  it('gera buffer XLSX legível com título, cabeçalho, linhas e trunca nome de aba > 31 chars', async () => {
    const buf = await buildExcelBuffer({
      sheetName: 'NomeDeAbaExtremamenteLongoQuePassaDe31Caracteres',
      title: 'Relatório Teste',
      subtitle: 'Subtítulo filtro',
      columns: [
        { header: 'Posto', key: 'posto', width: 25 },
        { header: 'Qtd', key: 'qtd', width: 12 },
      ],
      rows: [
        { posto: 'Posto A', qtd: 12 },
        { posto: 'Posto B', qtd: 8 },
      ],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    expect(wb.worksheets).toHaveLength(1);
    const ws = wb.worksheets[0];
    expect(ws.name.length).toBeLessThanOrEqual(31);
    expect(ws.getRow(1).getCell(1).value).toBe('Relatório Teste');
    expect(ws.getRow(2).getCell(1).value).toBe('Subtítulo filtro');
    expect(ws.getRow(4).getCell(1).value).toBe('Posto');
    expect(ws.getRow(5).getCell(1).value).toBe('Posto A');
    expect(ws.getRow(5).getCell(2).value).toBe(12);
    expect(ws.getRow(6).getCell(1).value).toBe('Posto B');
    expect(ws.getRow(6).getCell(2).value).toBe(8);
  });
});
