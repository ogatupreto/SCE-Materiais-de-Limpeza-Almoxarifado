import { Router } from 'express';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import {
  cleanupTempFiles,
  createDiskUploadSingle,
  initNdjsonStream,
  MAX_IMPORT_STREAM_BYTES,
  sleepYield,
  writeNdjsonEvent,
} from '../services/importStreamService.js';
import {
  buildProductsExcelBuffer,
  streamProductsXlsx,
  type ProductExportRow,
} from '../services/productExcelService.js';
import { normalizeName } from '../services/nameSimilarity.js';

const router = Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!/^image\/(png|jpeg|jpg|webp|gif|bmp|avif|heic|heif)$/i.test(file.mimetype || '')) {
      cb(new Error('Envie apenas arquivos de imagem válidos (PNG, JPG, WebP ou GIF).'));
      return;
    }
    cb(null, true);
  },
});
const uploadProductsXlsx = createDiskUploadSingle('arquivo', MAX_IMPORT_STREAM_BYTES, ['.xlsx']);

const productSchema = z.object({
  nome: z.string().trim().min(2),
  tipo_material: z.string().optional().default(''),
  tipo_material_id: z.coerce.number().int().positive().nullable().optional(),
  categoria: z.string().optional().default('Geral'),
  unidade_padrao: z.string().trim().min(1).default('UN'),
  estoque_minimo: z.coerce.number().min(0).default(0),
  ativo: z.boolean().optional().default(true),
  codigos_barras: z
    .array(
      z.object({
        codigo: z.string().trim().min(1),
        descricao_embalagem: z.string().optional().default(''),
      })
    )
    .optional(),
});

const ajusteSchema = z.object({
  novo_estoque: z.coerce.number(),
  motivo: z.string().trim().min(3, 'Informe o motivo do ajuste.'),
});

function resolveTipoMaterial(
  db: ReturnType<typeof getDb>,
  tipoMaterialId: number | null | undefined,
  tipoMaterialNome: string | undefined,
  unidadePadrao = 'UN',
  autoCreate = false
): { id: number | null; nome: string } {
  if (tipoMaterialId) {
    const row = db
      .prepare('SELECT id, nome FROM tipos_material WHERE id = ?')
      .get(tipoMaterialId) as { id: number; nome: string } | undefined;
    if (row) return { id: row.id, nome: row.nome };
  }

  const trimmed = (tipoMaterialNome || '').trim();
  if (!trimmed) {
    return { id: null, nome: '' };
  }

  const allTipos = db.prepare('SELECT id, nome FROM tipos_material').all() as Array<{ id: number; nome: string }>;
  const targetNorm = normalizeName(trimmed);
  const found = allTipos.find((t) => normalizeName(t.nome) === targetNorm);
  if (found) {
    return { id: found.id, nome: found.nome };
  }

  if (autoCreate) {
    const info = db
      .prepare('INSERT INTO tipos_material (nome, estoque_minimo, unidade_padrao, ativo) VALUES (?, 0, ?, 1)')
      .run(trimmed, (unidadePadrao || 'UN').toUpperCase());
    return { id: Number(info.lastInsertRowid), nome: trimmed };
  }

  return { id: null, nome: trimmed };
}

