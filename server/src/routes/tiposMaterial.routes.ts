import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { findDuplicateOrSimilar } from '../services/nameSimilarity.js';

const router = Router();
router.use(requireAuth);

const tipoSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome do tipo de material (mínimo 2 caracteres).'),
  estoque_minimo: z.coerce.number().min(0, 'O estoque mínimo não pode ser negativo.').default(0),
  unidade_padrao: z.string().trim().min(1).default('UN'),
  ativo: z.boolean().optional().default(true),
});

router.get('/', (req, res) => {
  const db = getDb();
  const onlyActive = req.query.ativo !== 'all';

  const sql = `
    SELECT
      t.id,
      t.nome,
      t.estoque_minimo,
      t.unidade_padrao,
      t.ativo,
      t.criado_em,
      t.atualizado_em,
      COUNT(CASE WHEN p.ativo = 1 THEN 1 END) AS total_produtos,
      COALESCE(SUM(CASE WHEN p.ativo = 1 THEN p.estoque_atual ELSE 0 END), 0) AS estoque_total
    FROM tipos_material t
    LEFT JOIN produtos p ON p.tipo_material_id = t.id
    ${onlyActive ? 'WHERE t.ativo = 1' : ''}
    GROUP BY t.id
    ORDER BY t.ativo DESC, t.nome ASC
  `;

  const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => {
      const estoqueMinimo = Number(r.estoque_minimo || 0);
      const estoqueTotal = Number(r.estoque_total || 0);
      return {
        ...r,
        ativo: Boolean(r.ativo),
        estoque_minimo: estoqueMinimo,
        total_produtos: Number(r.total_produtos || 0),
        estoque_total: estoqueTotal,
        abaixo_minimo: Boolean(r.ativo) && estoqueMinimo > 0 && estoqueTotal < estoqueMinimo,
      };
    })
  );
});

router.post('/', requireAdmin, (req, res) => {
  const parsed = tipoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, nome FROM tipos_material').all() as Array<{ id: number; nome: string }>;
  const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, existing);

  if (exactDuplicate) {
    res.status(409).json({
      error: `Já existe um Tipo de Material cadastrado com este nome ("${exactDuplicate.nome}").`,
    });
    return;
  }

  try {
    const info = db
      .prepare(`
        INSERT INTO tipos_material (nome, estoque_minimo, unidade_padrao, ativo)
        VALUES (?, ?, ?, ?)
      `)
      .run(
        parsed.data.nome,
        parsed.data.estoque_minimo,
        parsed.data.unidade_padrao.toUpperCase(),
        parsed.data.ativo ? 1 : 0
      );

    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.id, 'CRIAR_TIPO_MATERIAL', 'tipos_material', id, {
      nome: parsed.data.nome,
      estoque_minimo: parsed.data.estoque_minimo,
      unidade_padrao: parsed.data.unidade_padrao.toUpperCase(),
    });
    res.status(201).json({ id, ok: true, similares: similar.map((s) => s.nome) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Tipo de Material com este nome.' });
      return;
    }
    throw err;
  }
});

router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = tipoSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const existingRow = db.prepare('SELECT id, nome FROM tipos_material WHERE id = ?').get(id) as
    | { id: number; nome: string }
    | undefined;
  if (!existingRow) {
    res.status(404).json({ error: 'Tipo de Material não encontrado.' });
    return;
  }

  let similarNames: string[] = [];
  if (parsed.data.nome !== undefined) {
    const allTipos = db.prepare('SELECT id, nome FROM tipos_material').all() as Array<{ id: number; nome: string }>;
    const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, allTipos, id);
    if (exactDuplicate) {
      res.status(409).json({
        error: `Já existe outro Tipo de Material cadastrado com este nome ("${exactDuplicate.nome}").`,
      });
      return;
    }
    similarNames = similar.map((s) => s.nome);
  }

  const fields: string[] = [];
  const values: (string | number)[] = [];
  if (parsed.data.nome !== undefined) {
    fields.push('nome = ?');
    values.push(parsed.data.nome);
  }
  if (parsed.data.estoque_minimo !== undefined) {
    fields.push('estoque_minimo = ?');
    values.push(parsed.data.estoque_minimo);
  }
  if (parsed.data.unidade_padrao !== undefined) {
    fields.push('unidade_padrao = ?');
    values.push(parsed.data.unidade_padrao.toUpperCase());
  }
  if (parsed.data.ativo !== undefined) {
    fields.push('ativo = ?');
    values.push(parsed.data.ativo ? 1 : 0);
  }

  if (fields.length === 0) {
    res.json({ ok: true, similares: similarNames });
    return;
  }

  fields.push("atualizado_em = datetime('now', 'localtime')");
  values.push(id);

  try {
    runTransaction((tx) => {
      tx.prepare(`UPDATE tipos_material SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      if (parsed.data.nome !== undefined) {
        tx.prepare('UPDATE produtos SET tipo_material = ? WHERE tipo_material_id = ?').run(parsed.data.nome, id);
      }
    });
    logAudit(req.user!.id, 'EDITAR_TIPO_MATERIAL', 'tipos_material', id, parsed.data);
    res.json({ ok: true, similares: similarNames });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Tipo de Material com este nome.' });
      return;
    }
    throw err;
  }
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const exists = db.prepare('SELECT id, nome FROM tipos_material WHERE id = ?').get(id) as
    | { id: number; nome: string }
    | undefined;
  if (!exists) {
    res.status(404).json({ error: 'Tipo de Material não encontrado.' });
    return;
  }

  const used = db.prepare('SELECT COUNT(*) as c FROM produtos WHERE tipo_material_id = ?').get(id) as { c: number };
  if (used.c > 0) {
    db.prepare("UPDATE tipos_material SET ativo = 0, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(id);
    logAudit(req.user!.id, 'INATIVAR_TIPO_MATERIAL', 'tipos_material', id, { produtos_vinculados: used.c });
    res.json({
      ok: true,
      inativado: true,
      message: `Tipo de Material possui ${used.c} produto(s) vinculado(s) e foi inativado.`,
    });
    return;
  }

  db.prepare('DELETE FROM tipos_material WHERE id = ?').run(id);
  logAudit(req.user!.id, 'EXCLUIR_TIPO_MATERIAL', 'tipos_material', id, { nome: exists.nome });
  res.json({ ok: true, message: 'Tipo de Material excluído com sucesso.' });
});

export default router;
