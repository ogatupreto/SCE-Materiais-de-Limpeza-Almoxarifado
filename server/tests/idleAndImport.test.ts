import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-idle-imp-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');
const { findDuplicateOrSimilar, normalizeName } = await import('../src/services/nameSimilarity.js');
const { buildExcelBuffer } = await import('../src/services/excelReportService.js');

const app = createApp();

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Inatividade 15 min, Similaridade de Postos e Importação XLSX em Relatórios', () => {
  it('valida normalizeName e findDuplicateOrSimilar + bloqueio 409 e aviso similares em /api/postos', async () => {
    expect(normalizeName('  BÁSE   Central! ')).toBe('base central');
    const chk = findDuplicateOrSimilar('Posto Centrl', [{ id: 1, nome: 'Posto Central' }]);
    expect(chk.exactDuplicate).toBeNull();
    expect(chk.similar.map((s) => s.nome)).toEqual(['Posto Central']);

    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const c1 = await admin.post('/api/postos').send({ nome: 'BASE', codigo: 'B1' });
    expect(c1.status).toBe(201);

    // Duplicidade normalizada (acento, caixa, espaços) DEVE retornar 409
    expect((await admin.post('/api/postos').send({ nome: '  báse  ' })).status).toBe(409);

    // Nome parecido é permitido mas retorna similares[]
    const c2 = await admin.post('/api/postos').send({ nome: 'BASE NORTE', codigo: 'B2' });
    expect(c2.status).toBe(201);
    expect(c2.body.similares).toContain('BASE');
  });

  it('valida timeout de sessão de 15 minutos (sliding expiration, 401 SESSION_EXPIRED e auditoria LOGOUT_INATIVIDADE)', async () => {
    const db = getDb();
    const agent = request.agent(app);

    const login = await agent.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });
    expect(login.status).toBe(200);
    expect(login.body.session_idle_minutes).toBe(15);

    // Verifica que expira_em foi definido para ~15 minutos no futuro
    const sess = db.prepare('SELECT id, expira_em FROM sessoes ORDER BY id DESC LIMIT 1').get() as {
      id: number;
      expira_em: string;
    };
    const diffMin = (new Date(sess.expira_em).getTime() - Date.now()) / 60000;
    expect(diffMin).toBeGreaterThan(13.5);
    expect(diffMin).toBeLessThanOrEqual(15.5);

    // Simula expiração por 15 min de inatividade no banco
    db.prepare('UPDATE sessoes SET expira_em = ? WHERE id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      sess.id
    );

    const expiredMe = await agent.get('/api/auth/me');
    expect(expiredMe.status).toBe(401);
    expect(expiredMe.body.code).toBe('SESSION_EXPIRED');

    // Novo login + logout por inatividade registra LOGOUT_INATIVIDADE
    await agent.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });
    const lo = await agent.post('/api/auth/logout').send({ motivo: 'INATIVIDADE' });
    expect(lo.status).toBe(200);
    const aud = db.prepare("SELECT acao FROM auditoria WHERE acao = 'LOGOUT_INATIVIDADE'").get() as
      | { acao: string }
      | undefined;
    expect(aud?.acao).toBe('LOGOUT_INATIVIDADE');
  });

  it('importa XLSX no molde de Exportar, permite editar rascunho item a item e salvar baixa (histórico e com baixa de estoque)', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    // Cria um produto com saldo 30 para testar que baixar_estoque=false NÃO altera saldo
    const pRes = await admin.post('/api/products').send({ nome: 'Sabonete Líquido 5L', unidade_padrao: 'GL' });
    const prodId = pRes.body.id;
    await admin.post(`/api/products/${prodId}/ajuste-estoque`).send({ novo_estoque: 30, motivo: 'Inicial' });

    // Gera planilha XLSX exatamente no molde do botão Exportar XLSX (cabeçalho na linha 4)
    const xlsxBuf = await buildExcelBuffer({
      sheetName: 'Entregas',
      title: 'Relatório de Materiais Entregues',
      subtitle: 'Exportação modelo',
      columns: [
        { header: 'Pedido #', key: 'entrega_id' },
        { header: 'Data', key: 'data_entrega' },
        { header: 'Status', key: 'status' },
        { header: 'Posto de Serviço', key: 'posto_nome' },
        { header: 'Material', key: 'produto_nome' },
        { header: 'Unidade', key: 'unidade' },
        { header: 'Quantidade', key: 'quantidade' },
        { header: 'Separador', key: 'separador_nome' },
        { header: 'Recebido por', key: 'recebido_por' },
      ],
      rows: [
        {
          entrega_id: '501',
          data_entrega: '2026-11-20',
          status: 'ENTREGUE',
          posto_nome: 'Posto Novo Importado',
          produto_nome: 'Sabonete Líquido 5L',
          unidade: 'GL',
          quantidade: 4,
          separador_nome: 'Carlos',
          recebido_por: 'Maria',
        },
        {
          entrega_id: '501',
          data_entrega: '2026-11-20',
          status: 'ENTREGUE',
          posto_nome: 'Posto Novo Importado',
          produto_nome: 'Material Novo Planilha',
          unidade: 'UN',
          quantidade: 6,
          separador_nome: 'Carlos',
          recebido_por: 'Maria',
        },
      ],
    });

    // 1. Upload -> cria pendência
    const up = await admin
      .post('/api/reports/entregas/importacoes/upload')
      .attach('arquivo', xlsxBuf, 'historico-novembro.xlsx');
    expect(up.status).toBe(201);
    const impId = up.body.id;
    expect(up.body.importacao.status).toBe('PENDENTE');
    expect(up.body.importacao.itens).toHaveLength(2);
    expect(up.body.importacao.itens[0].posto_novo).toBe(true);

    // 2. Edita item a item e salva rascunho (continua PENDENTE)
    const editedItens = up.body.importacao.itens.map((it: Record<string, unknown>, i: number) =>
      i === 0 ? { ...it, quantidade: 7, recebido_por: 'Maria Editada' } : it
    );
    const saveDraft = await admin.put(`/api/reports/entregas/importacoes/${impId}`).send({
      baixar_estoque: false,
      observacoes: 'Revisado parcialmente',
      itens: editedItens,
    });
    expect(saveDraft.status).toBe(200);
    expect(saveDraft.body.importacao.status).toBe('PENDENTE');
    expect(saveDraft.body.importacao.itens[0].quantidade).toBe(7);

    // 3. Salvar Baixa (histórico apenas — baixar_estoque: false)
    const conf = await admin
      .post(`/api/reports/entregas/importacoes/${impId}/confirmar`)
      .send({ baixar_estoque: false });
    expect(conf.status).toBe(200);
    expect(conf.body.entregas_criadas).toBe(1); // agrupou as 2 linhas do pedido 501
    expect(conf.body.postos_criados).toBe(1);
    expect(conf.body.produtos_criados).toBe(1);
    expect(conf.body.baixou_estoque).toBe(false);

    // Estoque de Sabonete Líquido 5L permanece 30 (não baixou!)
    const prodsAfter = await admin.get('/api/products');
    expect(prodsAfter.body.find((p: { id: number }) => p.id === prodId).estoque_atual).toBe(30);

    // Itens aparecem no relatório de entregas de novembro
    const rep = await admin.get('/api/reports/entregas?preset=mes&mes=2026-11');
    expect(rep.status).toBe(200);
    expect(rep.body.rows).toHaveLength(2);
    expect(rep.body.rows.some((r: { quantidade: number }) => r.quantidade === 7)).toBe(true);

    // 4. Segunda importação com baixar_estoque = true desconta do estoque
    const up2 = await admin
      .post('/api/reports/entregas/importacoes/upload')
      .attach('arquivo', xlsxBuf, 'com-baixa.xlsx');
    const conf2 = await admin
      .post(`/api/reports/entregas/importacoes/${up2.body.id}/confirmar`)
      .send({ baixar_estoque: true });
    expect(conf2.status).toBe(200);
    expect(conf2.body.baixou_estoque).toBe(true);

    const prodsAfter2 = await admin.get('/api/products');
    expect(prodsAfter2.body.find((p: { id: number }) => p.id === prodId).estoque_atual).toBe(26); // 30 - 4
  });
});