function attachBarcodes(products: Array<Record<string, unknown>>) {
  const db = getDb();
  const codes = db
    .prepare('SELECT id, produto_id, codigo, descricao_embalagem FROM produto_codigos_barras')
    .all() as Array<{ id: number; produto_id: number; codigo: string; descricao_embalagem: string }>;

  const byProd = new Map<number, typeof codes>();
  for (const c of codes) {
    const list = byProd.get(c.produto_id) || [];
    list.push(c);
    byProd.set(c.produto_id, list);
  }

  const tipos = db
    .prepare(`
      SELECT
        t.id,
        t.nome,
        t.estoque_minimo,
        t.unidade_padrao,
        t.ativo,
        COALESCE(SUM(CASE WHEN p.ativo = 1 THEN p.estoque_atual ELSE 0 END), 0) AS estoque_total
      FROM tipos_material t
      LEFT JOIN produtos p ON p.tipo_material_id = t.id
      GROUP BY t.id
    `)
    .all() as Array<{
      id: number;
      nome: string;
      estoque_minimo: number;
      unidade_padrao: string;
      ativo: number;
      estoque_total: number;
    }>;

  const tipoMap = new Map(tipos.map((t) => [t.id, t]));

  return products.map((p) => {
    const tipoId = p.tipo_material_id ? Number(p.tipo_material_id) : null;
    const tipo = tipoId ? tipoMap.get(tipoId) : undefined;
    const tipoAtivo = Boolean(tipo?.ativo);
    const tipoMinimo = tipoAtivo ? Number(tipo?.estoque_minimo || 0) : 0;
    const tipoTotal = tipo ? Number(tipo.estoque_total || 0) : 0;
    const tipoAbaixoMinimo = tipoAtivo && tipoMinimo > 0 && tipoTotal < tipoMinimo;

    return {
      ...p,
      tipo_material_id: tipoId,
      tipo_material: tipo ? tipo.nome : String(p.tipo_material || ''),
      tipo_estoque_minimo: tipoMinimo,
      tipo_unidade_padrao: tipo ? tipo.unidade_padrao : '',
      tipo_estoque_total: tipoTotal,
      tipo_abaixo_minimo: tipoAbaixoMinimo,
      ativo: Boolean(p.ativo),
      codigos_barras: byProd.get(Number(p.id)) || [],
    };
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const onlyActive = req.query.ativo !== 'all';

  let sql = 'SELECT * FROM produtos WHERE 1=1';
  const params: (string | number)[] = [];

  if (onlyActive) {
    sql += ' AND ativo = 1';
  }
  if (q) {
    sql += ` AND (nome LIKE ? OR tipo_material LIKE ? OR categoria LIKE ? OR id IN (SELECT produto_id FROM produto_codigos_barras WHERE codigo LIKE ?))`;
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ' ORDER BY nome ASC';

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json(attachBarcodes(rows));
});

// Exportar listagem de produtos em XLSX com ID único (Admin e Usuário)
router.get('/export/xlsx', async (req, res) => {
  const db = getDb();
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const onlyActive = req.query.ativo === '1' || req.query.ativo === 'true';

  let sql = 'SELECT * FROM produtos WHERE 1=1';
  const params: (string | number)[] = [];
  if (onlyActive) {
    sql += ' AND ativo = 1';
  }
  if (q) {
    sql += ` AND (nome LIKE ? OR tipo_material LIKE ? OR categoria LIKE ? OR id IN (SELECT produto_id FROM produto_codigos_barras WHERE codigo LIKE ?))`;
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ' ORDER BY id ASC';

  const rows = attachBarcodes(db.prepare(sql).all(...params) as Array<Record<string, unknown>>) as unknown as ProductExportRow[];
  const buf = await buildProductsExcelBuffer(rows);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="produtos-almoxarifado.xlsx"');
  res.send(buf);
});

// Prévia em Stream (≤ 60 MB, NDJSON gradual) da importação de produtos com detecção de atualização por ID
router.post('/import/preview-stream', requireAdmin, uploadProductsXlsx, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Envie uma planilha .xlsx de produtos (máximo 60 MB).' });
    return;
  }

  const filePath = req.file.path;
  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  try {
    const db = getDb();
    const existingProducts = new Map<number, { id: number; nome: string; estoque_atual: number }>();
    for (const p of db.prepare('SELECT id, nome, estoque_atual FROM produtos').all() as Array<{
      id: number;
      nome: string;
      estoque_atual: number;
    }>) {
      existingProducts.set(p.id, p);
    }

    const existingBarcodes = new Map<string, number>();
    for (const bc of db.prepare('SELECT codigo, produto_id FROM produto_codigos_barras').all() as Array<{
      codigo: string;
      produto_id: number;
    }>) {
      existingBarcodes.set(bc.codigo, bc.produto_id);
    }

    const existingTipos = new Map<string, { id: number; nome: string }>();
    for (const t of db.prepare('SELECT id, nome FROM tipos_material').all() as Array<{ id: number; nome: string }>) {
      existingTipos.set(normalizeName(t.nome), t);
    }

    const seenBarcodesInFile = new Set<string>();
    const seenNewTipos = new Set<string>();
    const resumo = { total: 0, atualizar: 0, novos: 0, erros: 0, novos_tipos: 0 };

    writeNdjsonEvent(res, {
      type: 'start',
      arquivo: req.file.originalname,
      tamanho_bytes: req.file.size,
    });

    await streamProductsXlsx(
      filePath,
      async (batch, processedRows) => {
        const classified = batch.map((row) => {
          let acao: 'ATUALIZAR' | 'NOVO' | 'ERRO' = row.id !== null ? 'ATUALIZAR' : 'NOVO';
          let erro = '';
          let nome_atual = '';
          let estoque_atual_servidor: number | null = null;
          let novo_tipo = false;

          if (!row.nome.trim() || row.nome.trim().length < 2) {
            acao = 'ERRO';
            erro = 'Nome do produto inválido ou vazio.';
          } else if (row.id !== null) {
            const found = existingProducts.get(row.id);
            if (!found) {
              acao = 'ERRO';
              erro = `ID #${row.id} não encontrado no cadastro.`;
            } else {
              nome_atual = found.nome;
              estoque_atual_servidor = found.estoque_atual;
            }
          }

          if (acao !== 'ERRO') {
            for (const code of row.codigos_barras) {
              if (seenBarcodesInFile.has(code)) {
                acao = 'ERRO';
                erro = `Código de barras "${code}" repetido na própria planilha.`;
                break;
              }
              const ownerId = existingBarcodes.get(code);
              if (ownerId !== undefined && ownerId !== row.id) {
                acao = 'ERRO';
                erro = `Código de barras "${code}" já pertence ao produto #${ownerId}.`;
                break;
              }
              seenBarcodesInFile.add(code);
            }
          }

          if (acao !== 'ERRO' && row.tipo_material.trim()) {
            const normTipo = normalizeName(row.tipo_material);
            if (!existingTipos.has(normTipo)) {
              novo_tipo = true;
              if (!seenNewTipos.has(normTipo)) {
                seenNewTipos.add(normTipo);
                resumo.novos_tipos += 1;
              }
            }
          }

          resumo.total += 1;
          if (acao === 'ATUALIZAR') resumo.atualizar += 1;
          else if (acao === 'NOVO') resumo.novos += 1;
          else resumo.erros += 1;

          return {
            ...row,
            acao,
            erro,
            nome_atual,
            estoque_atual_servidor,
            novo_tipo,
          };
        });

        writeNdjsonEvent(res, {
          type: 'batch',
          processed: processedRows,
          resumo: { ...resumo },
          itens: classified,
        });
      },
      { shouldAbort: () => aborted }
    );

    if (!aborted) {
      writeNdjsonEvent(res, { type: 'done', resumo });
    }
  } catch (err: unknown) {
    writeNdjsonEvent(res, {
      type: 'error',
      error: err instanceof Error ? err.message : 'Erro ao ler planilha XLSX em stream.',
    });
  } finally {
    cleanupTempFiles([filePath]);
    if (!res.writableEnded) res.end();
  }
});

const confirmImportSchema = z.object({
  atualizar_estoque: z.boolean().optional().default(false),
  itens: z
    .array(
      z.object({
        id: z.number().int().positive().nullable().optional(),
        acao: z.enum(['ATUALIZAR', 'NOVO']),
        nome: z.string().trim().min(2),
        tipo_material: z.string().optional().default(''),
        categoria: z.string().optional().default('Geral'),
        unidade_padrao: z.string().trim().min(1).default('UN'),
        estoque_atual: z.coerce.number().optional().default(0),
        estoque_minimo: z.coerce.number().min(0).optional().default(0),
        codigos_barras: z.array(z.string().trim().min(1)).optional().default([]),
        ativo: z.boolean().optional().default(true),
      })
    )
    .min(1, 'Nenhum item válido para importar.'),
});

// Confirmação em lotes graduais (NDJSON) para evitar picos de CPU/lock no SQLite
router.post('/import/confirm-stream', requireAdmin, async (req, res) => {
  const parsed = confirmImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos na confirmação.' });
    return;
  }

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  const CHUNK_SIZE = 25;
  const allItems = parsed.data.itens;
  const atualizarEstoque = parsed.data.atualizar_estoque;
  let atualizados = 0;
  let criados = 0;
  let ajustesEstoque = 0;

  try {
    writeNdjsonEvent(res, { type: 'start', total: allItems.length });

    for (let offset = 0; offset < allItems.length; offset += CHUNK_SIZE) {
      if (aborted) break;
      const slice = allItems.slice(offset, offset + CHUNK_SIZE);

      runTransaction((db) => {
        for (const item of slice) {
          const resolvedTipo = resolveTipoMaterial(db, null, item.tipo_material, item.unidade_padrao, true);

          if (item.acao === 'ATUALIZAR' && item.id) {
            const curr = db
              .prepare('SELECT id, estoque_atual FROM produtos WHERE id = ?')
              .get(item.id) as { id: number; estoque_atual: number } | undefined;
            if (!curr) continue;

            db.prepare(`
              UPDATE produtos
              SET nome = ?, tipo_material = ?, tipo_material_id = ?, categoria = ?, unidade_padrao = ?,
                  estoque_minimo = ?, ativo = ?, atualizado_em = datetime('now', 'localtime')
              WHERE id = ?
            `).run(
              item.nome,
              resolvedTipo.nome,
              resolvedTipo.id,
              item.categoria,
              item.unidade_padrao.toUpperCase(),
              item.estoque_minimo,
              item.ativo ? 1 : 0,
              item.id
            );

            db.prepare('DELETE FROM produto_codigos_barras WHERE produto_id = ?').run(item.id);
            const insBc = db.prepare(
              'INSERT OR IGNORE INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
            );
            for (const code of item.codigos_barras) {
              insBc.run(item.id, code, '');
            }

            if (atualizarEstoque && Number(item.estoque_atual) !== Number(curr.estoque_atual)) {
              const delta = Number((item.estoque_atual - curr.estoque_atual).toFixed(4));
              db.prepare(
                "UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
              ).run(item.estoque_atual, item.id);
              db.prepare(`
                INSERT INTO movimentacoes_estoque
                  (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
                VALUES (?, 'AJUSTE_MANUAL', ?, ?, ?, 'AJUSTE', ?, 'Importação XLSX de Produtos', ?)
              `).run(item.id, delta, curr.estoque_atual, item.estoque_atual, item.id, req.user!.id);
              ajustesEstoque += 1;
            }

            atualizados += 1;
          } else if (item.acao === 'NOVO') {
            const initialStock = atualizarEstoque ? item.estoque_atual : 0;
            const info = db
              .prepare(`
                INSERT INTO produtos (nome, tipo_material, tipo_material_id, categoria, unidade_padrao, estoque_atual, estoque_minimo, ativo)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              `)
              .run(
                item.nome,
                resolvedTipo.nome,
                resolvedTipo.id,
                item.categoria,
                item.unidade_padrao.toUpperCase(),
                initialStock,
                item.estoque_minimo,
                item.ativo ? 1 : 0
              );
            const newId = Number(info.lastInsertRowid);

            const insBc = db.prepare(
              'INSERT OR IGNORE INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
            );
            for (const code of item.codigos_barras) {
              insBc.run(newId, code, '');
            }

            if (atualizarEstoque && initialStock !== 0) {
              db.prepare(`
                INSERT INTO movimentacoes_estoque
                  (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
                VALUES (?, 'ENTRADA_MANUAL', ?, 0, ?, 'AJUSTE', ?, 'Importação XLSX de Produtos (Novo)', ?)
              `).run(newId, initialStock, initialStock, newId, req.user!.id);
              ajustesEstoque += 1;
            }

            criados += 1;
          }
        }
      });

      writeNdjsonEvent(res, {
        type: 'progress',
        processed: Math.min(offset + CHUNK_SIZE, allItems.length),
        total: allItems.length,
        atualizados,
        criados,
        ajustes_estoque: ajustesEstoque,
      });

      await sleepYield();
    }

    logAudit(req.user!.id, 'IMPORTAR_PRODUTOS_XLSX', 'produtos', null, {
      atualizados,
      criados,
      ajustes_estoque: ajustesEstoque,
      atualizar_estoque: atualizarEstoque,
    });

    if (!aborted) {
      writeNdjsonEvent(res, {
        type: 'done',
        ok: true,
        atualizados,
        criados,
        ajustes_estoque: ajustesEstoque,
      });
    }
  } catch (err: unknown) {
    writeNdjsonEvent(res, {
      type: 'error',
      error: err instanceof Error ? err.message : 'Erro ao gravar produtos importados.',
    });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

router.get('/barcode/:code', (req, res) => {
  const code = req.params.code.trim();
  const db = getDb();
  const row = db
    .prepare(`
      SELECT p.*
      FROM produtos p
      JOIN produto_codigos_barras cb ON cb.produto_id = p.id
      WHERE cb.codigo = ? AND p.ativo = 1
      LIMIT 1
    `)
    .get(code) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Nenhum produto encontrado para este código de barras.' });
    return;
  }

  res.json(attachBarcodes([row])[0]);
});

router.post('/', (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }
  if (req.user!.tier !== 'ADMIN' && parsed.data.ativo === false) {
    res.status(403).json({ error: 'Apenas administradores podem inativar produtos.' });
    return;
  }

  try {
    const id = runTransaction((db) => {
      const resolvedTipo = resolveTipoMaterial(
        db,
        parsed.data.tipo_material_id,
        parsed.data.tipo_material,
        parsed.data.unidade_padrao,
        false
      );
      const info = db
        .prepare(`
          INSERT INTO produtos (nome, tipo_material, tipo_material_id, categoria, unidade_padrao, estoque_minimo, ativo)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          parsed.data.nome,
          resolvedTipo.nome,
          resolvedTipo.id,
          parsed.data.categoria,
          parsed.data.unidade_padrao.toUpperCase(),
          parsed.data.estoque_minimo,
          parsed.data.ativo ? 1 : 0
        );

      const prodId = Number(info.lastInsertRowid);
      if (parsed.data.codigos_barras?.length) {
        const stmt = db.prepare(
          'INSERT INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
        );
        for (const cb of parsed.data.codigos_barras) {
          stmt.run(prodId, cb.codigo, cb.descricao_embalagem || '');
        }
      }
      return prodId;
    });

    logAudit(req.user!.id, 'CRIAR_PRODUTO', 'produtos', id, { nome: parsed.data.nome });
    res.status(201).json({ id, ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Um dos códigos de barras informados já pertence a outro produto.' });
      return;
    }
    throw err;
  }
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de produto inválido.' });
    return;
  }
  const parsed = productSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }
  if (req.user!.tier !== 'ADMIN' && parsed.data.ativo === false) {
    res.status(403).json({ error: 'Apenas administradores podem inativar produtos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const exists = db.prepare('SELECT id FROM produtos WHERE id = ?').get(id);
      if (!exists) throw new Error('NOT_FOUND');

      const fields: string[] = [];
      const values: (string | number | null)[] = [];

      if (parsed.data.nome !== undefined) {
        fields.push('nome = ?');
        values.push(parsed.data.nome);
      }
      if (parsed.data.tipo_material_id !== undefined || parsed.data.tipo_material !== undefined) {
        const resolvedTipo = resolveTipoMaterial(
          db,
          parsed.data.tipo_material_id,
          parsed.data.tipo_material,
          parsed.data.unidade_padrao || 'UN',
          false
        );
        fields.push('tipo_material = ?', 'tipo_material_id = ?');
        values.push(resolvedTipo.nome, resolvedTipo.id);
      }
      if (parsed.data.categoria !== undefined) {
        fields.push('categoria = ?');
        values.push(parsed.data.categoria);
      }
      if (parsed.data.unidade_padrao !== undefined) {
        fields.push('unidade_padrao = ?');
        values.push(parsed.data.unidade_padrao.toUpperCase());
      }
      if (parsed.data.estoque_minimo !== undefined) {
        fields.push('estoque_minimo = ?');
        values.push(parsed.data.estoque_minimo);
      }
      if (parsed.data.ativo !== undefined) {
        fields.push('ativo = ?');
        values.push(parsed.data.ativo ? 1 : 0);
      }

      if (fields.length > 0) {
        fields.push("atualizado_em = datetime('now', 'localtime')");
        values.push(id);
        db.prepare(`UPDATE produtos SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      }

      if (parsed.data.codigos_barras !== undefined) {
        db.prepare('DELETE FROM produto_codigos_barras WHERE produto_id = ?').run(id);
        const stmt = db.prepare(
          'INSERT INTO produto_codigos_barras (produto_id, codigo, descricao_embalagem) VALUES (?, ?, ?)'
        );
        for (const cb of parsed.data.codigos_barras) {
          stmt.run(id, cb.codigo, cb.descricao_embalagem || '');
        }
      }
    });

    logAudit(req.user!.id, 'EDITAR_PRODUTO', 'produtos', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Produto não encontrado.' });
      return;
    }
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Código de barras já está vinculado a outro produto.' });
      return;
    }
    throw err;
  }
});

