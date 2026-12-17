import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import {
  cleanupTempFiles,
  createDiskUploadArray,
  initNdjsonStream,
  MAX_IMPORT_STREAM_BYTES,
  readFileStreamUtf8,
  sleepYield,
  writeNdjsonEvent,
} from '../services/importStreamService.js';
import { importNfeXmlContent } from '../services/xmlWatcherService.js';

const router = Router();
router.use(requireAuth);

const uploadXml = createDiskUploadArray('xmls', 50, MAX_IMPORT_STREAM_BYTES, ['.xml']);

function sanitizeEntradaRow(row: Record<string, unknown>): Record<string, unknown> {
  const { xml_arquivo_path, ...rest } = row;
  return {
    ...rest,
    xml_arquivo: typeof xml_arquivo_path === 'string' && xml_arquivo_path ? path.basename(xml_arquivo_path) : '',
  };
}

const confirmItemSchema = z.object({
  id: z.number().optional(),
  produto_id: z.number().int().positive(),
  fator_conversao: z.coerce.number().positive(),
  qtd_conferida_xml: z.coerce.number().min(0),
  observacao_divergencia: z.string().optional().default(''),
  salvar_mapeamento: z.boolean().optional().default(true),
});

const confirmEntradaSchema = z.object({
  observacoes: z.string().optional().default(''),
  itens: z.array(confirmItemSchema).min(1),
});

const manualEntradaSchema = z.object({
  nome_fornecedor: z.string().trim().min(2),
  numero_nf: z.string().optional().default(''),
  data_emissao: z.string().optional(),
  observacoes: z.string().optional().default(''),
  itens: z
    .array(
      z.object({
        produto_id: z.number().int().positive(),
        quantidade: z.coerce.number().positive(),
        unidade_xml: z.string().optional().default('UN'),
        fator_conversao: z.coerce.number().positive().optional().default(1),
        valor_unitario_xml: z.coerce.number().min(0).optional().default(0),
      })
    )
    .min(1),
});

const criticalRevisionSchema = z.object({
  motivo_revisao: z.string().trim().min(5, 'Informe o motivo da revisão crítica (mín. 5 caracteres).'),
  nome_fornecedor: z.string().optional(),
  numero_nf: z.string().optional(),
  observacoes: z.string().optional(),
  itens: z
    .array(
      z.object({
        id: z.number().optional(),
        produto_id: z.number().int().positive(),
        descricao_xml: z.string().optional(),
        unidade_xml: z.string().optional().default('UN'),
        qtd_conferida_xml: z.coerce.number().min(0),
        fator_conversao: z.coerce.number().positive(),
        observacao_divergencia: z.string().optional().default(''),
      })
    )
    .min(1),
});

function getEntradaCompleta(id: number) {
  const db = getDb();
  const entrada = db
    .prepare(`
      SELECT e.*, u.nome as usuario_nome
      FROM entradas e
      LEFT JOIN usuarios u ON u.id = e.usuario_id
      WHERE e.id = ?
    `)
    .get(id) as Record<string, unknown> | undefined;

  if (!entrada) return null;

  const itens = db
    .prepare(`
      SELECT ei.*, p.nome as produto_nome, p.unidade_padrao as produto_unidade,
             p.foto_path as produto_foto, p.estoque_atual as produto_estoque
      FROM entrada_itens ei
      LEFT JOIN produtos p ON p.id = ei.produto_id
      WHERE ei.entrada_id = ?
      ORDER BY ei.id ASC
    `)
    .all(id);

  return { ...sanitizeEntradaRow(entrada), itens };
}

