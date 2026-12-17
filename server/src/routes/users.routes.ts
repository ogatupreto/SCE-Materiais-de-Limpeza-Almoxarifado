import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import {
  decryptSensitive,
  encryptSensitive,
  hashPassword,
  hmacSensitive,
  normalizeCpf,
} from '../services/cryptoService.js';

const router = Router();
router.use(requireAuth, requireAdmin);

const createUserSchema = z.object({
  nome: z.string().trim().min(2),
  tier: z.enum(['ADMIN', 'USUARIO']),
  nick: z.string().trim().min(2),
  cpf: z.string().trim().min(11),
  data_nascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  senha: z.string().min(4),
});

const updateUserSchema = z.object({
  nome: z.string().trim().min(2).optional(),
  tier: z.enum(['ADMIN', 'USUARIO']).optional(),
  nick: z.string().trim().min(2).optional(),
  cpf: z.string().trim().min(11).optional(),
  data_nascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  ativo: z.boolean().optional(),
});

const resetPasswordSchema = z.object({
  nova_senha: z.string().min(4),
  precisa_trocar_senha: z.boolean().optional().default(false),
});

function maskCpf(cpf: string): string {
  const digits = normalizeCpf(cpf);
  if (digits.length !== 11) return '***.***.***-**';
  return `${digits.slice(0, 3)}.***.***-${digits.slice(9, 11)}`;
}

router.get('/', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, nome, tier, nick, cpf_enc, data_nascimento, ativo, precisa_trocar_senha, criado_em FROM usuarios ORDER BY nome ASC'
    )
    .all() as Array<{
    id: number;
    nome: string;
    tier: string;
    nick: string;
    cpf_enc: string;
    data_nascimento: string;
    ativo: number;
    precisa_trocar_senha: number;
    criado_em: string;
  }>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      nome: r.nome,
      tier: r.tier,
      nick: r.nick,
      cpf_mascarado: maskCpf(decryptSensitive(r.cpf_enc)),
      data_nascimento: r.data_nascimento,
      ativo: Boolean(r.ativo),
      precisa_trocar_senha: Boolean(r.precisa_trocar_senha),
      criado_em: r.criado_em,
    }))
  );
});

router.post('/', (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const cpfClean = normalizeCpf(parsed.data.cpf);
  if (cpfClean.length !== 11) {
    res.status(400).json({ error: 'CPF deve conter 11 dígitos.' });
    return;
  }

  const db = getDb();
  try {
    const info = db
      .prepare(`
        INSERT INTO usuarios (nome, tier, nick, cpf_enc, cpf_hash, data_nascimento, senha_hash, ativo)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      `)
      .run(
        parsed.data.nome,
        parsed.data.tier,
        parsed.data.nick,
        encryptSensitive(cpfClean),
        hmacSensitive(cpfClean),
        parsed.data.data_nascimento,
        hashPassword(parsed.data.senha)
      );

    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.id, 'CRIAR_USUARIO', 'usuarios', id, { nick: parsed.data.nick, tier: parsed.data.tier });
    res.status(201).json({ id, ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Nick ou CPF já cadastrado no sistema.' });
      return;
    }
    throw err;
  }
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de usuário inválido.' });
    return;
  }

  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, tier, ativo FROM usuarios WHERE id = ?').get(id) as
    | { id: number; tier: 'ADMIN' | 'USUARIO'; ativo: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuário não encontrado.' });
    return;
  }

  // Proteção contra auto-bloqueio e perda do último Administrador ativo
  if (id === req.user!.id) {
    if (parsed.data.ativo === false) {
      res.status(400).json({ error: 'Você não pode desativar a própria conta de administrador.' });
      return;
    }
    if (parsed.data.tier === 'USUARIO') {
      res.status(400).json({ error: 'Você não pode rebaixar o próprio perfil de administrador.' });
      return;
    }
  }

  const isRemovingAdminPrivileges =
    existing.tier === 'ADMIN' &&
    Boolean(existing.ativo) &&
    (parsed.data.ativo === false || parsed.data.tier === 'USUARIO');

  if (isRemovingAdminPrivileges) {
    const otherAdmins = (
      db
        .prepare("SELECT COUNT(*) as c FROM usuarios WHERE tier = 'ADMIN' AND ativo = 1 AND id != ?")
        .get(id) as { c: number }
    ).c;
    if (otherAdmins === 0) {
      res.status(400).json({ error: 'Não é possível remover ou inativar o último administrador ativo do sistema.' });
      return;
    }
  }

  const fields: string[] = [];
  const values: (string | number)[] = [];

  if (parsed.data.nome !== undefined) {
    fields.push('nome = ?');
    values.push(parsed.data.nome);
  }
  if (parsed.data.tier !== undefined) {
    fields.push('tier = ?');
    values.push(parsed.data.tier);
  }
  if (parsed.data.nick !== undefined) {
    fields.push('nick = ?');
    values.push(parsed.data.nick);
  }
  if (parsed.data.data_nascimento !== undefined) {
    fields.push('data_nascimento = ?');
    values.push(parsed.data.data_nascimento);
  }
  if (parsed.data.ativo !== undefined) {
    fields.push('ativo = ?');
    values.push(parsed.data.ativo ? 1 : 0);
  }
  if (parsed.data.cpf !== undefined) {
    const cpfClean = normalizeCpf(parsed.data.cpf);
    if (cpfClean.length !== 11) {
      res.status(400).json({ error: 'CPF deve conter 11 dígitos.' });
      return;
    }
    fields.push('cpf_enc = ?', 'cpf_hash = ?');
    values.push(encryptSensitive(cpfClean), hmacSensitive(cpfClean));
  }

  if (fields.length === 0) {
    res.json({ ok: true });
    return;
  }

  fields.push("atualizado_em = datetime('now', 'localtime')");
  values.push(id);

  try {
    db.prepare(`UPDATE usuarios SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    if (parsed.data.ativo === false) {
      db.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(id);
    }
    logAudit(req.user!.id, 'EDITAR_USUARIO', 'usuarios', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Nick ou CPF já está em uso por outro usuário.' });
      return;
    }
    throw err;
  }
});

router.post('/:id/reset-password', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de usuário inválido.' });
    return;
  }
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Senha inválida.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM usuarios WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Usuário não encontrado.' });
    return;
  }

  db.prepare(
    "UPDATE usuarios SET senha_hash = ?, precisa_trocar_senha = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
  ).run(hashPassword(parsed.data.nova_senha), parsed.data.precisa_trocar_senha ? 1 : 0, id);

  db.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(id);
  logAudit(req.user!.id, 'RESET_SENHA_ADMIN', 'usuarios', id);
  res.json({ ok: true });
});

export default router;
