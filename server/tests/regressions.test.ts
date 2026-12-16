import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-reg-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'reg.db');
process.env.DATA_DIR = tmpDir;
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

describe('Suíte de Regressão — Backend', () => {
  /**
   * REG-001: Logout não encerrava sessão de forma confiável em HTTPS / rede com proxy.
   * Causa raiz: res.clearCookie não repetia atributos (HttpOnly, SameSite=Lax, Secure)
   * e rotas /api/auth/* não enviavam Cache-Control: no-store.
   */
  it('REG-001: logout em HTTPS limpa cookie com atributos idênticos, desabilita cache, remove sessão do SQLite e invalida reuso do token antigo', async () => {
    const db = getDb();

    // Login via HTTPS (x-forwarded-proto: https)
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('x-forwarded-proto', 'https')
      .send({ nick: 'admin', senha: 'admin123' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['cache-control']).toContain('no-store');
    const loginCookie = String(loginRes.headers['set-cookie']?.[0] || '');
    expect(loginCookie).toContain('sce_session=');
    expect(loginCookie).toContain('HttpOnly');
    expect(loginCookie).toContain('SameSite=Lax');
    expect(loginCookie).toContain('Secure');

    const cookiePair = loginCookie.split(';')[0];

    // Token funciona antes do logout
    const meBefore = await request(app)
      .get('/api/auth/me')
      .set('x-forwarded-proto', 'https')
      .set('Cookie', cookiePair);
    expect(meBefore.status).toBe(200);
    expect(meBefore.headers['cache-control']).toContain('no-store');

    const sessionsBefore = (db.prepare('SELECT COUNT(*) as c FROM sessoes').get() as { c: number }).c;

    // Executa logout sem body
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('x-forwarded-proto', 'https')
      .set('Cookie', cookiePair);

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ ok: true });
    expect(logoutRes.headers['cache-control']).toContain('no-store');
    expect(logoutRes.headers['pragma']).toBe('no-cache');

    // Cookie de limpeza deve casar exatamente com os atributos de criação
    const clearCookie = String(logoutRes.headers['set-cookie']?.[0] || '');
    expect(clearCookie).toContain('sce_session=;');
    expect(clearCookie).toContain('Path=/');
    expect(clearCookie).toContain('HttpOnly');
    expect(clearCookie).toContain('SameSite=Lax');
    expect(clearCookie).toContain('Secure');

    // Sessão deve ser removida do banco SQLite
    const sessionsAfter = (db.prepare('SELECT COUNT(*) as c FROM sessoes').get() as { c: number }).c;
    expect(sessionsAfter).toBe(sessionsBefore - 1);

    // Mesmo que o cliente reenvie o cookie antigo, o servidor DEVE rejeitar com 401
    const meAfterReuse = await request(app)
      .get('/api/auth/me')
      .set('x-forwarded-proto', 'https')
      .set('Cookie', cookiePair);
    expect(meAfterReuse.status).toBe(401);
  });

  /**
   * REG-003 (Backend): Evita cache de index.html pelo navegador/proxy corporativo
   * garantindo que atualizações do frontend sejam carregadas imediatamente.
   */
  it('REG-003: index.html servido com Cache-Control: no-store quando client/dist existe', async () => {
    const res = await request(app).get('/');
    if (res.status === 200) {
      expect(res.headers['cache-control']).toContain('no-store');
    }
  });

  /**
   * REG-005: Requisitos de PWA instalável (manifest.webmanifest, ícones 192/512 e sw.js).
   * Causa raiz: index.html apontava para /client/public/manifest.webmanifest (que caía no
   * fallback HTML do SPA) e os ícones tinham sido colocados em dist/assets (sobrescritos no build).
   */
  it('REG-005: serve manifest.webmanifest válido (application/manifest+json), ícones PNG 192/512 e sw.js corretamente', async () => {
    const htmlRes = await request(app).get('/');
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.text).toContain('href="/manifest.webmanifest"');
    expect(htmlRes.text).not.toContain('/client/public/');

    const manRes = await request(app).get('/manifest.webmanifest');
    expect(manRes.status).toBe(200);
    expect(manRes.headers['content-type']).toContain('application/manifest+json');
    const manifest = JSON.parse(manRes.text) as {
      start_url: string;
      display: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512')).toBe(true);

    for (const icon of manifest.icons) {
      const iconRes = await request(app).get(icon.src);
      expect(iconRes.status).toBe(200);
      expect(iconRes.headers['content-type']).toContain('image/png');
    }

    const swRes = await request(app).get('/sw.js');
    expect(swRes.status).toBe(200);
    expect(swRes.headers['cache-control']).toContain('no-store');
  });
});
