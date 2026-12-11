import fs from 'node:fs';
import path from 'node:path';
import PdfPrinter from 'pdfmake';
import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { getDb } from '../config/db.js';
import { env } from '../config/env.js';

const printer = new PdfPrinter({
  Helvetica: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
});

export function sanitizeWindowsName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function buildDeliveryPdfFilename(date: Date, postoNome: string, numeroImpressao: number): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const postoClean = sanitizeWindowsName(postoNome) || 'POSTO';
  const numStr = String(numeroImpressao).padStart(4, '0');
  return `${yyyy}${mm}${dd} ${postoClean} ${numStr}.pdf`;
}

export interface DeliveryPdfPayload {
  entregaId: number;
  numeroImpressao: number;
  dataHora: Date;
  posto: {
    nome: string;
    codigo: string;
    endereco_setor: string;
    responsavel: string;
  };
  separadorNome: string;
  observacoes: string;
  itens: Array<{
    produto_id: number;
    nome: string;
    unidade: string;
    quantidade: number;
  }>;
}

export async function generateAndSaveDeliveryPdf(
  payload: DeliveryPdfPayload
): Promise<{ filename: string; fullPath: string; buffer: Buffer }> {
  const db = getDb();
  const cfgRows = db.prepare('SELECT chave, valor FROM configuracoes').all() as Array<{
    chave: string;
    valor: string;
  }>;
  const cfg: Record<string, string> = {};
  for (const r of cfgRows) cfg[r.chave] = r.valor;

  const empresaNome = cfg.empresa_nome || 'Almoxarifado — Materiais de Limpeza';
  const empresaSub = cfg.empresa_subtitulo || 'Relatório de Entrega de Materiais';
  const outputDir = cfg.pasta_pdf?.trim() ? cfg.pasta_pdf.trim() : env.pdfOutputDir;
  fs.mkdirSync(outputDir, { recursive: true });

  const logoRel = cfg.logo_path || '';
  let logoAbs = '';
  if (logoRel.startsWith('/uploads/logos/')) {
    const candidate = path.join(env.logosDir, path.basename(logoRel));
    if (fs.existsSync(candidate)) logoAbs = candidate;
  }

  const dataFmt = payload.dataHora.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const tableBody: Array<Array<unknown>> = [
    [
      { text: '#', bold: true, fillColor: '#e2e8f0', alignment: 'center' },
      { text: 'CÓD.', bold: true, fillColor: '#e2e8f0', alignment: 'center' },
      { text: 'DESCRIÇÃO DO MATERIAL', bold: true, fillColor: '#e2e8f0' },
      { text: 'UN', bold: true, fillColor: '#e2e8f0', alignment: 'center' },
      { text: 'QTD.', bold: true, fillColor: '#e2e8f0', alignment: 'right' },
    ],
    ...payload.itens.map((item, idx) => [
      { text: String(idx + 1), alignment: 'center' },
      { text: String(item.produto_id).padStart(4, '0'), alignment: 'center' },
      { text: item.nome },
      { text: item.unidade, alignment: 'center' },
      { text: String(item.quantidade), alignment: 'right', bold: true },
    ]),
  ];

  const headerColumns: Array<unknown> = [];
  if (logoAbs) {
    headerColumns.push({ image: logoAbs, width: 70, margin: [0, 0, 10, 0] });
  }
  headerColumns.push({
    stack: [
      { text: empresaNome, fontSize: 14, bold: true },
      { text: empresaSub, fontSize: 9, color: '#475569' },
      { text: 'RELATÓRIO DE ENTREGA DE MATERIAIS', fontSize: 12, bold: true, margin: [0, 6, 0, 0] },
    ],
    width: '*',
  });
  headerColumns.push({
    stack: [
      { text: `Pedido #${payload.entregaId}`, bold: true, alignment: 'right', fontSize: 11 },
      {
        text: `Impressão Nº ${String(payload.numeroImpressao).padStart(4, '0')}`,
        alignment: 'right',
        fontSize: 9,
      },
      { text: dataFmt, alignment: 'right', fontSize: 9, color: '#475569' },
    ],
    width: 140,
  });

  const docDef: TDocumentDefinitions = {
    pageSize: 'A4',
    pageMargins: [32, 32, 32, 36],
    defaultStyle: { font: 'Helvetica', fontSize: 10 },
    content: [
      { columns: headerColumns as never },
      {
        canvas: [{ type: 'line', x1: 0, y1: 6, x2: 531, y2: 6, lineWidth: 1, lineColor: '#cbd5e1' }],
        margin: [0, 4, 0, 10],
      },
      {
        table: {
          widths: ['*', '*'],
          body: [
            [
              {
                text: [{ text: 'Posto de Serviço: ', bold: true }, payload.posto.nome],
                border: [true, true, true, true],
              },
              {
                text: [{ text: 'Código / Setor: ', bold: true }, payload.posto.codigo || payload.posto.endereco_setor || '-'],
                border: [true, true, true, true],
              },
            ],
            [
              {
                text: [{ text: 'Responsável no Posto: ', bold: true }, payload.posto.responsavel || '-'],
                border: [true, true, true, true],
              },
              {
                text: [{ text: 'Separado por: ', bold: true }, payload.separadorNome || '-'],
                border: [true, true, true, true],
              },
            ],
          ],
        },
        layout: {
          hLineColor: () => '#cbd5e1',
          vLineColor: () => '#cbd5e1',
          paddingTop: () => 5,
          paddingBottom: () => 5,
          paddingLeft: () => 6,
          paddingRight: () => 6,
        },
        margin: [0, 0, 0, 12],
      },
      {
        table: {
          headerRows: 1,
          widths: [24, 48, '*', 38, 55],
          body: tableBody as never,
        },
        layout: {
          hLineColor: () => '#cbd5e1',
          vLineColor: () => '#cbd5e1',
          paddingTop: () => 5,
          paddingBottom: () => 5,
          paddingLeft: () => 6,
          paddingRight: () => 6,
        },
      },
      {
        text: `Total de itens diferentes: ${payload.itens.length}   |   Soma das quantidades: ${payload.itens.reduce((a, b) => a + b.quantidade, 0)}`,
        bold: true,
        alignment: 'right',
        margin: [0, 8, 0, 10],
      },
      ...(payload.observacoes
        ? [
            {
              text: [{ text: 'Observações: ', bold: true }, payload.observacoes],
              margin: [0, 0, 0, 14] as [number, number, number, number],
            },
          ]
        : []),
      {
        text: 'DECLARO TER RECEBIDO OS MATERIAIS ACIMA DESCRITOS EM PERFEITAS CONDIÇÕES.',
        fontSize: 8.5,
        bold: true,
        alignment: 'center',
        margin: [0, 16, 0, 26],
      },
      {
        columns: [
          {
            stack: [
              { text: '________________________________________', alignment: 'center' },
              { text: 'Separado por (Almoxarifado)', alignment: 'center', fontSize: 8.5, margin: [0, 3, 0, 0] },
              { text: payload.separadorNome || '', alignment: 'center', fontSize: 8, color: '#475569' },
            ],
          },
          {
            stack: [
              { text: '________________________________________', alignment: 'center' },
              { text: 'Entregador', alignment: 'center', fontSize: 8.5, margin: [0, 3, 0, 0] },
              { text: 'Nome / Data', alignment: 'center', fontSize: 8, color: '#475569' },
            ],
          },
        ],
        margin: [0, 0, 0, 28],
      },
      {
        stack: [
          { text: '__________________________________________________________________', alignment: 'center' },
          { text: 'Recebido no Posto de Serviço (Assinatura)', alignment: 'center', fontSize: 8.5, margin: [0, 3, 0, 0] },
          {
            text: 'Nome Legível: ______________________________   CPF/Matrícula: __________________   Data: ____/____/______',
            alignment: 'center',
            fontSize: 8.5,
            margin: [0, 10, 0, 0],
          },
        ],
      },
    ],
  };

  const pdfDoc = printer.createPdfKitDocument(docDef);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    pdfDoc.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdfDoc.on('end', () => resolve());
    pdfDoc.on('error', reject);
    pdfDoc.end();
  });

  const buffer = Buffer.concat(chunks);
  const filename = buildDeliveryPdfFilename(payload.dataHora, payload.posto.nome, payload.numeroImpressao);
  const fullPath = path.join(outputDir, filename);
  fs.writeFileSync(fullPath, buffer);

  return { filename, fullPath, buffer };
}
