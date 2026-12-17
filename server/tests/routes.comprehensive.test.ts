import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-routes-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.PDF_OUTPUT_DIR = path.join(tmpDir, 'pdfs');
process.env.USE_HTTPS = 'true';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb } = await import('../src/config/db.js');

const app = createApp();

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Validação completa de rotas e fluxo de Logout', () => {
  it('executa logout corretamente: apaga sessão do SQLite, limpa cookie com atributos idênticos (incluindo HTTPS), registra auditoria e retorna 401 no /me', async () => {
    const agent = request.agent(app);
    const db = getDb();

    // 1. Fluxo completo com cookiejar (login -> /me -> logout -> /me 401)
    const login = await agent.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });
    expect(login.status).toBe(200);
    expect(login.headers['cache-control']).toContain('no-store');
    const setLoginCookie = String(login.headers['set-cookie']?.[0] || '');
    expect(setLoginCookie).toContain('HttpOnly');
    expect(setLoginCookie).toContain('SameSite=Lax');

    const beforeCount = (db.prepare('SELECT COUNT(*) as c FROM sessoes').get() as { c: number }).c;
    expect(beforeCount).toBeGreaterThan(0);

    const me1 = await agent.get('/api/auth/me');
    expect(me1.status).toBe(200);
    expect(me1.headers['cache-control']).toContain('no-store');
    expect(me1.body.user.nick).toBe('admin');

    // Logout sem body (como o frontend faz)
    const logout = await agent.post('/api/auth/logout');
    expect(logout.status).toBe(200);
    expect(logout.body.ok).toBe(true);
    expect(logout.headers['cache-control']).toContain('no-store');

    const clearCookieHeader = String(logout.headers['set-cookie']?.[0] || '');
    expect(clearCookieHeader).toContain('sce_session=;');
    expect(clearCookieHeader).toContain('HttpOnly');
    expect(clearCookieHeader).toContain('SameSite=Lax');

    // Sessão removida do banco e auditada
    const afterCount = (db.prepare('SELECT COUNT(*) as c FROM sessoes').get() as { c: number }).c;
    expect(afterCount).toBe(beforeCount - 1);
    const auditLogout = db.prepare("SELECT acao FROM auditoria WHERE acao = 'LOGOUT'").get() as
      | { acao: string }
      | undefined;
    expect(auditLogout?.acao).toBe('LOGOUT');

    // /me após logout deve retornar 401
    const me2 = await agent.get('/api/auth/me');
    expect(me2.status).toBe(401);

    // 2. Valida atributos Secure idênticos em HTTPS (x-forwarded-proto: https)
    const httpsLogin = await request(app)
      .post('/api/auth/login')
      .set('x-forwarded-proto', 'https')
      .send({ nick: 'admin', senha: 'admin123' });
    const rawCookie = String(httpsLogin.headers['set-cookie']?.[0] || '');
    expect(rawCookie).toContain('Secure');
    expect(rawCookie).toContain('HttpOnly');
    expect(rawCookie).toContain('SameSite=Lax');

    const cookiePair = rawCookie.split(';')[0];
    const httpsLogout = await request(app)
      .post('/api/auth/logout')
      .set('x-forwarded-proto', 'https')
      .set('Cookie', cookiePair);
    expect(httpsLogout.status).toBe(200);
    const httpsClear = String(httpsLogout.headers['set-cookie']?.[0] || '');
    expect(httpsClear).toContain('sce_session=;');
    expect(httpsClear).toContain('Secure');
    expect(httpsClear).toContain('HttpOnly');
    expect(httpsClear).toContain('SameSite=Lax');
  });

  it('valida permissões USUARIO vs ADMIN, upload de foto, ajuste manual, entrada manual, saldo negativo e relatórios', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    // Cria USUARIO
    const uRes = await admin.post('/api/users').send({
      nome: 'João Operador',
      tier: 'USUARIO',
      nick: 'joao',
      cpf: '98765432100',
      data_nascimento: '1992-03-15',
      senha: 'user123',
    });
    expect(uRes.status).toBe(201);

    const op = request.agent(app);
    await op.post('/api/auth/login').send({ nick: 'joao', senha: 'user123' });

    // USUARIO não pode acessar /api/users, criar posto nem fazer ajuste manual
    expect((await op.get('/api/users')).status).toBe(403);
    expect((await op.post('/api/postos').send({ nome: 'Bloqueado' })).status).toBe(403);

    // Admin cria posto e produto
    const postoRes = await admin.post('/api/postos').send({ nome: 'Posto Alpha', codigo: 'A1' });
    const postoId = postoRes.body.id;

    const prodRes = await op.post('/api/products').send({
      nome: 'Cloro Gel 2L',
      unidade_padrao: 'UN',
      estoque_minimo: 5,
      codigos_barras: [{ codigo: '7890001112223', descricao_embalagem: 'UN' }],
    });
    expect(prodRes.status).toBe(201);
    const prodId = prodRes.body.id;

    // Busca por código de barras
    const byBc = await op.get('/api/products/barcode/7890001112223');
    expect(byBc.status).toBe(200);
    expect(byBc.body.nome).toBe('Cloro Gel 2L');
    expect((await op.get('/api/products/barcode/000000')).status).toBe(404);

    // Upload de foto real (PNG 4x4 convertido para WebP via sharp)
    const pngBuf = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 16, g: 185, b: 129 } },
    })
      .png()
      .toBuffer();
    const fotoRes = await op
      .post(`/api/products/${prodId}/foto`)
      .attach('foto', pngBuf, 'cloro.png');
    expect(fotoRes.status).toBe(200);
    expect(fotoRes.body.foto_path).toMatch(/\.webp$/);

    // Entrada manual (Admin) + ajuste manual (Admin)
    const manRes = await admin.post('/api/entradas/manual').send({
      nome_fornecedor: 'Compra Emergencial',
      itens: [{ produto_id: prodId, quantidade: 2, fator_conversao: 1 }],
    });
    expect(manRes.status).toBe(201);

    expect(
      (await op.post(`/api/products/${prodId}/ajuste-estoque`).send({ novo_estoque: 10, motivo: 'Teste' })).status
    ).toBe(403);

    const ajRes = await admin
      .post(`/api/products/${prodId}/ajuste-estoque`)
      .send({ novo_estoque: 3, motivo: 'Conferência inventário' });
    expect(ajRes.status).toBe(200);
    expect(ajRes.body.saldo_posterior).toBe(3);

    // Separação gerando saldo negativo permitido (3 - 5 = -2)
    const delRes = await op.post('/api/entregas').send({
      posto_id: postoId,
      status: 'PRONTO_PARA_ENTREGA',
      itens: [{ produto_id: prodId, quantidade: 5 }],
    });
    expect(delRes.status).toBe(201);
    const delId = delRes.body.id;

    const delFull = await op.get(`/api/entregas/${delId}`);
    expect(delFull.body.itens[0].alerta_saldo_negativo).toBe(1);

    // Confirmar entrega assinada
    const signRes = await op.post(`/api/entregas/${delId}/confirmar-entrega`).send({ recebido_por: 'Ana' });
    expect(signRes.status).toBe(200);

    // Relatórios: dashboard, entregas (todos os presets), estoque negativo, kardex e XLSX
    const dash = await op.get('/api/reports/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.saldoNegativo).toBe(1);

    for (const qs of ['preset=3m', 'preset=6m', 'preset=1y', 'preset=mes&mes=2026-12', 'inicio=2026-01-01&fim=2026-12-31']) {
      const r = await op.get(`/api/reports/entregas?${qs}`);
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body.rows)).toBe(true);
    }

    const estNeg = await op.get('/api/reports/estoque?filtro=NEGATIVO');
    expect(estNeg.body).toHaveLength(1);
    expect((await op.get('/api/reports/estoque/xlsx?filtro=ALL')).status).toBe(200);
    expect((await op.get('/api/reports/kardex/xlsx')).status).toBe(200);

    // Exclusão de posto usado apenas inativa
    const delPosto = await admin.delete(`/api/postos/${postoId}`);
    expect(delPosto.status).toBe(200);
    expect(delPosto.body.inativado).toBe(true);

    // Cancelamento de entrega já ENTREGUE exige Admin (USUARIO recebe 403) e estorna o saldo (-2 + 5 = 3)
    expect((await op.delete(`/api/entregas/${delId}`)).status).toBe(403);
    const cancelDel = await admin.delete(`/api/entregas/${delId}`);
    expect(cancelDel.status).toBe(200);
    const prodsAfter = await op.get('/api/products');
    expect(prodsAfter.body.find((x: { id: number }) => x.id === prodId).estoque_atual).toBe(3);

    // Configurações + backup manual (Admin) — API retorna apenas o nome do arquivo sem vazar caminho interno
    expect((await admin.put('/api/settings').send({ empresa_nome: 'Almoxarifado Central' })).status).toBe(200);
    const bkpRes = await admin.post('/api/settings/backup');
    expect(bkpRes.status).toBe(200);
    expect(bkpRes.body.file).toMatch(/^almoxarifado-.*\.db$/);
    expect(fs.existsSync(path.join(tmpDir, 'backups', bkpRes.body.file))).toBe(true);
  });
});