router.get('/', (req, res) => {
  const db = getDb();
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  let sql = `
    SELECT e.*, u.nome as usuario_nome,
           (SELECT COUNT(*) FROM entrada_itens ei WHERE ei.entrada_id = e.id) as total_itens
    FROM entradas e
    LEFT JOIN usuarios u ON u.id = e.usuario_id
    WHERE 1=1
  `;
  const params: string[] = [];

  if (status && status !== 'ALL') {
    sql += ' AND e.status = ?';
    params.push(status);
  }
  if (q) {
    sql += ' AND (e.nome_fornecedor LIKE ? OR e.numero_nf LIKE ? OR e.chave_acesso LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  sql += ' ORDER BY e.criado_em DESC LIMIT 200';

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json(rows.map(sanitizeEntradaRow));
});

router.get('/chave/:chave', (req, res) => {
  const chave = req.params.chave.replace(/\D/g, '');
  const db = getDb();
  const row = db.prepare('SELECT id FROM entradas WHERE chave_acesso = ?').get(chave) as
    | { id: number }
    | undefined;

  if (!row) {
    res.status(404).json({
      error: 'NF-e não encontrada no sistema. Importe o XML primeiro (ou salve na pasta monitorada).',
    });
    return;
  }

  res.json(getEntradaCompleta(row.id));
});

router.get('/:id', (req, res) => {
  const data = getEntradaCompleta(Number(req.params.id));
  if (!data) {
    res.status(404).json({ error: 'Entrada não encontrada.' });
    return;
  }
  res.json(data);
});

router.post('/upload-xml', uploadXml, async (req, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({ error: 'Envie ao menos um arquivo .xml de NF-e (máximo 60 MB).' });
    return;
  }

  const results: Array<{ arquivo: string; ok: boolean; id?: number; duplicated?: boolean; error?: string }> = [];

  try {
    for (const file of files) {
      try {
        const xmlText = await readFileStreamUtf8(file.path);
        const imported = importNfeXmlContent(xmlText, file.originalname, req.user!.id);
        if (!imported.duplicated) {
          logAudit(req.user!.id, 'IMPORTAR_XML_NFE', 'entradas', imported.id, {
            chave_acesso: imported.chave_acesso,
          });
        }
        results.push({ arquivo: file.originalname, ok: true, id: imported.id, duplicated: imported.duplicated });
      } catch (err) {
        results.push({
          arquivo: file.originalname,
          ok: false,
          error: err instanceof Error ? err.message : 'Erro ao ler XML.',
        });
      }
      await sleepYield();
    }

    res.status(201).json({ results });
  } finally {
    cleanupTempFiles(files.map((f) => f.path));
  }
});

// Upload gradual em Stream NDJSON (≤ 60 MB) para XMLs de NF-e
router.post('/upload-xml-stream', uploadXml, async (req, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({ error: 'Envie ao menos um arquivo .xml de NF-e (máximo 60 MB).' });
    return;
  }

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  try {
    writeNdjsonEvent(res, { type: 'start', total: files.length });

    for (let i = 0; i < files.length; i++) {
      if (aborted) break;
      const file = files[i];
      let itemResult: { arquivo: string; ok: boolean; id?: number; duplicated?: boolean; error?: string };
      try {
        const xmlText = await readFileStreamUtf8(file.path);
        const imported = importNfeXmlContent(xmlText, file.originalname, req.user!.id);
        if (!imported.duplicated) {
          logAudit(req.user!.id, 'IMPORTAR_XML_NFE', 'entradas', imported.id, {
            chave_acesso: imported.chave_acesso,
          });
        }
        itemResult = { arquivo: file.originalname, ok: true, id: imported.id, duplicated: imported.duplicated };
      } catch (err) {
        itemResult = {
          arquivo: file.originalname,
          ok: false,
          error: err instanceof Error ? err.message : 'Erro ao ler XML.',
        };
      }

      writeNdjsonEvent(res, {
        type: 'item',
        processed: i + 1,
        total: files.length,
        item: itemResult,
      });

      await sleepYield();
    }

    if (!aborted) {
      writeNdjsonEvent(res, { type: 'done', total: files.length });
    }
  } finally {
    cleanupTempFiles(files.map((f) => f.path));
    if (!res.writableEnded) res.end();
  }
});

