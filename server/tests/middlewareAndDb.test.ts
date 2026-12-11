import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-mw-db-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');

const { closeDb, createDatabaseBackup, getDb, logAudit, runTransaction } = await import('../src/config/db.js');
const { requireAdmin, requireAuth, SESSION_COOKIE_NAME } = await import('../src/middleware/auth.js');
const { rateLimit } = await import('../src/middleware/rateLimit.js');
const { generateSessionToken } = await import('../src/services/cryptoService.js');
const { importNfeXmlContent } = await import('../src/services/xmlWatcherService.js');

function createMockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('middleware/rateLimit — testes unitários', () => {
  it('permite até o limite e retorna 429 ao exceder, resetando após a janela', () => {
    vi.useFakeTimers();
    const mw = rateLimit(2, 1000);
    const req = { ip: '10.0.0.99', path: '/test-rl' } as Request;
    const next = vi.fn() as unknown as NextFunction;

    const r1 = createMockRes();
    mw(req, r1 as unknown as Response, next);
    const r2 = createMockRes();
    mw(req, r2 as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(2);

    const r3 = createMockRes();
    mw(req, r3 as unknown as Response, next);
    expect(r3.statusCode).toBe(429);
    expect(next).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1100);
    const r4 = createMockRes();
    mw(req, r4 as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

describe('middleware/auth — testes unitários', () => {
  it('requireAuth rejeita sem cookie, token inválido e sessão expirada; aceita sessão válida', () => {
    const db = getDb();
    const next = vi.fn() as unknown as NextFunction;

    // Sem cookie
    const res1 = createMockRes();
    requireAuth({ cookies: {} } as unknown as Request, res1 as unknown as Response, next);
    expect(res1.statusCode).toBe(401);

    // Token inexistente
    const res2 = createMockRes();
    requireAuth(
      { cookies: { [SESSION_COOKIE_NAME]: 'invalido' } } as unknown as Request,
      res2 as unknown as Response,
      next
    );
    expect(res2.statusCode).toBe(401);

    // Sessão expirada
    const expired = generateSessionToken();
    db.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, 1, ?)').run(
      expired.hash,
      new Date(Date.now() - 60_000).toISOString()
    );
    const res3 = createMockRes();
    requireAuth(
      { cookies: { [SESSION_COOKIE_NAME]: expired.raw } } as unknown as Request,
      res3 as unknown as Response,
      next
    );
    expect(res3.statusCode).toBe(401);
    const deleted = db.prepare('SELECT id FROM sessoes WHERE token_hash = ?').get(expired.hash);
    expect(deleted).toBeUndefined();

    // Sessão válida
    const valid = generateSessionToken();
    db.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, 1, ?)').run(
      valid.hash,
      new Date(Date.now() + 60_000).toISOString()
    );
    const reqValid = { cookies: { [SESSION_COOKIE_NAME]: valid.raw } } as unknown as Request;
    const res4 = createMockRes();
    requireAuth(reqValid, res4 as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(reqValid.user?.nick).toBe('admin');
  });

  it('requireAdmin bloqueia não autenticado (401), USUARIO (403) e permite ADMIN', () => {
    const next = vi.fn() as unknown as NextFunction;

    const r1 = createMockRes();
    requireAdmin({} as Request, r1 as unknown as Response, next);
    expect(r1.statusCode).toBe(401);

    const r2 = createMockRes();
    requireAdmin(
      { user: { id: 2, nome: 'Op', tier: 'USUARIO', nick: 'op', precisa_trocar_senha: 0 } } as Request,
      r2 as unknown as Response,
      next
    );
    expect(r2.statusCode).toBe(403);

    const r3 = createMockRes();
    requireAdmin(
      { user: { id: 1, nome: 'Adm', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 } } as Request,
      r3 as unknown as Response,
      next
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('config/db & xmlWatcherService — testes unitários', () => {
  it('runTransaction faz rollback em erro e commit em sucesso; backup e auditoria funcionam', () => {
    const db = getDb();
    expect(() =>
      runTransaction((tx) => {
        tx.prepare("INSERT INTO postos_servico (nome) VALUES ('Posto Rollback')").run();
        throw new Error('Falha forçada');
      })
    ).toThrow('Falha forçada');

    const rolled = db.prepare("SELECT id FROM postos_servico WHERE nome = 'Posto Rollback'").get();
    expect(rolled).toBeUndefined();

    logAudit(1, 'TESTE_UNITARIO', 'sistema', null, { ok: true });
    const aud = db.prepare("SELECT acao FROM auditoria WHERE acao = 'TESTE_UNITARIO'").get() as {
      acao: string;
    };
    expect(aud.acao).toBe('TESTE_UNITARIO');

    const bkpFile = createDatabaseBackup();
    expect(fs.existsSync(bkpFile)).toBe(true);
    expect(fs.statSync(bkpFile).size).toBeGreaterThan(0);
  });

  it('importNfeXmlContent pré-vincula por fornecedor+código, fallback por EAN e evita duplicidade', () => {
    const db = getDb();
    const p1 = Number(
      db.prepare("INSERT INTO produtos (nome, unidade_padrao) VALUES ('Sabão Líquido', 'GL')").run().lastInsertRowid
    );
    const p2 = Number(
      db.prepare("INSERT INTO produtos (nome, unidade_padrao) VALUES ('Esponja Dupla Face', 'UN')").run().lastInsertRowid
    );
    db.prepare(
      "INSERT INTO fornecedor_produto_mapa (cnpj_fornecedor, codigo_fornecedor_xml, produto_id, unidade_xml, fator_conversao_padrao) VALUES ('11111111000111', 'CX-SAB', ?, 'CX', 4)"
    ).run(p1);
    db.prepare("INSERT INTO produto_codigos_barras (produto_id, codigo) VALUES (?, '7899999999991')").run(p2);

    const xml = `<NFe><infNFe Id="NFe35261211111111000111550010000009991000009999">
      <ide><nNF>999</nNF><serie>1</serie><dhEmi>2026-12-11T08:00:00-03:00</dhEmi></ide>
      <emit><CNPJ>11111111000111</CNPJ><xNome>Fornecedor Mapeado</xNome></emit>
      <det nItem="1"><prod><cProd>CX-SAB</cProd><cEAN>SEM GTIN</cEAN><xProd>Sabao Cx4</xProd><uCom>CX</uCom><qCom>3</qCom><vUnCom>40</vUnCom></prod></det>
      <det nItem="2"><prod><cProd>ESP-1</cProd><cEAN>7899999999991</cEAN><xProd>Esponja</xProd><uCom>UN</uCom><qCom>20</qCom><vUnCom>2</vUnCom></prod></det>
    </infNFe></NFe>`;

    const first = importNfeXmlContent(xml, 'nf999.xml', 1);
    expect(first.duplicated).toBe(false);

    const itens = db
      .prepare('SELECT produto_id, fator_conversao, qtd_estoque_final FROM entrada_itens WHERE entrada_id = ? ORDER BY id ASC')
      .all(first.id) as Array<{ produto_id: number; fator_conversao: number; qtd_estoque_final: number }>;
    expect(itens[0]).toEqual({ produto_id: p1, fator_conversao: 4, qtd_estoque_final: 12 });
    expect(itens[1]).toEqual({ produto_id: p2, fator_conversao: 1, qtd_estoque_final: 20 });

    const second = importNfeXmlContent(xml, 'nf999.xml', 1);
    expect(second.duplicated).toBe(true);
    expect(second.id).toBe(first.id);
  });
});
