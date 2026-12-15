import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { findDuplicateOrSimilar } from '../services/nameSimilarity.js';

const router = Router();
router.use(requireAuth);

const postoSchema = z.object({
  nome: z.string().trim().min(2),
  codigo: z.string().optional().default(''),
  endereco_setor: z.string().optional().default(''),
  responsavel: z.string().optional().default(''),
  telefone: z.string().optional().default(''),
  observacoes: z.string().optional().default(''),
  ativo: z.boolean().optional().default(true),
});

router.get('/', (req, res) => {
  const db = getDb();
  const onlyActive = req.query.ativo !== 'all';
  const rows = db
    .prepare(
      onlyActive
        ? 'SELECT * FROM postos_servico WHERE ativo = 1 ORDER BY nome ASC'
        : 'SELECT * FROM postos_servico ORDER BY ativo DESC, nome ASC'
    )
    .all() as Array<Record<string, unknown>>;

  res.json(rows.map((r) => ({ ...r, ativo: Boolean(r.ativo) })));
});

router.post('/', requireAdmin, (req, res) => {
  const parsed = postoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const existingPostos = db
    .prepare('SELECT id, nome FROM postos_servico')
    .all() as Array<{ id: number; nome: string }>;

  const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, existingPostos);
  if (exactDuplicate) {
    res.status(409).json({
      error: `Já existe um Posto de Serviço cadastrado com este nome ("${exactDuplicate.nome}").`,
    });
    return;
  }

  try {
    const info = db
      .prepare(`
        INSERT INTO postos_servico (nome, codigo, endereco_setor, responsavel, telefone, observacoes, ativo)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        parsed.data.nome,
        parsed.data.codigo,
        parsed.data.endereco_setor,
        parsed.data.responsavel,
        parsed.data.telefone,
        parsed.data.observacoes,
        parsed.data.ativo ? 1 : 0
      );

    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.id, 'CRIAR_POSTO', 'postos_servico', id, { nome: parsed.data.nome });
    res.status(201).json({ id, ok: true, similares: similar.map((s) => s.nome) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Posto de Serviço com este nome.' });
      return;
    }
    throw err;
  }
});

router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = postoSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const exists = db.prepare('SELECT id FROM postos_servico WHERE id = ?').get(id);
  if (!exists) {
    res.status(404).json({ error: 'Posto de Serviço não encontrado.' });
    return;
  }

  let similarNames: string[] = [];
  if (parsed.data.nome !== undefined) {
    const allPostos = db
      .prepare('SELECT id, nome FROM postos_servico')
      .all() as Array<{ id: number; nome: string }>;
    const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, allPostos, id);
    if (exactDuplicate) {
      res.status(409).json({
        error: `Já existe outro Posto de Serviço cadastrado com este nome ("${exactDuplicate.nome}").`,
      });
      return;
    }
    similarNames = similar.map((s) => s.nome);
  }

  const fields: string[] = [];
  const values: (string | number)[] = [];
  for (const key of ['nome', 'codigo', 'endereco_setor', 'responsavel', 'telefone', 'observacoes'] as const) {
    if (parsed.data[key] !== undefined) {
      fields.push(`${key} = ?`);
      values.push(parsed.data[key]!);
    }
  }
  if (parsed.data.ativo !== undefined) {
    fields.push('ativo = ?');
    values.push(parsed.data.ativo ? 1 : 0);
  }

  if (fields.length === 0) {
    res.json({ ok: true, similares: similarNames });
    return;
  }

  values.push(id);
  try {
    db.prepare(`UPDATE postos_servico SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    logAudit(req.user!.id, 'EDITAR_POSTO', 'postos_servico', id);
    res.json({ ok: true, similares: similarNames });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Posto de Serviço com este nome.' });
      return;
    }
    throw err;
  }
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const used = db.prepare('SELECT COUNT(*) as c FROM entregas WHERE posto_id = ?').get(id) as { c: number };
  if (used.c > 0) {
    db.prepare('UPDATE postos_servico SET ativo = 0 WHERE id = ?').run(id);
    logAudit(req.user!.id, 'INATIVAR_POSTO', 'postos_servico', id);
    res.json({ ok: true, inativado: true, message: 'Posto possui histórico de entregas e foi inativado.' });
    return;
  }
  db.prepare('DELETE FROM postos_servico WHERE id = ?').run(id);
  logAudit(req.user!.id, 'EXCLUIR_POSTO', 'postos_servico', id);
  res.json({ ok: true });
});

export default router;