router.post('/manual', requireAdmin, (req, res) => {
  const parsed = manualEntradaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const entradaId = runTransaction((db) => {
    const info = db
      .prepare(`
        INSERT INTO entradas (
          tipo, status, numero_nf, nome_fornecedor, data_emissao, observacoes, usuario_id, conferido_em
        ) VALUES ('MANUAL', 'CONFIRMADA', ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      `)
      .run(
        parsed.data.numero_nf,
        parsed.data.nome_fornecedor,
        parsed.data.data_emissao || new Date().toISOString().slice(0, 10),
        parsed.data.observacoes,
        req.user!.id
      );

    const id = Number(info.lastInsertRowid);

    for (const item of parsed.data.itens) {
      const prod = db.prepare('SELECT id, nome, estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as
        | { id: number; nome: string; estoque_atual: number }
        | undefined;
      if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

      const qtdFinal = Number((item.quantidade * item.fator_conversao).toFixed(4));
      db.prepare(`
        INSERT INTO entrada_itens (
          entrada_id, produto_id, descricao_xml, unidade_xml,
          qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, valor_unitario_xml
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        item.produto_id,
        prod.nome,
        item.unidade_xml,
        item.quantidade,
        item.fator_conversao,
        item.quantidade,
        qtdFinal,
        item.valor_unitario_xml
      );

      const novoSaldo = Number((prod.estoque_atual + qtdFinal).toFixed(4));
      db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
        novoSaldo,
        prod.id
      );

      db.prepare(`
        INSERT INTO movimentacoes_estoque
          (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
        VALUES (?, 'ENTRADA_MANUAL', ?, ?, ?, 'ENTRADA', ?, ?, ?)
      `).run(prod.id, qtdFinal, prod.estoque_atual, novoSaldo, id, `Entrada manual (${parsed.data.nome_fornecedor})`, req.user!.id);
    }

    return id;
  });

  logAudit(req.user!.id, 'CRIAR_ENTRADA_MANUAL', 'entradas', entradaId);
  res.status(201).json({ id: entradaId, ok: true });
});

const inventarioLoteSchema = z.object({
  client_uuid: z.string().trim().min(8).max(120),
  modo: z.enum(['SOMA', 'INVENTARIO']),
  titulo_lote: z.string().trim().optional().default(''),
  observacoes: z.string().optional().default(''),
  itens: z
    .array(
      z.object({
        temp_key: z.string().optional(),
        produto_id: z.number().int().positive().optional(),
        novo_produto: z
          .object({
            nome: z.string().trim().min(2),
            tipo_material: z.string().optional().default(''),
            tipo_material_id: z.coerce.number().int().positive().nullable().optional(),
            categoria: z.string().optional().default('Geral'),
            unidade_padrao: z.string().trim().min(1).default('UN'),
            estoque_minimo: z.coerce.number().min(0).default(0),
            codigos_barras: z
              .array(
                z.object({
                  codigo: z.string().trim().min(1),
                  descricao_embalagem: z.string().optional().default(''),
                })
              )
              .optional()
              .default([]),
          })
          .optional(),
        atualizar_produto: z
          .object({
            nome: z.string().trim().min(2).optional(),
            tipo_material: z.string().optional(),
            tipo_material_id: z.coerce.number().int().positive().nullable().optional(),
            categoria: z.string().optional(),
            unidade_padrao: z.string().trim().min(1).optional(),
            estoque_minimo: z.coerce.number().min(0).optional(),
            novo_codigo_barras: z.string().trim().optional(),
          })
          .optional(),
        quantidade_informada: z.coerce.number().min(0),
        unidade_informada: z.string().optional().default('UN'),
        fator_conversao: z.coerce.number().positive().optional().default(1),
        saldo_snapshot_cliente: z.coerce.number().optional(),
      })
    )
    .min(1, 'Adicione ao menos um item ao lote.'),
});

// Inventário / Entrada Presencial em Lote (liberado para Admin e Usuário, idempotente via client_uuid)
router.post('/inventario-lote', (req, res) => {
  const parsed = inventarioLoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos no lote.' });
    return;
  }

  try {
    const result = runTransaction((db) => {
      // Idempotência: se client_uuid já foi processado, retorna sem duplicar estoque
      const existing = db
        .prepare('SELECT id FROM entradas WHERE client_uuid = ?')
        .get(parsed.data.client_uuid) as { id: number } | undefined;

      if (existing) {
        const itemsRows = db
          .prepare('SELECT produto_id FROM entrada_itens WHERE entrada_id = ? ORDER BY id ASC')
          .all(existing.id) as Array<{ produto_id: number }>;
        const productMap: Record<string, number> = {};
        parsed.data.itens.forEach((it, idx) => {
          const key = it.temp_key || String(idx);
          if (itemsRows[idx]?.produto_id) {
            productMap[key] = itemsRows[idx].produto_id;
          }
        });
        return {
          id: existing.id,
          already_synced: true,
          product_map: productMap,
          conflitos: [] as Array<{ produto_id: number; nome: string; esperado: number; atual_servidor: number }>,
        };
      }

      const titulo =
        parsed.data.titulo_lote ||
        (parsed.data.modo === 'INVENTARIO' ? 'Inventário Presencial' : 'Entrada Presencial');

      const info = db
        .prepare(`
          INSERT INTO entradas (
            tipo, status, modo_atualizacao, client_uuid, nome_fornecedor,
            data_emissao, observacoes, usuario_id, conferido_em
          ) VALUES ('MANUAL', 'CONFIRMADA', ?, ?, ?, date('now', 'localtime'), ?, ?, datetime('now', 'localtime'))
        `)
        .run(
          parsed.data.modo,
          parsed.data.client_uuid,
          titulo,
          parsed.data.observacoes,
          req.user!.id
        );

      const entradaId = Number(info.lastInsertRowid);
      const productMap: Record<string, number> = {};
      const conflitos: Array<{ produto_id: number; nome: string; esperado: number; atual_servidor: number }> = [];

      for (let idx = 0; idx < parsed.data.itens.length; idx++) {
        const item = parsed.data.itens[idx];
        const key = item.temp_key || String(idx);
        let prodId = item.produto_id;

        if (!prodId && item.novo_produto) {
          // Evita duplicidade caso outro aparelho já tenha cadastrado o mesmo código de barras
          for (const cb of item.novo_produto.codigos_barras) {
            const foundByCode = db
              .prepare('SELECT produto_id FROM produto_codigos_barras WHERE codigo = ? LIMIT 1')
              .get(cb.codigo) as { produto_id: number } | undefined;
            if (foundByCode) {
              prodId = foundByCode.produto_id;
              break;
            }
          }

          if (!prodId) {
            let tipoId: number | null = item.novo_produto.tipo_material_id ?? null;
            let tipoNome = (item.novo_produto.tipo_material || '').trim();
            if (tipoId) {
              const tRow = db.prepare('SELECT id, nome FROM tipos_material WHERE id = ?').get(tipoId) as
                | { id: number; nome: string }
                | undefined;
              if (tRow) {
                tipoId = tRow.id;
                tipoNome = tRow.nome;
              } else {
                tipoId = null;
              }
            }
            const pInfo = db
              .prepare(`
                INSERT INTO produtos (nome, tipo_material, tipo_material_id, categoria, unidade_padrao, estoque_minimo, ativo)
                VALUES (?, ?, ?, ?, ?, ?, 1)
              `)
              .run(
                item.novo_produto.nome,
                tipoNome,
                tipoId,
                item.novo_produto.categoria,
                item.novo_produto.unidade_padrao.toUpperCase(),
                item.novo_produto.estoque_minimo
              );
            prodId = Number(pInfo.lastInsertRowid);

            const insertBc = db.prepare(
              'INSERT OR IGNORE INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
            );
            for (const cb of item.novo_produto.codigos_barras) {
              insertBc.run(prodId, cb.codigo, cb.descricao_embalagem || '');
            }
          }
        }

        if (!prodId) {
          throw new Error(`Item #${idx + 1} sem produto_id nem dados de novo_produto.`);
        }

        // Edição rápida inline de produto existente
        if (item.atualizar_produto) {
          const up = item.atualizar_produto;
          const fields: string[] = [];
          const vals: (string | number | null)[] = [];
          if (up.nome !== undefined) {
            fields.push('nome = ?');
            vals.push(up.nome);
          }
          if (up.tipo_material_id !== undefined || up.tipo_material !== undefined) {
            let tipoId: number | null = up.tipo_material_id ?? null;
            let tipoNome = (up.tipo_material || '').trim();
            if (tipoId) {
              const tRow = db.prepare('SELECT id, nome FROM tipos_material WHERE id = ?').get(tipoId) as
                | { id: number; nome: string }
                | undefined;
              if (tRow) {
                tipoId = tRow.id;
                tipoNome = tRow.nome;
              } else {
                tipoId = null;
              }
            }
            fields.push('tipo_material = ?', 'tipo_material_id = ?');
            vals.push(tipoNome, tipoId);
          }
          if (up.categoria !== undefined) {
            fields.push('categoria = ?');
            vals.push(up.categoria);
          }
          if (up.unidade_padrao !== undefined) {
            fields.push('unidade_padrao = ?');
            vals.push(up.unidade_padrao.toUpperCase());
          }
          if (up.estoque_minimo !== undefined) {
            fields.push('estoque_minimo = ?');
            vals.push(up.estoque_minimo);
          }
          if (fields.length > 0) {
            fields.push("atualizado_em = datetime('now', 'localtime')");
            vals.push(prodId);
            db.prepare(`UPDATE produtos SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
          }
          if (up.novo_codigo_barras) {
            db.prepare(
              'INSERT OR IGNORE INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
            ).run(prodId, up.novo_codigo_barras, '');
          }
        }

        const prod = db
          .prepare('SELECT id, nome, unidade_padrao, estoque_atual FROM produtos WHERE id = ?')
          .get(prodId) as { id: number; nome: string; unidade_padrao: string; estoque_atual: number } | undefined;
        if (!prod) {
          throw new Error(`Produto #${prodId} não encontrado.`);
        }

        productMap[key] = prod.id;

        const fator = item.fator_conversao || 1;
        const qtdFinal = Number((item.quantidade_informada * fator).toFixed(4));
        const saldoAnterior = prod.estoque_atual;

        let novoSaldo: number;
        let delta: number;
        let movTipo: 'ENTRADA_MANUAL' | 'AJUSTE_MANUAL';
        let motivoMov: string;
        let obsDivergencia = '';

        if (parsed.data.modo === 'INVENTARIO') {
          novoSaldo = qtdFinal;
          delta = Number((novoSaldo - saldoAnterior).toFixed(4));
          movTipo = 'AJUSTE_MANUAL';
          motivoMov = `Inventário presencial (${titulo})`;
          if (
            item.saldo_snapshot_cliente !== undefined &&
            Number(item.saldo_snapshot_cliente) !== Number(saldoAnterior)
          ) {
            conflitos.push({
              produto_id: prod.id,
              nome: prod.nome,
              esperado: item.saldo_snapshot_cliente,
              atual_servidor: saldoAnterior,
            });
            obsDivergencia = `Saldo servidor mudou de ${item.saldo_snapshot_cliente} para ${saldoAnterior} antes da sincronização`;
          }
        } else {
          delta = qtdFinal;
          novoSaldo = Number((saldoAnterior + delta).toFixed(4));
          movTipo = 'ENTRADA_MANUAL';
          motivoMov = `Entrada presencial (${titulo})`;
        }

        db.prepare(`
          INSERT INTO entrada_itens (
            entrada_id, produto_id, descricao_xml, unidade_xml,
            qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, observacao_divergencia
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          entradaId,
          prod.id,
          prod.nome,
          (item.unidade_informada || prod.unidade_padrao || 'UN').toUpperCase(),
          item.quantidade_informada,
          fator,
          item.quantidade_informada,
          qtdFinal,
          obsDivergencia
        );

        db.prepare(
          "UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
        ).run(novoSaldo, prod.id);

        db.prepare(`
          INSERT INTO movimentacoes_estoque
            (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
          VALUES (?, ?, ?, ?, ?, 'ENTRADA', ?, ?, ?)
        `).run(prod.id, movTipo, delta, saldoAnterior, novoSaldo, entradaId, motivoMov, req.user!.id);
      }

      return { id: entradaId, already_synced: false, product_map: productMap, conflitos };
    });

    if (!result.already_synced) {
      logAudit(req.user!.id, 'INVENTARIO_PRESENCIAL_LOTE', 'entradas', result.id, {
        modo: parsed.data.modo,
        client_uuid: parsed.data.client_uuid,
        total_itens: parsed.data.itens.length,
        conflitos: result.conflitos,
      });
    }

    res.status(result.already_synced ? 200 : 201).json({ ok: true, ...result });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao processar lote.' });
  }
});

// Confirmação de entrada NF-e (com conversão em tempo real)
router.post('/:id/confirmar', (req, res) => {
  const id = Number(req.params.id);
  const parsed = confirmEntradaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT * FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string; cnpj_fornecedor: string; numero_nf: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');
      if (entrada.status !== 'PENDENTE_CONFERENCIA') {
        throw new Error('ALREADY_CONFIRMED');
      }

      for (const item of parsed.data.itens) {
        const prod = db.prepare('SELECT id, estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as
          | { id: number; estoque_atual: number }
          | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

        const qtdFinal = Number((item.qtd_conferida_xml * item.fator_conversao).toFixed(4));

        if (item.id) {
          const orig = db
            .prepare('SELECT codigo_xml, unidade_xml FROM entrada_itens WHERE id = ? AND entrada_id = ?')
            .get(item.id, id) as { codigo_xml: string; unidade_xml: string } | undefined;

          db.prepare(`
            UPDATE entrada_itens
            SET produto_id = ?, fator_conversao = ?, qtd_conferida_xml = ?,
                qtd_estoque_final = ?, observacao_divergencia = ?
            WHERE id = ? AND entrada_id = ?
          `).run(
            item.produto_id,
            item.fator_conversao,
            item.qtd_conferida_xml,
            qtdFinal,
            item.observacao_divergencia,
            item.id,
            id
          );

          if (item.salvar_mapeamento && entrada.cnpj_fornecedor && orig?.codigo_xml) {
            db.prepare(`
              INSERT INTO fornecedor_produto_mapa
                (cnpj_fornecedor, codigo_fornecedor_xml, produto_id, unidade_xml, fator_conversao_padrao)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(cnpj_fornecedor, codigo_fornecedor_xml) DO UPDATE SET
                produto_id = excluded.produto_id,
                unidade_xml = excluded.unidade_xml,
                fator_conversao_padrao = excluded.fator_conversao_padrao,
                atualizado_em = datetime('now', 'localtime')
            `).run(
              entrada.cnpj_fornecedor,
              orig.codigo_xml,
              item.produto_id,
              orig.unidade_xml || 'UN',
              item.fator_conversao
            );
          }
        }

        if (qtdFinal > 0) {
          const novoSaldo = Number((prod.estoque_atual + qtdFinal).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prod.id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'ENTRADA_NFE', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            prod.id,
            qtdFinal,
            prod.estoque_atual,
            novoSaldo,
            id,
            `NF-e ${entrada.numero_nf || id} (fator ${item.fator_conversao})`,
            req.user!.id
          );
        }
      }

      db.prepare(`
        UPDATE entradas
        SET status = 'CONFIRMADA', observacoes = ?, usuario_id = ?,
            conferido_em = datetime('now', 'localtime'), atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(parsed.data.observacoes, req.user!.id, id);
    });

    logAudit(req.user!.id, 'CONFIRMAR_ENTRADA_NFE', 'entradas', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    if (msg === 'ALREADY_CONFIRMED') {
      res.status(400).json({ error: 'Esta entrada já foi confirmada ou cancelada.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro ao confirmar entrada.' });
  }
});

// Revisão Crítica de Entrada (Admin) — recalcula deltas no estoque automaticamente
router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = criticalRevisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT * FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');

      const oldItems = db
        .prepare('SELECT produto_id, qtd_estoque_final FROM entrada_itens WHERE entrada_id = ?')
        .all(id) as Array<{ produto_id: number | null; qtd_estoque_final: number }>;

      const oldTotals = new Map<number, number>();
      if (entrada.status === 'CONFIRMADA') {
        for (const oi of oldItems) {
          if (oi.produto_id) {
            oldTotals.set(oi.produto_id, (oldTotals.get(oi.produto_id) || 0) + oi.qtd_estoque_final);
          }
        }
      }

      db.prepare('DELETE FROM entrada_itens WHERE entrada_id = ?').run(id);

      const newTotals = new Map<number, number>();
      for (const item of parsed.data.itens) {
        const prod = db.prepare('SELECT id, nome FROM produtos WHERE id = ?').get(item.produto_id) as
          | { id: number; nome: string }
          | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

        const qtdFinal = Number((item.qtd_conferida_xml * item.fator_conversao).toFixed(4));
        db.prepare(`
          INSERT INTO entrada_itens (
            entrada_id, produto_id, descricao_xml, unidade_xml,
            qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, observacao_divergencia
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          item.produto_id,
          item.descricao_xml || prod.nome,
          item.unidade_xml,
          item.qtd_conferida_xml,
          item.fator_conversao,
          item.qtd_conferida_xml,
          qtdFinal,
          item.observacao_divergencia
        );

        if (entrada.status === 'CONFIRMADA') {
          newTotals.set(item.produto_id, (newTotals.get(item.produto_id) || 0) + qtdFinal);
        }
      }

      if (entrada.status === 'CONFIRMADA') {
        const allProdIds = new Set([...oldTotals.keys(), ...newTotals.keys()]);
        for (const prodId of allProdIds) {
          const delta = Number(((newTotals.get(prodId) || 0) - (oldTotals.get(prodId) || 0)).toFixed(4));
          if (delta === 0) continue;

          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(prodId) as {
            estoque_atual: number;
          };
          const novoSaldo = Number((prod.estoque_atual + delta).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prodId
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'REVISAO_ENTRADA', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            prodId,
            delta,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Revisão crítica: ${parsed.data.motivo_revisao}`,
            req.user!.id
          );
        }
      }

      db.prepare(`
        UPDATE entradas
        SET nome_fornecedor = COALESCE(?, nome_fornecedor),
            numero_nf = COALESCE(?, numero_nf),
            observacoes = COALESCE(?, observacoes),
            atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        parsed.data.nome_fornecedor ?? null,
        parsed.data.numero_nf ?? null,
        parsed.data.observacoes ?? null,
        id
      );
    });

    logAudit(req.user!.id, 'REVISAO_CRITICA_ENTRADA', 'entradas', id, {
      motivo: parsed.data.motivo_revisao,
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro na revisão da entrada.' });
  }
});

// Exclusão / Estorno Crítico de Entrada (Admin)
router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const motivo = String(req.body?.motivo_revisao || req.query.motivo || '').trim();

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT id, status FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');

      if (entrada.status === 'CONFIRMADA') {
        if (motivo.length < 5) {
          throw new Error('MOTIVO_REQUIRED');
        }

        const items = db
          .prepare('SELECT produto_id, qtd_estoque_final FROM entrada_itens WHERE entrada_id = ?')
          .all(id) as Array<{ produto_id: number | null; qtd_estoque_final: number }>;

        for (const item of items) {
          if (!item.produto_id || item.qtd_estoque_final <= 0) continue;
          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as {
            estoque_atual: number;
          };
          const delta = -item.qtd_estoque_final;
          const novoSaldo = Number((prod.estoque_atual + delta).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            item.produto_id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'REVISAO_ENTRADA', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            item.produto_id,
            delta,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Estorno/exclusão crítica de entrada: ${motivo}`,
            req.user!.id
          );
        }
      }

      db.prepare('DELETE FROM entradas WHERE id = ?').run(id);
    });

    logAudit(req.user!.id, 'EXCLUIR_ENTRADA_CRITICA', 'entradas', id, { motivo });
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    if (msg === 'MOTIVO_REQUIRED') {
      res.status(400).json({ error: 'Informe o motivo da exclusão crítica (mín. 5 caracteres).' });
      return;
    }
    throw err;
  }
});

export default router;
