import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-sec-hardening-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');

const app = createApp();

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Hardening de Segurança & Validações de Backend (Endpoints + Integridade)', () => {
  it('aplica headers HTTP de segurança, omite x-powered-by e exige login em /uploads/produtos', async () => {
    fs.mkdirSync(env.uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(env.uploadsDir, 'secret-prod.webp'), Buffer.from('fake-webp'));

    const unauth = await request(app).get('/uploads/produtos/secret-prod.webp');
    expect(unauth.status).toBe(401);
    expect(unauth.headers['x-powered-by']).toBeUndefined();
    expect(unauth.headers['x-content-type-options']).toBe('nosniff');
    expect(unauth.headers['x-frame-options']).toBe('SAMEORIGIN');

    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const authRes = await admin.get('/uploads/produtos/secret-prod.webp');
    expect(authRes.status).toBe(200);
  });

  it('restringe /api/settings, /api/settings/printers e /api/postos para USUARIO comum sem vazar caminhos internos', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    await admin.post('/api/users').send({
      nome: 'Operador Restrito',
      tier: 'USUARIO',
      nick: 'op_sec',
      cpf: '11122233344',
      data_nascimento: '1994-03-10',
      senha: 'user123',
    });

    const op = request.agent(app);
    await op.post('/api/auth/login').send({ nick: 'op_sec', senha: 'user123' });

    // Settings: USUARIO só vê chaves públicas (nunca pasta_xml, pasta_pdf, impressora_padrao)
    const opSettings = await op.get('/api/settings');
    expect(opSettings.status).toBe(200);
    expect(opSettings.body.empresa_nome).toBeDefined();
    expect(opSettings.body.pasta_xml).toBeUndefined();
    expect(opSettings.body.pasta_pdf).toBeUndefined();
    expect(opSettings.body.impressora_padrao).toBeUndefined();

    // Printers: 403 para USUARIO
    expect((await op.get('/api/settings/printers')).status).toBe(403);

    // Backup: retorna apenas basename do arquivo (sem caminho absoluto de disco)
    const backupRes = await admin.post('/api/settings/backup');
    expect(backupRes.status).toBe(200);
    expect(backupRes.body.file).not.toContain(path.sep);
    expect(backupRes.body.file).toMatch(/^almoxarifado-.*\.db$/);

    // Postos: cria ativo e inativo com telefone/observacoes
    await admin.post('/api/postos').send({
      nome: 'Posto Sec Ativo',
      codigo: 'PA1',
      telefone: '11999990000',
      observacoes: 'Nota interna confidencial',
      ativo: true,
    });
    await admin.post('/api/postos').send({
      nome: 'Posto Sec Inativo',
      codigo: 'PI1',
      ativo: false,
    });

    const opPostos = await op.get('/api/postos?ativo=all');
    expect(opPostos.status).toBe(200);
    expect(opPostos.body.some((p: { nome: string }) => p.nome === 'Posto Sec Inativo')).toBe(false);
    const ativoRow = opPostos.body.find((p: { nome: string }) => p.nome === 'Posto Sec Ativo');
    expect(ativoRow).toBeDefined();
    expect(ativoRow.telefone).toBeUndefined();
    expect(ativoRow.observacoes).toBeUndefined();
  });

  it('bloqueia acesso à API quando precisa_trocar_senha = 1 até o usuário trocar a senha', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const created = await admin.post('/api/users').send({
      nome: 'Troca Obrigatoria',
      tier: 'USUARIO',
      nick: 'troca_user',
      cpf: '55566677788',
      data_nascimento: '1991-07-15',
      senha: 'user123',
    });
    const uid = created.body.id;

    // Admin reseta exigindo troca de senha
    const resetRes = await admin.post(`/api/users/${uid}/reset-password`).send({
      nova_senha: 'temp123',
      precisa_trocar_senha: true,
    });
    expect(resetRes.status).toBe(200);

    const u = request.agent(app);
    const loginRes = await u.post('/api/auth/login').send({ nick: 'troca_user', senha: 'temp123' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.precisa_trocar_senha).toBe(1);

    // /me funciona, mas /api/products bloqueia com 403 PASSWORD_CHANGE_REQUIRED
    expect((await u.get('/api/auth/me')).status).toBe(200);
    const blocked = await u.get('/api/products');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Após trocar senha e relogar, acesso normal é liberado
    const changeRes = await u.post('/api/auth/change-password').send({
      nick: 'troca_user',
      cpf: '55566677788',
      data_nascimento: '1991-07-15',
      nova_senha: 'novaSenha99',
    });
    expect(changeRes.status).toBe(200);

    await u.post('/api/auth/login').send({ nick: 'troca_user', senha: 'novaSenha99' });
    expect((await u.get('/api/products')).status).toBe(200);
  });

  it('impede auto-bloqueio de Admin, protege último Admin ativo e revoga sessão ao inativar usuário', async () => {
    const admin = request.agent(app);
    const me = (await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' })).body.user;

    // Admin não pode desativar nem rebaixar a si mesmo
    expect((await admin.put(`/api/users/${me.id}`).send({ ativo: false })).status).toBe(400);
    expect((await admin.put(`/api/users/${me.id}`).send({ tier: 'USUARIO' })).status).toBe(400);

    // Cria usuário comum, faz login, depois Admin o inativa -> sessão revogada imediatamente
    const uRes = await admin.post('/api/users').send({
      nome: 'Sessao Revogada',
      tier: 'USUARIO',
      nick: 'rev_user',
      cpf: '99988877766',
      data_nascimento: '1990-02-02',
      senha: 'user123',
    });
    const revAgent = request.agent(app);
    await revAgent.post('/api/auth/login').send({ nick: 'rev_user', senha: 'user123' });
    expect((await revAgent.get('/api/auth/me')).status).toBe(200);

    await admin.put(`/api/users/${uRes.body.id}`).send({ ativo: false });
    expect((await revAgent.get('/api/auth/me')).status).toBe(401);
  });

  it('protege integridade de entregas (CANCELADA/ENTREGUE), proíbe USUARIO inativar produto e rejeita extensões inválidas no backend', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const op = request.agent(app);
    await op.post('/api/auth/login').send({ nick: 'op_sec', senha: 'user123' });

    const prodId = (
      await admin.post('/api/products').send({ nome: 'Alvejante Sec', unidade_padrao: 'UN', estoque_minimo: 2 })
    ).body.id;

    // USUARIO não pode inativar produto
    expect((await op.put(`/api/products/${prodId}`).send({ ativo: false })).status).toBe(403);

    // Upload com extensão inválida (.exe) é barrado no backend com 400
    const badXlsx = await admin
      .post('/api/products/import/preview-stream')
      .attach('arquivo', Buffer.from('malicious'), 'payload.exe');
    expect(badXlsx.status).toBe(400);

    const badXml = await admin
      .post('/api/entradas/upload-xml')
      .attach('xmls', Buffer.from('not-xml'), 'script.txt');
    expect(badXml.status).toBe(400);

    const postoId = (await admin.post('/api/postos').send({ nome: 'Posto Entrega Sec' })).body.id;

    // Cria entrega PRONTO_PARA_ENTREGA e gera PDF -> não deve vazar caminho_pdf
    const entId = (
      await op.post('/api/entregas').send({
        posto_id: postoId,
        status: 'PRONTO_PARA_ENTREGA',
        itens: [{ produto_id: prodId, quantidade: 2 }],
      })
    ).body.id;

    expect((await op.get(`/api/entregas/${entId}/pdf`)).status).toBe(200);
    const det = (await op.get(`/api/entregas/${entId}`)).body;
    expect(det.impressoes[0].caminho_pdf).toBeUndefined();
    expect(det.impressoes[0].nome_arquivo_pdf).toMatch(/\.pdf$/);

    // Confirmar entrega exige recebido_por >= 2 chars
    expect((await op.post(`/api/entregas/${entId}/confirmar-entrega`).send({ recebido_por: '' })).status).toBe(400);
    expect(
      (await op.post(`/api/entregas/${entId}/confirmar-entrega`).send({ recebido_por: 'Maria Silva' })).status
    ).toBe(200);

    // Após ENTREGUE, USUARIO não pode editar nem cancelar (403)
    expect(
      (
        await op.put(`/api/entregas/${entId}`).send({
          posto_id: postoId,
          status: 'PRONTO_PARA_ENTREGA',
          itens: [{ produto_id: prodId, quantidade: 1 }],
        })
      ).status
    ).toBe(403);
    expect((await op.delete(`/api/entregas/${entId}`)).status).toBe(403);

    // Admin cancela -> tentar cancelar de novo ou confirmar entrega cancelada retorna 400
    expect((await admin.delete(`/api/entregas/${entId}`)).status).toBe(200);
    expect((await admin.delete(`/api/entregas/${entId}`)).status).toBe(400);
    expect(
      (await admin.post(`/api/entregas/${entId}/confirmar-entrega`).send({ recebido_por: 'Tentativa' })).status
    ).toBe(400);
  });
});
