import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sce-inv-'));
process.env.TEST_DB_PATH = path.join(tmpDir, 'inv.db');
process.env.DATA_DIR = tmpDir;
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.USE_HTTPS = 'false';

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

describe('Inventário Presencial em Lote & Idempotência Offline', () => {
  it('permite USUARIO lançar entrada presencial (modo SOMA) com cadastro inline, conversão e idempotência por client_uuid', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    await admin.post('/api/users').send({
      nome: 'Operador Inventário',
      tier: 'USUARIO',
      nick: 'op_inv',
      cpf: '55544433322',
      data_nascimento: '1994-08-10',
      senha: 'op123',
    });

    const op = request.agent(app);
    const loginOp = await op.post('/api/auth/login').send({ nick: 'op_inv', senha: 'op123' });
    expect(loginOp.status).toBe(200);

    const uuid1 = 'inv-uuid-soma-0001';
    const payload = {
      client_uuid: uuid1,
      modo: 'SOMA',
      titulo_lote: 'Carga Inicial Corredor A',
      observacoes: 'Bipado no celular',
      itens: [
        {
          temp_key: 'k1',
          novo_produto: {
            nome: 'Desinfetante Lavanda 5L',
            tipo_material: 'Desinfetante 5L',
            categoria: 'Limpeza Pesada',
            unidade_padrao: 'UN',
            estoque_minimo: 6,
            codigos_barras: [{ codigo: '7897777000011', descricao_embalagem: 'UN' }],
          },
          quantidade_informada: 3,
          unidade_informada: 'CX',
          fator_conversao: 12,
        },
      ],
    };

    const res1 = await op.post('/api/entradas/inventario-lote').send(payload);
    expect(res1.status).toBe(201);
    expect(res1.body.already_synced).toBe(false);
    const prodId = res1.body.product_map.k1;
    expect(prodId).toBeGreaterThan(0);

    // Saldo deve ser 3 * 12 = 36
    let prods = await op.get('/api/products');
    const created = prods.body.find((p: { id: number }) => p.id === prodId);
    expect(created.estoque_atual).toBe(36);
    expect(created.tipo_material).toBe('Desinfetante 5L');

    // Reenvio idempotente do mesmo client_uuid NÃO pode somar +36 novamente
    const resDup = await op.post('/api/entradas/inventario-lote').send(payload);
    expect(resDup.status).toBe(200);
    expect(resDup.body.already_synced).toBe(true);
    expect(resDup.body.id).toBe(res1.body.id);

    prods = await op.get('/api/products');
    expect(prods.body.find((p: { id: number }) => p.id === prodId).estoque_atual).toBe(36);

    // Revisão crítica posterior continua restrita ao ADMIN (USUARIO recebe 403)
    const revOp = await op.put(`/api/entradas/${res1.body.id}`).send({
      motivo_revisao: 'Tentativa sem permissão',
      itens: [{ produto_id: prodId, qtd_conferida_xml: 1, fator_conversao: 1 }],
    });
    expect(revOp.status).toBe(403);
  });

  it('suporta modo INVENTARIO (= saldo real), edição inline de ficha e detecta conflito de saldo snapshot', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const pRes = await admin.post('/api/products').send({
      nome: 'Álcool 70% 1L',
      unidade_padrao: 'UN',
      estoque_minimo: 4,
    });
    const prodId = pRes.body.id;

    // Define saldo inicial no servidor = 20
    await admin.post(`/api/products/${prodId}/ajuste-estoque`).send({
      novo_estoque: 20,
      motivo: 'Saldo inicial teste',
    });

    // Celular estava offline achando que saldo era 15 (snapshot=15), mas contou 12 fisicamente
    // e também editou a descrição + vinculou código de barras novo
    const invRes = await admin.post('/api/entradas/inventario-lote').send({
      client_uuid: 'inv-uuid-contagem-0002',
      modo: 'INVENTARIO',
      titulo_lote: 'Balanço Mensal',
      itens: [
        {
          temp_key: 'a1',
          produto_id: prodId,
          atualizar_produto: {
            tipo_material: 'Frasco com gatilho',
            novo_codigo_barras: '7898888111122',
          },
          quantidade_informada: 12,
          fator_conversao: 1,
          saldo_snapshot_cliente: 15,
        },
      ],
    });

    expect(invRes.status).toBe(201);
    expect(invRes.body.conflitos).toHaveLength(1);
    expect(invRes.body.conflitos[0].esperado).toBe(15);
    expect(invRes.body.conflitos[0].atual_servidor).toBe(20);

    // Saldo real agora é 12 (delta -8 no Kardex), ficha atualizada e novo código vinculado
    const byCode = await admin.get('/api/products/barcode/7898888111122');
    expect(byCode.status).toBe(200);
    expect(byCode.body.estoque_atual).toBe(12);
    expect(byCode.body.tipo_material).toBe('Frasco com gatilho');

    const entradas = await admin.get('/api/entradas');
    const row = entradas.body.find((e: { id: number }) => e.id === invRes.body.id);
    expect(row.modo_atualizacao).toBe('INVENTARIO');
  });

  it('garante idempotência por client_uuid em POST /api/entregas (não baixa estoque duas vezes)', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ nick: 'admin', senha: 'admin123' });

    const postoRes = await admin.post('/api/postos').send({ nome: 'Posto Offline Sync' });
    const prodRes = await admin.post('/api/products').send({ nome: 'Rodo 40cm', unidade_padrao: 'UN' });
    const prodId = prodRes.body.id;

    await admin.post(`/api/products/${prodId}/ajuste-estoque`).send({
      novo_estoque: 10,
      motivo: 'Carga teste entrega',
    });

    const delPayload = {
      client_uuid: 'entrega-uuid-offline-001',
      posto_id: postoRes.body.id,
      status: 'PRONTO_PARA_ENTREGA',
      itens: [{ produto_id: prodId, quantidade: 4 }],
    };

    const r1 = await admin.post('/api/entregas').send(delPayload);
    expect(r1.status).toBe(201);
    expect(r1.body.already_synced).toBe(false);

    // Reenvio duplicado retorna 200 already_synced e mantém saldo em 6 (não baixa para 2!)
    const r2 = await admin.post('/api/entregas').send(delPayload);
    expect(r2.status).toBe(200);
    expect(r2.body.already_synced).toBe(true);
    expect(r2.body.id).toBe(r1.body.id);

    const prods = await admin.get('/api/products');
    expect(prods.body.find((p: { id: number }) => p.id === prodId).estoque_atual).toBe(6);
  });
});
