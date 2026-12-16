import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-tipos-postos-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.USE_HTTPS = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb, getDb, initDatabase } = await import('../src/config/db.js');
const { buildPostosExcelBuffer } = await import('../src/services/postosExcelService.js');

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

describe('Tipos de Material (CRUD + Estoque Mínimo Consolidado + Migração) & Postos XLSX', () => {
  it('migra banco legado (produtos.descricao -> tipo_material + tipos_material) preservando 100% dos dados', () => {
    const legacyPath = path.join(tmpDir, 'legacy.db');
    const legacy = new DatabaseSync(legacyPath);
    legacy.exec(`
      CREATE TABLE produtos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        descricao TEXT DEFAULT '',
        categoria TEXT DEFAULT 'Geral',
        unidade_padrao TEXT NOT NULL DEFAULT 'UN',
        estoque_atual REAL NOT NULL DEFAULT 0,
        estoque_minimo REAL NOT NULL DEFAULT 0,
        foto_path TEXT DEFAULT '',
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO produtos (nome, descricao, unidade_padrao, estoque_atual) VALUES
        ('Desinfetante Marca A', 'Desinfetante 5L', 'GL', 4),
        ('Desinfetante Marca B', 'desinfetante 5l', 'GL', 6),
        ('Pano Avulso', '', 'UN', 12);
    `);
    legacy.close();

    const migrated = initDatabase(legacyPath);
    try {
      const cols = migrated.prepare('PRAGMA table_info(produtos)').all() as Array<{ name: string }>;
      expect(cols.some((c) => c.name === 'tipo_material')).toBe(true);
      expect(cols.some((c) => c.name === 'tipo_material_id')).toBe(true);
      expect(cols.some((c) => c.name === 'descricao')).toBe(false);

      const tipos = migrated.prepare('SELECT * FROM tipos_material').all() as Array<{ id: number; nome: string }>;
      expect(tipos).toHaveLength(1);
      expect(tipos[0].nome.toLowerCase()).toBe('desinfetante 5l');

      const prods = migrated.prepare('SELECT nome, tipo_material, tipo_material_id FROM produtos ORDER BY id ASC').all() as Array<{
        nome: string;
        tipo_material: string;
        tipo_material_id: number | null;
      }>;
      expect(prods).toHaveLength(3);
      expect(prods[0].tipo_material_id).toBe(tipos[0].id);
      expect(prods[1].tipo_material_id).toBe(tipos[0].id);
      expect(prods[2].tipo_material_id).toBeNull();
    } finally {
      migrated.close();
    }
  });

  it('CRUD completo de Tipos de Material + Estoque Mínimo Consolidado (10 galões no grupo elimina alerta dos demais)', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    await admin.post('/api/users').send({
      nome: 'Operador Tipos',
      tier: 'USUARIO',
      nick: 'op_tipos',
      cpf: '77788899900',
      data_nascimento: '1992-08-20',
      senha: 'user123',
    });
    const op = request.agent(app);
    await op.post('/api/auth/login').send({ nick: 'op_tipos', senha: 'user123' });

    // USUARIO pode listar, mas recebe 403 ao criar/editar/excluir tipo
    expect((await op.get('/api/tipos-material')).status).toBe(200);
    expect((await op.post('/api/tipos-material').send({ nome: 'Bloqueado' })).status).toBe(403);

    // Admin cria Tipo "Desinfetante 5L" com estoque mínimo 10 GL
    const tCreate = await admin.post('/api/tipos-material').send({
      nome: 'Desinfetante 5L',
      estoque_minimo: 10,
      unidade_padrao: 'GL',
    });
    expect(tCreate.status).toBe(201);
    const tipoId = tCreate.body.id;

    // Duplicidade normalizada bloqueada com 409
    const dupRes = await admin.post('/api/tipos-material').send({
      nome: 'desinfetante  5l',
      estoque_minimo: 5,
      unidade_padrao: 'GL',
    });
    expect(dupRes.status).toBe(409);

    // Vincula 3 produtos diferentes ao mesmo Tipo, todos com estoque 0
    const p1 = (
      await admin.post('/api/products').send({
        nome: 'Desinfetante Pinho 5L',
        tipo_material_id: tipoId,
        unidade_padrao: 'GL',
        estoque_minimo: 10,
      })
    ).body.id;
    await admin.post('/api/products').send({
      nome: 'Desinfetante Lavanda 5L',
      tipo_material_id: tipoId,
      unidade_padrao: 'GL',
      estoque_minimo: 10,
    });
    await admin.post('/api/products').send({
      nome: 'Desinfetante Eucalipto 5L',
      tipo_material_id: tipoId,
      unidade_padrao: 'GL',
      estoque_minimo: 10,
    });

    // Com 0 galões no grupo: dashboard deve gerar APENAS 1 alerta consolidado para o Tipo (e não 3)
    const dashBefore = (await admin.get('/api/reports/dashboard')).body;
    expect(dashBefore.abaixoMinimo).toBe(1);
    expect(dashBefore.alertasTipos).toHaveLength(1);
    expect(dashBefore.alertasTipos[0].nome).toBe('Desinfetante 5L');
    expect(dashBefore.alertasTipos[0].total_produtos).toBe(3);

    // Entrada de 10 galões em APENAS UM dos produtos do tipo
    await admin.post(`/api/products/${p1}/ajuste-estoque`).send({
      novo_estoque: 10,
      motivo: 'Entrada de 10 galões de uma marca',
    });

    // Agora o grupo já tem 10 galões -> dashboard não cobra estoque mínimo para nenhum dos 3 produtos!
    const dashAfter = (await admin.get('/api/reports/dashboard')).body;
    expect(dashAfter.abaixoMinimo).toBe(0);
    expect(dashAfter.alertasTipos).toHaveLength(0);

    // Todos os 3 produtos retornam tipo_abaixo_minimo = false e tipo_estoque_total = 10
    const prods = (await admin.get('/api/products')).body as Array<Record<string, unknown>>;
    const doTipo = prods.filter((p) => p.tipo_material_id === tipoId);
    expect(doTipo).toHaveLength(3);
    for (const p of doTipo) {
      expect(p.tipo_estoque_total).toBe(10);
      expect(p.tipo_abaixo_minimo).toBe(false);
    }

    // Editar nome do Tipo sincroniza produtos.tipo_material
    const updRes = await admin.put(`/api/tipos-material/${tipoId}`).send({
      nome: 'Desinfetante Galão 5L',
    });
    expect(updRes.status).toBe(200);
    const prodsAfterRename = (await admin.get('/api/products')).body as Array<Record<string, unknown>>;
    expect(prodsAfterRename.every((p) => p.tipo_material === 'Desinfetante Galão 5L')).toBe(true);

    // Excluir tipo em uso -> inativa ao invés de apagar fisicamente
    const delInUse = await admin.delete(`/api/tipos-material/${tipoId}`);
    expect(delInUse.status).toBe(200);
    expect(delInUse.body.inativado).toBe(true);

    // Excluir tipo sem produtos vinculados -> exclui fisicamente
    const tempTipoId = (await admin.post('/api/tipos-material').send({ nome: 'Tipo Temporário' })).body.id;
    const delUnused = await admin.delete(`/api/tipos-material/${tempTipoId}`);
    expect(delUnused.status).toBe(200);
    expect(delUnused.body.inativado).toBeUndefined();
  });

  it('exporta e importa Postos de Serviço em XLSX via Stream (ATUALIZAR por ID, NOVO, ERRO duplicado/ID inválido e aviso de similares)', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const posto1Id = (
      await admin.post('/api/postos').send({
        nome: 'BASE CENTRAL',
        codigo: 'BC01',
        responsavel: 'Carlos',
      })
    ).body.id;

    // Exportar XLSX
    const expRes = await admin.get('/api/postos/export/xlsx');
    expect(expRes.status).toBe(200);
    expect(expRes.headers['content-type']).toContain('spreadsheetml.sheet');

    // Monta planilha de importação com 4 casos: ATUALIZAR, NOVO (similar), ERRO (duplicado), ERRO (ID inexistente)
    const xlsxBuf = await buildPostosExcelBuffer([
      {
        id: posto1Id,
        nome: 'BASE CENTRAL ATUALIZADA',
        codigo: 'BC01-A',
        endereco_setor: 'Bloco A',
        responsavel: 'Carlos Silva',
        telefone: '11988887777',
        observacoes: 'Atualizado via stream',
        ativo: true,
      },
      {
        id: 0 as unknown as number, // vazio -> NOVO (e parecido com BASE CENTRAL)
        nome: 'BASE CENTRAL NORTE',
        codigo: 'BCN',
        endereco_setor: 'Bloco Norte',
        responsavel: 'Ana',
        telefone: '',
        observacoes: '',
        ativo: true,
      },
      {
        id: 0 as unknown as number, // duplicado da linha anterior na própria planilha -> ERRO
        nome: 'base central norte',
        codigo: 'DUP',
        endereco_setor: '',
        responsavel: '',
        telefone: '',
        observacoes: '',
        ativo: true,
      },
      {
        id: 99999, // ID inexistente -> ERRO
        nome: 'POSTO FANTASMA',
        codigo: 'PF',
        endereco_setor: '',
        responsavel: '',
        telefone: '',
        observacoes: '',
        ativo: true,
      },
    ]);

    const prevRes = await admin
      .post('/api/postos/import/preview-stream')
      .attach('arquivo', xlsxBuf, 'postos.xlsx');
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers['content-type']).toContain('application/x-ndjson');

    const events = parseNdjson(prevRes.text);
    const doneEv = events.find((e) => e.type === 'done') as {
      resumo: { total: number; atualizar: number; novos: number; similares: number; erros: number };
    };
    expect(doneEv.resumo).toEqual({ total: 4, atualizar: 1, novos: 1, similares: 1, erros: 2 });

    const allItems = events
      .filter((e) => e.type === 'batch')
      .flatMap((e) => e.itens as Array<Record<string, unknown>>);
    const validItems = allItems.filter((i) => i.acao !== 'ERRO');

    const confRes = await admin.post('/api/postos/import/confirm-stream').send({ itens: validItems });
    expect(confRes.status).toBe(200);
    const confDone = parseNdjson(confRes.text).find((e) => e.type === 'done') as {
      atualizados: number;
      criados: number;
    };
    expect(confDone.atualizados).toBe(1);
    expect(confDone.criados).toBe(1);

    const list = (await admin.get('/api/postos?ativo=all')).body as Array<Record<string, unknown>>;
    expect(list.some((p) => p.id === posto1Id && p.nome === 'BASE CENTRAL ATUALIZADA')).toBe(true);
    expect(list.some((p) => p.nome === 'BASE CENTRAL NORTE' && p.codigo === 'BCN')).toBe(true);
  });
});
