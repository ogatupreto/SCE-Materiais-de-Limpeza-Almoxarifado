import { Router } from 'express';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const productSchema = z.object({
  nome: z.string().trim().min(2),
  descricao: z.string().optional().default(''),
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

  return products.map((p) => ({
    ...p,
    ativo: Boolean(p.ativo),
    codigos_barras: byProd.get(Number(p.id)) || [],
  }));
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
    sql += ` AND (nome LIKE ? OR descricao LIKE ? OR categoria LIKE ? OR id IN (SELECT produto_id FROM produto_codigos_barras WHERE codigo LIKE ?))`;
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ' ORDER BY nome ASC';

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json(attachBarcodes(rows));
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

  try {
    const id = runTransaction((db) => {
      const info = db
        .prepare(`
          INSERT INTO produtos (nome, descricao, categoria, unidade_padrao, estoque_minimo, ativo)
          VALUES (?, ?, ?, ?, ?, ?)
        `)
        .run(
          parsed.data.nome,
          parsed.data.descricao,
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
  const parsed = productSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const exists = db.prepare('SELECT id FROM produtos WHERE id = ?').get(id);
      if (!exists) throw new Error('NOT_FOUND');

      const fields: string[] = [];
      const values: (string | number)[] = [];

      if (parsed.data.nome !== undefined) {
        fields.push('nome = ?');
        values.push(parsed.data.nome);
      }
      if (parsed.data.descricao !== undefined) {
        fields.push('descricao = ?');
        values.push(parsed.data.descricao);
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

router.post('/:id/foto', upload.single('foto'), async (req, res) => {
  const id = Number(req.params.id);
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
