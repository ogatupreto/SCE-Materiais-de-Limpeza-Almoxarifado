import type ExcelJS from 'exceljs';
import {
  cellToString,
  loadFirstWorksheetFromBuffer,
  loadFirstWorksheetFromStream,
  parseExcelNumber,
} from './excelCellUtils.js';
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

function normalizeStatus(raw: string): string {
  const up = raw.trim().toUpperCase().replace(/\s+/g, '_');
  return VALID_STATUSES.has(up) ? up : 'ENTREGUE';
}

function detectEntregasHeader(row: ExcelJS.Row): Record<string, number> | null {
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
  return found.posto_nome && found.produto_nome && found.quantidade ? found : null;
}

function parseEntregaRow(
  row: ExcelJS.Row,
  rowNumber: number,
  colMap: Record<string, number>
): { item: ParsedEntregaImportItem; aviso?: string } | null {
  const postoNome = cellToString(row.getCell(colMap.posto_nome).value);
  const produtoNome = cellToString(row.getCell(colMap.produto_nome).value);
  const quantidade = parseExcelNumber(row.getCell(colMap.quantidade).value);

  if (!postoNome && !produtoNome && quantidade === 0) return null;

  const aviso =
    !postoNome || !produtoNome || quantidade <= 0
      ? `Linha ${rowNumber} incompleta (Posto="${postoNome}", Material="${produtoNome}", Qtd=${quantidade}).`
      : undefined;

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

  return {
    item: {
      linha_origem: rowNumber,
      pedido_ref: pedidoRef,
      data_entrega: dataEntrega,
      status_entrega: statusEntrega,
      posto_nome: postoNome,
      produto_nome: produtoNome,
      unidade,
      quantidade: quantidade > 0 ? quantidade : 1,
      separador_nome: separadorNome,
      recebido_por: recebidoPor,
    },
    aviso,
  };
}

async function processEntregasWorksheet(
  ws: ExcelJS.Worksheet,
  onBatch: (batch: ParsedEntregaImportItem[], avisos: string[], totalProcessed: number) => Promise<void> | void,
  options: { batchSize?: number; shouldAbort?: () => boolean } = {}
): Promise<{ totalParsed: number }> {
  const batchSize = options.batchSize || DEFAULT_STREAM_BATCH_SIZE;
  let colMap: Record<string, number> | null = null;
  let batch: ParsedEntregaImportItem[] = [];
  let batchAvisos: string[] = [];
  let totalParsed = 0;

  for (let r = 1; r <= ws.rowCount; r++) {
    if (options.shouldAbort?.()) return { totalParsed };
    const row = ws.getRow(r);

    if (!colMap) {
      colMap = detectEntregasHeader(row);
      continue;
    }

    const parsed = parseEntregaRow(row, r, colMap);
    if (!parsed) continue;
    if (parsed.aviso) batchAvisos.push(parsed.aviso);
    batch.push(parsed.item);
    totalParsed += 1;

    if (batch.length >= batchSize) {
      await onBatch(batch, batchAvisos, totalParsed);
      batch = [];
      batchAvisos = [];
      await sleepYield();
    }
  }

  if (!colMap) {
    throw new Error(
      'Cabeçalho não reconhecido. Use o mesmo molde do botão "Exportar XLSX" (colunas obrigatórias: Posto de Serviço, Material e Quantidade).'
    );
  }

  if (batch.length > 0 && !options.shouldAbort?.()) {
    await onBatch(batch, batchAvisos, totalParsed);
  }

  return { totalParsed };
}

export async function parseEntregasXlsx(buffer: Buffer): Promise<{
  itens: ParsedEntregaImportItem[];
  avisos: string[];
}> {
  const ws = await loadFirstWorksheetFromBuffer(buffer);
  const itens: ParsedEntregaImportItem[] = [];
  const avisos: string[] = [];

  await processEntregasWorksheet(
    ws,
    (batch, batchAvisos) => {
      itens.push(...batch);
      avisos.push(...batchAvisos);
    },
    { batchSize: 500 }
  );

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
  const ws = await loadFirstWorksheetFromStream(filePath);
  return processEntregasWorksheet(ws, onBatch, options);
}
