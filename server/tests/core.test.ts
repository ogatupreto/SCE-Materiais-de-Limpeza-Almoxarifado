import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-test-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');
const { buildDeliveryPdfFilename } = await import('../src/services/pdfDeliveryService.js');

const app = createApp();
const agent = request.agent(app);

const SAMPLE_NFE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc>
  <NFe>
    <infNFe Id="NFe35261212345678000199550010000001231000001234">
      <ide>
        <nNF>123</nNF>
        <serie>1</serie>
        <dhEmi>2026-12-10T10:00:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>12345678000199</CNPJ>
        <xNome>Distribuidora Limpeza Total Ltda</xNome>
      </emit>
      <det nItem="1">
        <prod>
          <cProd>DET-CX12</cProd>
          <cEAN>7891000000011</cEAN>
          <xProd>DETERGENTE NEUTRO 500ML CX C/ 12</xProd>
          <uCom>CX</uCom>
          <qCom>5</qCom>
          <vUnCom>24.00</vUnCom>
        </prod>
      </det>
    </infNFe>
  </NFe>
</nfeProc>`;

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('SCE Almoxarifado — Fluxos Críticos', () => {
  let prodId = 0;
  let postoId = 0;
  let entradaId = 0;
  let entregaId = 0;

  it('responde /api/health e realiza login como Admin padrão', async () => {
    const h = await request(app).get('/api/health');
    expect(h.status).toBe(200);
    expect(h.body.ok).toBe(true);

    const login = await agent.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });
    expect(login.status).toBe(200);
    expect(login.body.user.tier).toBe('ADMIN');
  });

  it('cria usuário comum e permite troca de senha validando nick + CPF + nascimento', async () => {
    const create = await agent.post('/api/users').send({
      nome: 'Operador Teste',
      tier: 'USUARIO',
      nick: 'operador1',
      cpf: '12345678901',
      data_nascimento: '1995-05-20',
      senha: 'senha123',
    });
    expect(create.status).toBe(201);

    const change = await request(app).post('/api/auth/change-password').send({
      nick: 'operador1',
      cpf: '123.456.789-01',
      data_nascimento: '1995-05-20',
      nova_senha: 'novaSenha456',
    });
    expect(change.status).toBe(200);

    const loginOp = await request(app)
      .post('/api/auth/login')
      .send({ nick: 'operador1', senha: 'novaSenha456' });
    expect(loginOp.status).toBe(200);
  });

  it('cadastra produto, posto, importa XML NF-e, confere com conversão (1 CX = 12 UN) e faz revisão crítica', async () => {
    const pRes = await agent.post('/api/products').send({
      nome: 'Detergente Neutro 500ml',
      unidade_padrao: 'UN',
      estoque_minimo: 10,
      codigos_barras: [{ codigo: '7891000000011', descricao_embalagem: 'UN' }],
    });
    expect(pRes.status).toBe(201);
    prodId = pRes.body.id;

    const postoRes = await agent.post('/api/postos').send({
      nome: 'Posto Central / Bloco A',
      codigo: 'PC-01',
    });
    expect(postoRes.status).toBe(201);
    postoId = postoRes.body.id;

    const up = await agent
      .post('/api/entradas/upload-xml')
      .attach('xmls', Buffer.from(SAMPLE_NFE_XML, 'utf8'), 'nfe123.xml');
    expect(up.status).toBe(201);
    entradaId = up.body.results[0].id;

    // Busca pela chave de 44 dígitos (simula bipagem da DANFE no celular)
    const byChave = await agent.get('/api/entradas/chave/35261212345678000199550010000001231000001234');
    expect(byChave.status).toBe(200);
    const itemXmlId = byChave.body.itens[0].id;

    // Confirma com fator de conversão 12 (5 CX * 12 = 60 UN)
    const conf = await agent.post(`/api/entradas/${entradaId}/confirmar`).send({
      observacoes: 'Conferido no celular',
      itens: [
        {
          id: itemXmlId,
          produto_id: prodId,
          fator_conversao: 12,
          qtd_conferida_xml: 5,
        },
      ],
    });
    expect(conf.status).toBe(200);

    let prods = await agent.get('/api/products');
    expect(prods.body.find((x: { id: number }) => x.id === prodId).estoque_atual).toBe(60);

    // Revisão crítica: corrige para fator 10 (5 * 10 = 50 UN -> delta -10)
    const rev = await agent.put(`/api/entradas/${entradaId}`).send({
      motivo_revisao: 'Caixa veio com 10 unidades em vez de 12',
      itens: [
        {
          produto_id: prodId,
          qtd_conferida_xml: 5,
          fator_conversao: 10,
        },
      ],
    });
    expect(rev.status).toBe(200);

    prods = await agent.get('/api/products');
    expect(prods.body.find((x: { id: number }) => x.id === prodId).estoque_atual).toBe(50);
  });

  it('separa entrega, baixa estoque, ajusta delta na edição, gera PDF no padrão e exporta XLSX', async () => {
    const createDel = await agent.post('/api/entregas').send({
      posto_id: postoId,
      status: 'PRONTO_PARA_ENTREGA',
      itens: [{ produto_id: prodId, quantidade: 15 }],
    });
    expect(createDel.status).toBe(201);
    entregaId = createDel.body.id;

    let prods = await agent.get('/api/products');
    expect(prods.body.find((x: { id: number }) => x.id === prodId).estoque_atual).toBe(35);

    // Edita pedido para 10 (estorna 5 -> saldo 40)
    const editDel = await agent.put(`/api/entregas/${entregaId}`).send({
      posto_id: postoId,
      status: 'PRONTO_PARA_ENTREGA',
      itens: [{ produto_id: prodId, quantidade: 10 }],
    });
    expect(editDel.status).toBe(200);

    prods = await agent.get('/api/products');
    expect(prods.body.find((x: { id: number }) => x.id === prodId).estoque_atual).toBe(40);

    // Valida padrão de nome de arquivo PDF
    const filename = buildDeliveryPdfFilename(new Date(2026, 11, 10), 'Posto Central / Bloco A', 7);
    expect(filename).toBe('20261210 POSTO CENTRAL BLOCO A 0007.pdf');

    // Gera PDF pelo endpoint
    const pdfRes = await agent.get(`/api/entregas/${entregaId}/pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    // Exporta relatório em XLSX
    const xlsxRes = await agent.get('/api/reports/entregas/xlsx?preset=3m');
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
  });
});