router.post('/:id/foto', (req, res, next) => {
  upload.single('foto')(req, res, (err: unknown) => {
    if (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Arquivo de foto inválido.' });
      return;
    }
    next();
  });
}, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de produto inválido.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Envie uma imagem.' });
    return;
  }

  const db = getDb();
  const exists = db.prepare('SELECT id FROM produtos WHERE id = ?').get(id);
  if (!exists) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }

  const filename = `prod-${id}-${Date.now()}.webp`;
  const dest = path.join(env.uploadsDir, filename);

  await sharp(req.file.buffer)
    .rotate()
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(dest);

  const fotoPath = `/uploads/produtos/${filename}`;
  db.prepare(
    "UPDATE produtos SET foto_path = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
  ).run(fotoPath, id);

  res.json({ ok: true, foto_path: fotoPath });
});

// Ajuste manual de estoque (apenas Admin)
router.post('/:id/ajuste-estoque', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de produto inválido.' });
    return;
  }
  const parsed = ajusteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const result = runTransaction((db) => {
    const prod = db.prepare('SELECT id, estoque_atual FROM produtos WHERE id = ?').get(id) as
      | { id: number; estoque_atual: number }
      | undefined;
    if (!prod) return null;

    const delta = parsed.data.novo_estoque - prod.estoque_atual;
    db.prepare(
      "UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
    ).run(parsed.data.novo_estoque, id);

    db.prepare(`
      INSERT INTO movimentacoes_estoque
        (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
      VALUES (?, 'AJUSTE_MANUAL', ?, ?, ?, 'AJUSTE', ?, ?, ?)
    `).run(id, delta, prod.estoque_atual, parsed.data.novo_estoque, id, parsed.data.motivo, req.user!.id);

    return { saldo_anterior: prod.estoque_atual, saldo_posterior: parsed.data.novo_estoque, delta };
  });

  if (!result) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }

  logAudit(req.user!.id, 'AJUSTE_MANUAL_ESTOQUE', 'produtos', id, {
    ...result,
    motivo: parsed.data.motivo,
  });
  res.json({ ok: true, ...result });
});

export default router;
