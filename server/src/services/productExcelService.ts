import {
  cellToString,
  loadFirstWorksheetFromStream,
  parseActiveFlag,
  parseExcelNumber,
  parseOptionalId,
} from './excelCellUtils.js';
import { buildExcelBuffer } from './excelReportService.js';
import { DEFAULT_STREAM_BATCH_SIZE, sleepYield } from './importStreamService.js';
import { normalizeName } from './nameSimilarity.js';

export interface ProductExportRow {
  id: number;
  nome: string;
  tipo_material?: string;
  categoria?: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  ativo: boolean;
  codigos_barras: Array<{ codigo: string }>;
}

export interface ParsedProductImportRow {
  linha_origem: number;
  id: number | null;
  nome: string;
  tipo_material: string;
  categoria: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  codigos_barras: string[];
  ativo: boolean;
}

export async function buildProductsExcelBuffer(products: ProductExportRow[]): Promise<Buffer> {
  return buildExcelBuffer({
    sheetName: 'Produtos',
    title: 'Listagem de Produtos Cadastrados',
    subtitle: `Gerado em ${new Date().toLocaleString('pt-BR')} — Mantenha a coluna ID para atualizar produtos existentes ou deixe em branco para cadastrar novos.`,
    columns: [
      { header: 'ID', key: 'id', width: 10 },
      { header: 'Nome', key: 'nome', width: 36 },
      { header: 'Tipo de Material', key: 'tipo_material', width: 30 },
      { header: 'Categoria', key: 'categoria', width: 18 },
      { header: 'Unidade', key: 'unidade_padrao', width: 12 },
      { header: 'Estoque Atual', key: 'estoque_atual', width: 16 },
      { header: 'Estoque Mínimo', key: 'estoque_minimo', width: 16 },
      { header: 'Códigos de Barras', key: 'codigos_barras', width: 32 },
      { header: 'Status', key: 'status', width: 12 },
    ],
    rows: products.map((p) => ({
      id: p.id,
      nome: p.nome,
      tipo_material: p.tipo_material || '',
      categoria: p.categoria || 'Geral',
      unidade_padrao: p.unidade_padrao,
      estoque_atual: p.estoque_atual,
      estoque_minimo: p.estoque_minimo,
      codigos_barras: p.codigos_barras.map((c) => c.codigo).join(', '),
      status: p.ativo ? 'ATIVO' : 'INATIVO',
    })),
  });
}

/**
 * Lê planilha XLSX de produtos via Stream de disco (fs.createReadStream 64KB),
 * emitindo lotes graduais com pausa cooperativa para não sobrecarregar CPU/RAM.
 */
export async function streamProductsXlsx(
  filePath: string,
  onBatch: (batch: ParsedProductImportRow[], processedRows: number) => Promise<void> | void,
  options: { batchSize?: number; shouldAbort?: () => boolean } = {}
): Promise<{ totalParsed: number }> {
  const batchSize = options.batchSize || DEFAULT_STREAM_BATCH_SIZE;
  const ws = await loadFirstWorksheetFromStream(filePath);

  let headerRowFound = false;
  const colMap: Record<string, number> = {};
  let batch: ParsedProductImportRow[] = [];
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
        if (norm === 'id' || norm === 'cod' || norm === 'codigo' || norm === 'identificador') {
          candidate.id = colNum;
        } else if (norm === 'nome' || norm === 'material' || norm === 'produto') {
          candidate.nome = colNum;
        } else if (
          norm === 'tipo de material' ||
          norm === 'tipo material' ||
          norm === 'tipo' ||
          norm === 'descricao' ||
          norm === 'detalhes'
        ) {
          candidate.tipo_material = colNum;
        } else if (norm === 'categoria') {
          candidate.categoria = colNum;
        } else if (norm === 'unidade' || norm === 'un') {
          candidate.unidade_padrao = colNum;
        } else if (norm === 'estoque atual' || norm === 'saldo' || norm === 'estoque') {
          candidate.estoque_atual = colNum;
        } else if (norm === 'estoque minimo' || norm === 'minimo') {
          candidate.estoque_minimo = colNum;
        } else if (norm === 'codigos de barras' || norm === 'codigo de barras' || norm === 'ean') {
          candidate.codigos_barras = colNum;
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

    const codigosRaw = colMap.codigos_barras ? cellToString(row.getCell(colMap.codigos_barras).value) : '';
    const codigos_barras = codigosRaw
      .split(/[\n,;]+/)
      .map((c) => c.trim())
      .filter(Boolean);

    batch.push({
      linha_origem: r,
      id,
      nome,
      tipo_material: colMap.tipo_material ? cellToString(row.getCell(colMap.tipo_material).value) : '',
      categoria: (colMap.categoria ? cellToString(row.getCell(colMap.categoria).value) : '') || 'Geral',
      unidade_padrao: (colMap.unidade_padrao ? cellToString(row.getCell(colMap.unidade_padrao).value) : 'UN').toUpperCase() || 'UN',
      estoque_atual: colMap.estoque_atual ? parseExcelNumber(row.getCell(colMap.estoque_atual).value) : 0,
      estoque_minimo: colMap.estoque_minimo ? Math.max(0, parseExcelNumber(row.getCell(colMap.estoque_minimo).value)) : 0,
      codigos_barras,
      ativo: colMap.ativo ? parseActiveFlag(row.getCell(colMap.ativo).value) : true,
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
