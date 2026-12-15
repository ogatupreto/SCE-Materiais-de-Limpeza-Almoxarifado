import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { DEFAULT_STREAM_BATCH_SIZE, sleepYield } from './importStreamService.js';
import { normalizeName } from './nameSimilarity.js';

export interface ParsedEntregaImportItem {
  linha_origem: number;
  pedido_ref: string;
  data_entrega: string;
  status_entrega: string;
  posto_nome: string;
  produto_nome: string;
  unidade: string;
  quantidade: number;
  separador_nome: string;
  recebido_por: string;
}

const VALID_STATUSES = new Set(['EM_SEPARACAO', 'PRONTO_PARA_ENTREGA', 'IMPRESSO', 'ENTREGUE']);

function cellToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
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

export function normalizeDateCell(val: unknown): string {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const str = cellToString(val);
  if (!str) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const br = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2]}-${br[1]}`;
  }
  return new Date().toISOString().slice(0, 10);
}

function parseNumberCell(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = cellToString(val).replace(/\s/g, '').replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function normalizeStatus(raw: string): string {
  const up = raw.trim().toUpperCase().replace(/\s+/g, '_');
  return VALID_STATUSES.has(up) ? up : 'ENTREGUE';
}

export async function parseEntregasXlsx(buffer: Buffer): Promise<{
  itens: ParsedEntregaImportItem[];
  avisos: string[];
}> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const ws = wb.worksheets[0];
  if (!ws) {
    throw new Error('Planilha XLSX vazia (nenhuma aba encontrada).');
  }

  // Detecta automaticamente a linha do cabeçalho (linha 4 padrão do Exportar ou linha 1)
  let headerRowNum = -1;
  const colMap: Record<string, number> = {};

  const maxScan = Math.min(ws.rowCount, 15);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    const found: Record<string, number> = {};
    row.eachCell((cell, colNumber) => {
      const norm = normalizeName(cellToString(cell.value));
      if (norm === 'pedido' || norm === 'pedido id' || norm === 'entrega id') found.pedido_ref = colNumber;
      else if (norm === 'data' || norm === 'data entrega') found.data_entrega = colNumber;
      else if (norm === 'status') found.status_entrega = colNumber;
      else if (norm === 'posto de servico' || norm === 'posto') found.posto_nome = colNumber;
      else if (norm === 'material' || norm === 'produto' || norm === 'item') found.produto_nome = colNumber;
      else if (norm === 'unidade' || norm === 'un') found.unidade = colNumber;
      else if (norm === 'quantidade' || norm === 'qtd') found.quantidade = colNumber;
      else if (norm === 'separador') found.separador_nome = colNumber;
      else if (norm === 'recebido por' || norm === 'recebedor') found.recebido_por = colNumber;
    });

    if (found.posto_nome && found.produto_nome && found.quantidade) {
      headerRowNum = r;
      Object.assign(colMap, found);
      break;
    }
  }

  if (headerRowNum === -1) {
    throw new Error(
      'Cabeçalho não reconhecido. Use o mesmo molde do botão "Exportar XLSX" (colunas obrigatórias: Posto de Serviço, Material e Quantidade).'
    );
  }

  const itens: ParsedEntregaImportItem[] = [];
  const avisos: string[] = [];

  for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const postoNome = cellToString(row.getCell(colMap.posto_nome).value);
    const produtoNome = cellToString(row.getCell(colMap.produto_nome).value);
    const quantidade = parseNumberCell(row.getCell(colMap.quantidade).value);

    // Ignora linhas completamente vazias
    if (!postoNome && !produtoNome && quantidade === 0) continue;

    if (!postoNome || !produtoNome || quantidade <= 0) {
      avisos.push(`Linha ${r} incompleta (Posto="${postoNome}", Material="${produtoNome}", Qtd=${quantidade}) — incluída para revisão.`);
    }

    const pedidoRef = colMap.pedido_ref ? cellToString(row.getCell(colMap.pedido_ref).value).replace(/^#/, '') : '';
    const dataEntrega = colMap.data_entrega
      ? normalizeDateCell(row.getCell(colMap.data_entrega).value)
      : new Date().toISOString().slice(0, 10);
    const statusEntrega = colMap.status_entrega
      ? normalizeStatus(cellToString(row.getCell(colMap.status_entrega).value))
      : 'ENTREGUE';
    const unidade = (colMap.unidade ? cellToString(row.getCell(colMap.unidade).value) : 'UN').toUpperCase() || 'UN';
    const separadorNome = colMap.separador_nome ? cellToString(row.getCell(colMap.separador_nome).value) : '';
    const recebidoPor = colMap.recebido_por ? cellToString(row.getCell(colMap.recebido_por).value) : '';

    itens.push({
      linha_origem: r,
      pedido_ref: pedidoRef,
      data_entrega: dataEntrega,
      status_entrega: statusEntrega,
      posto_nome: postoNome,
      produto_nome: produtoNome,
      unidade,
      quantidade: quantidade > 0 ? quantidade : 1,
      separador_nome: separadorNome,
      recebido_por: recebidoPor,
    });
  }

  if (itens.length === 0) {
    throw new Error('Nenhuma linha de item encontrada na planilha abaixo do cabeçalho.');
  }

  return { itens, avisos };
}

/**
 * Leitura em Stream de disco (fs.createReadStream 64KB) de planilhas de Entregas,
 * emitindo lotes graduais com pausa cooperativa para não sobrecarregar a máquina.
 */
export async function streamEntregasXlsx(
  filePath: string,
  onBatch: (batch: ParsedEntregaImportItem[], avisos: string[], totalProcessed: number) => Promise<void> | void,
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

  let headerFound = false;
  const colMap: Record<string, number> = {};
  let batch: ParsedEntregaImportItem[] = [];
  let batchAvisos: string[] = [];
  let totalParsed = 0;

  for (let r = 1; r <= ws.rowCount; r++) {
    if (options.shouldAbort?.()) {
      return { totalParsed };
    }
    const row = ws.getRow(r);

    if (!headerFound) {
      const found: Record<string, number> = {};
      row.eachCell((cell, colNumber) => {
        const norm = normalizeName(cellToString(cell.value));
        if (norm === 'pedido' || norm === 'pedido id' || norm === 'entrega id') found.pedido_ref = colNumber;
        else if (norm === 'data' || norm === 'data entrega') found.data_entrega = colNumber;
        else if (norm === 'status') found.status_entrega = colNumber;
        else if (norm === 'posto de servico' || norm === 'posto') found.posto_nome = colNumber;
        else if (norm === 'material' || norm === 'produto' || norm === 'item') found.produto_nome = colNumber;
        else if (norm === 'unidade' || norm === 'un') found.unidade = colNumber;
        else if (norm === 'quantidade' || norm === 'qtd') found.quantidade = colNumber;
        else if (norm === 'separador') found.separador_nome = colNumber;
        else if (norm === 'recebido por' || norm === 'recebedor') found.recebido_por = colNumber;
      });
      if (found.posto_nome && found.produto_nome && found.quantidade) {
        headerFound = true;
        Object.assign(colMap, found);
      }
      continue;
    }

    const postoNome = cellToString(row.getCell(colMap.posto_nome).value);
    const produtoNome = cellToString(row.getCell(colMap.produto_nome).value);
    const quantidade = parseNumberCell(row.getCell(colMap.quantidade).value);

    if (!postoNome && !produtoNome && quantidade === 0) continue;

    if (!postoNome || !produtoNome || quantidade <= 0) {
      batchAvisos.push(
        `Linha ${r} incompleta (Posto="${postoNome}", Material="${produtoNome}", Qtd=${quantidade}).`
      );
    }

    const pedidoRef = colMap.pedido_ref ? cellToString(row.getCell(colMap.pedido_ref).value).replace(/^#/, '') : '';
    const dataEntrega = colMap.data_entrega
      ? normalizeDateCell(row.getCell(colMap.data_entrega).value)
      : new Date().toISOString().slice(0, 10);
    const statusEntrega = colMap.status_entrega
      ? normalizeStatus(cellToString(row.getCell(colMap.status_entrega).value))
      : 'ENTREGUE';
    const unidade = (colMap.unidade ? cellToString(row.getCell(colMap.unidade).value) : 'UN').toUpperCase() || 'UN';
    const separadorNome = colMap.separador_nome ? cellToString(row.getCell(colMap.separador_nome).value) : '';
    const recebidoPor = colMap.recebido_por ? cellToString(row.getCell(colMap.recebido_por).value) : '';

    batch.push({
      linha_origem: r,
      pedido_ref: pedidoRef,
      data_entrega: dataEntrega,
      status_entrega: statusEntrega,
      posto_nome: postoNome,
      produto_nome: produtoNome,
      unidade,
      quantidade: quantidade > 0 ? quantidade : 1,
      separador_nome: separadorNome,
      recebido_por: recebidoPor,
    });
    totalParsed += 1;

    if (batch.length >= batchSize) {
      await onBatch(batch, batchAvisos, totalParsed);
      batch = [];
      batchAvisos = [];
      await sleepYield();
    }
  }

  if (!headerFound) {
    throw new Error(
      'Cabeçalho não reconhecido. Use o mesmo molde do botão "Exportar XLSX" (colunas obrigatórias: Posto de Serviço, Material e Quantidade).'
    );
  }

  if (batch.length > 0 && !options.shouldAbort?.()) {
    await onBatch(batch, batchAvisos, totalParsed);
  }

  return { totalParsed };
}
