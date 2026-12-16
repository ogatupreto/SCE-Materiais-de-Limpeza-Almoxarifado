import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { buildExcelBuffer } from './excelReportService.js';
import { DEFAULT_STREAM_BATCH_SIZE, sleepYield } from './importStreamService.js';
import { normalizeName } from './nameSimilarity.js';

export interface PostoExportRow {
  id: number;
  nome: string;
  codigo?: string;
  endereco_setor?: string;
  responsavel?: string;
  telefone?: string;
  observacoes?: string;
  ativo: boolean;
}

export interface ParsedPostoImportRow {
  linha_origem: number;
  id: number | null;
  nome: string;
  codigo: string;
  endereco_setor: string;
  responsavel: string;
  telefone: string;
  observacoes: string;
  ativo: boolean;
}

function cellToString(val: unknown): string {
  if (val === null || val === undefined) return '';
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

function parseOptionalId(val: unknown): number | null {
  const s = cellToString(val).replace(/^#/, '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseActive(val: unknown): boolean {
  const norm = normalizeName(cellToString(val));
  if (!norm) return true;
  return !['inativo', 'nao', 'false', '0', 'off'].includes(norm);
}

export async function buildPostosExcelBuffer(postos: PostoExportRow[]): Promise<Buffer> {
  return buildExcelBuffer({
    sheetName: 'Postos',
    title: 'Listagem de Postos de Serviço Cadastrados',
    subtitle: `Gerado em ${new Date().toLocaleString('pt-BR')} — Mantenha a coluna ID para atualizar postos existentes ou deixe em branco para cadastrar novos.`,
    columns: [
      { header: 'ID', key: 'id', width: 10 },
      { header: 'Nome', key: 'nome', width: 34 },
      { header: 'Código / Sigla', key: 'codigo', width: 18 },
      { header: 'Endereço / Setor', key: 'endereco_setor', width: 32 },
      { header: 'Responsável', key: 'responsavel', width: 24 },
      { header: 'Telefone', key: 'telefone', width: 18 },
      { header: 'Observações', key: 'observacoes', width: 30 },
      { header: 'Status', key: 'status', width: 12 },
    ],
    rows: postos.map((p) => ({
      id: p.id,
      nome: p.nome,
      codigo: p.codigo || '',
      endereco_setor: p.endereco_setor || '',
      responsavel: p.responsavel || '',
      telefone: p.telefone || '',
      observacoes: p.observacoes || '',
      status: p.ativo ? 'ATIVO' : 'INATIVO',
    })),
  });
}

/**
 * Lê planilha XLSX de Postos de Serviço via Stream de disco (fs.createReadStream 64KB),
 * emitindo lotes graduais com pausa cooperativa para não sobrecarregar CPU/RAM.
 */
export async function streamPostosXlsx(
  filePath: string,
  onBatch: (batch: ParsedPostoImportRow[], processedRows: number) => Promise<void> | void,
  options: { batchSize?: number; shouldAbort?: () => boolean } = {}
): Promise<{ totalParsed: number }> {
  const batchSize = options.batchSize || DEFAULT_STREAM_BATCH_SIZE;
  const wb = new ExcelJS.Workbook();
  const rs = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  await wb.xlsx.read(rs);

  const ws = wb.worksheets[0];
  if (!ws) {
    throw new Error('Planilha XLSX vazia (nenhuma aba encontrada).');
  }

  let headerRowFound = false;
  const colMap: Record<string, number> = {};
  let batch: ParsedPostoImportRow[] = [];
  let totalParsed = 0;

  for (let r = 1; r <= ws.rowCount; r++) {
    if (options.shouldAbort?.()) {
      return { totalParsed };
    }
    const row = ws.getRow(r);

    if (!headerRowFound) {
      const candidate: Record<string, number> = {};
      row.eachCell((cell, colNum) => {
        const norm = normalizeName(cellToString(cell.value));
        if (norm === 'id' || norm === 'identificador') {
          candidate.id = colNum;
        } else if (norm === 'nome' || norm === 'posto' || norm === 'posto de servico' || norm === 'nome do posto') {
          candidate.nome = colNum;
        } else if (norm === 'codigo sigla' || norm === 'codigo' || norm === 'sigla' || norm === 'cod') {
          candidate.codigo = colNum;
        } else if (norm === 'endereco setor' || norm === 'endereco' || norm === 'setor') {
          candidate.endereco_setor = colNum;
        } else if (norm === 'responsavel' || norm === 'contato') {
          candidate.responsavel = colNum;
        } else if (norm === 'telefone' || norm === 'tel' || norm === 'celular') {
          candidate.telefone = colNum;
        } else if (norm === 'observacoes' || norm === 'obs' || norm === 'observacao') {
          candidate.observacoes = colNum;
        } else if (norm === 'status' || norm === 'ativo') {
          candidate.ativo = colNum;
        }
      });

      if (candidate.nome) {
        headerRowFound = true;
        Object.assign(colMap, candidate);
      }
      continue;
    }

    const nome = cellToString(row.getCell(colMap.nome).value);
    const id = colMap.id ? parseOptionalId(row.getCell(colMap.id).value) : null;
    if (!nome && id === null) continue;

    batch.push({
      linha_origem: r,
      id,
      nome,
      codigo: colMap.codigo ? cellToString(row.getCell(colMap.codigo).value) : '',
      endereco_setor: colMap.endereco_setor ? cellToString(row.getCell(colMap.endereco_setor).value) : '',
      responsavel: colMap.responsavel ? cellToString(row.getCell(colMap.responsavel).value) : '',
      telefone: colMap.telefone ? cellToString(row.getCell(colMap.telefone).value) : '',
      observacoes: colMap.observacoes ? cellToString(row.getCell(colMap.observacoes).value) : '',
      ativo: colMap.ativo ? parseActive(row.getCell(colMap.ativo).value) : true,
    });
    totalParsed += 1;

    if (batch.length >= batchSize) {
      await onBatch(batch, totalParsed);
      batch = [];
      await sleepYield();
    }
  }

  if (!headerRowFound) {
    throw new Error(
      'Cabeçalho não reconhecido. Use o mesmo molde do botão "Exportar XLSX" (coluna obrigatória: Nome).'
    );
  }

  if (batch.length > 0 && !options.shouldAbort?.()) {
    await onBatch(batch, totalParsed);
  }

  return { totalParsed };
}
