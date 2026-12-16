import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-prod-stream-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { MAX_IMPORT_STREAM_BYTES } = await import('../src/services/importStreamService.js');
const { buildProductsExcelBuffer } = await import('../src/services/productExcelService.js');
const { buildExcelBuffer } = await import('../src/services/excelReportService.js');

const app = createApp();

function parseNdjson(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Produtos XLSX (Export/Import Upsert por ID) & Motor de Stream ≤ 60 MB', () => {
  it('garante limite rígido de 60 MB na constante do motor de stream', () => {
    expect(MAX_IMPORT_STREAM_BYTES).toBe(60 * 1024 * 1024);
  });

  it('exporta produtos em XLSX com ID único e faz preview-stream + confirm-stream (ATUALIZAR por ID, NOVO sem ID, ERRO em ID inválido e proteção de estoque)', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    // Cria usuário comum para testar permissão (pode exportar, não pode importar)
    await admin.post('/api/users').send({
      nome: 'Comum Export',
      tier: 'USUARIO',
      nick: 'comum_exp',
      cpf: '33322211100',
      data_nascimento: '1993-04-10',
      senha: 'user123',
    });
    const op = request.agent(app);
    await op.post('/api/auth/login').send({ nick: 'comum_exp', senha: 'user123' });

    // Cria produto inicial #1 com saldo 25
    const p1 = await admin.post('/api/products').send({
      nome: 'Detergente Original',
      tipo_material: 'Detergente 500ml',
      categoria: 'Cozinha',
      unidade_padrao: 'UN',
      estoque_minimo: 5,
      codigos_barras: [{ codigo: '7891111000011', descricao_embalagem: '' }],
    });
    const prodId = p1.body.id;
    await admin.post(`/api/products/${prodId}/ajuste-estoque`).send({
      novo_estoque: 25,
      motivo: 'Saldo inicial',
    });

    // USUARIO consegue exportar XLSX
    const expOp = await op.get('/api/products/export/xlsx');
    expect(expOp.status).toBe(200);
    expect(expOp.headers['content-type']).toContain('spreadsheetml.sheet');

    // USUARIO recebe 403 ao tentar importar
    const xlsxForImport = await buildProductsExcelBuffer([
      {
        id: prodId,
        nome: 'Detergente Atualizado Via XLSX',
        tipo_material: 'Detergente Neutro',
        categoria: 'Cozinha Pro',
        unidade_padrao: 'UN',
        estoque_atual: 99,
        estoque_minimo: 10,
        ativo: true,
        codigos_barras: [{ codigo: '7891111000011' }, { codigo: '7891111000022' }],
      },
      {
        id: 0 as unknown as number, // ficará vazio na planilha -> NOVO
        nome: 'Sabão em Barra Novo',
        tipo_material: 'Sabão em Barra',
        categoria: 'Lavanderia',
        unidade_padrao: 'PCT',
        estoque_atual: 12,
        estoque_minimo: 3,
        ativo: true,
        codigos_barras: [{ codigo: '7892222000011' }],
      },
      {
        id: 99999, // ID inexistente -> ERRO
        nome: 'Produto Fantasma',
        tipo_material: '',
        categoria: 'Geral',
        unidade_padrao: 'UN',
        estoque_atual: 1,
        estoque_minimo: 0,
        ativo: true,
        codigos_barras: [],
      },
    ]);

    expect(
      (await op.post('/api/products/import/preview-stream').attach('arquivo', xlsxForImport, 'prods.xlsx')).status
    ).toBe(403);

    // Admin faz preview em stream NDJSON
    const prevRes = await admin
      .post('/api/products/import/preview-stream')
      .attach('arquivo', xlsxForImport, 'prods.xlsx');
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers['content-type']).toContain('application/x-ndjson');

    const events = parseNdjson(prevRes.text);
    const doneEv = events.find((e) => e.type === 'done') as {
      resumo: { total: number; atualizar: number; novos: number; erros: number; novos_tipos: number };
    };
    expect(doneEv.resumo).toEqual({ total: 3, atualizar: 1, novos: 1, erros: 1, novos_tipos: 2 });

    const allPreviewItems = events
      .filter((e) => e.type === 'batch')
      .flatMap((e) => e.itens as Array<Record<string, unknown>>);

    const validItems = allPreviewItems.filter((i) => i.acao !== 'ERRO');

    // 1) Confirmar SEM atualizar estoque (padrão)
    const conf1 = await admin.post('/api/products/import/confirm-stream').send({
      atualizar_estoque: false,
      itens: validItems,
    });
    expect(conf1.status).toBe(200);
    const conf1Done = parseNdjson(conf1.text).find((e) => e.type === 'done') as {
      atualizados: number;
      criados: number;
      ajustes_estoque: number;
    };
    expect(conf1Done.atualizados).toBe(1);
    expect(conf1Done.criados).toBe(1);
    expect(conf1Done.ajustes_estoque).toBe(0);

    // Verifica que nome/descrição/mínimo atualizaram, mas estoque_atual continuou 25!
    let list = (await admin.get('/api/products?ativo=all')).body as Array<Record<string, unknown>>;
    const updated = list.find((p) => p.id === prodId)!;
    expect(updated.nome).toBe('Detergente Atualizado Via XLSX');
    expect(updated.estoque_atual).toBe(25);
    expect(list.some((p) => p.nome === 'Sabão em Barra Novo' && p.estoque_atual === 0)).toBe(true);

    // 2) Confirmar COM atualizar_estoque = true (atualiza estoque para 99 e grava Kardex)
    const conf2 = await admin.post('/api/products/import/confirm-stream').send({
      atualizar_estoque: true,
      itens: [validItems.find((i) => i.acao === 'ATUALIZAR')],
    });
    expect(conf2.status).toBe(200);
    const conf2Done = parseNdjson(conf2.text).find((e) => e.type === 'done') as { ajustes_estoque: number };
    expect(conf2Done.ajustes_estoque).toBe(1);

    list = (await admin.get('/api/products?ativo=all')).body as Array<Record<string, unknown>>;
    expect(list.find((p) => p.id === prodId)!.estoque_atual).toBe(99);

    // Verifica limpeza dos arquivos temporários em tmp-imports
    expect(fs.readdirSync(env.tmpImportsDir)).toHaveLength(0);
  });

  it('suporta upload-stream NDJSON em Relatórios XLSX e XMLs NF-e limpando arquivos temporários', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const repBuf = await buildExcelBuffer({
      sheetName: 'Entregas',
      title: 'Relatório',
      columns: [
        { header: 'Data', key: 'data' },
        { header: 'Posto de Serviço', key: 'posto' },
        { header: 'Material', key: 'mat' },
        { header: 'Quantidade', key: 'qtd' },
      ],
      rows: [{ data: '2026-12-01', posto: 'BASE STREAM', mat: 'Pano Microfibra', qtd: 8 }],
    });

    const repStream = await admin
      .post('/api/reports/entregas/importacoes/upload-stream')
      .attach('arquivo', repBuf, 'entregas-stream.xlsx');
    expect(repStream.status).toBe(200);
    const repEvs = parseNdjson(repStream.text);
    expect(repEvs.some((e) => e.type === 'batch')).toBe(true);
    expect(repEvs.some((e) => e.type === 'done' && e.total_itens === 1)).toBe(true);

    const sampleXml = `<NFe><infNFe Id="NFe35261200000000000199550010000007771000007777">
      <ide><nNF>777</nNF><serie>1</serie><dhEmi>2026-12-15T10:00:00-03:00</dhEmi></ide>
      <emit><CNPJ>00000000000199</CNPJ><xNome>Fornecedor Stream</xNome></emit>
      <det nItem="1"><prod><cProd>1</cProd><xProd>Luva Látex</xProd><uCom>UN</uCom><qCom>10</qCom><vUnCom>5</vUnCom></prod></det>
    </infNFe></NFe>`;

    const xmlStream = await admin
      .post('/api/entradas/upload-xml-stream')
      .attach('xmls', Buffer.from(sampleXml, 'utf8'), 'nfe-stream.xml');
    expect(xmlStream.status).toBe(200);
    const xmlEvs = parseNdjson(xmlStream.text);
    expect(xmlEvs.some((e) => e.type === 'item')).toBe(true);
    expect(xmlEvs.some((e) => e.type === 'done' && e.total === 1)).toBe(true);

    expect(fs.readdirSync(env.tmpImportsDir)).toHaveLength(0);
  });
});
