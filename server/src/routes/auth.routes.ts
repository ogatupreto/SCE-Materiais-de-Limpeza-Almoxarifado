import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { getDb, logAudit } from '../config/db.js';
import { env } from '../config/env.js';
import { getSessionIdleMs, requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import {
  generateSessionToken,
  hashPassword,
  hashToken,
  hmacSensitive,
  normalizeCpf,
  verifyPassword,
} from '../services/cryptoService.js';

const router = Router();

// Impede cache de respostas de autenticação por navegadores ou proxy corporativo
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

export function getSessionCookieOptions(req: Request) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const isSecure = req.secure || forwardedProto === 'https';
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.useHttps && isSecure,
    path: '/',
  };
}

const loginSchema = z.object({
  nick: z.string().trim().min(1),
  senha: z.string().min(1),
});

const selfResetSchema = z.object({
  nick: z.string().trim().min(1),
  cpf: z.string().trim().min(11),
  data_nascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data de nascimento inválida (YYYY-MM-DD).'),
  nova_senha: z.string().min(4, 'A nova senha deve ter no mínimo 4 caracteres.'),
});

router.post('/login', rateLimit(20, 15 * 60 * 1000), (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Informe nick e senha.' });
    return;
  }

  const db = getDb();
  const user = db
    .prepare(
      'SELECT id, nome, tier, nick, senha_hash, ativo, precisa_trocar_senha FROM usuarios WHERE nick = ?'
    )
    .get(parsed.data.nick) as
    | {
        id: number;
        nome: string;
        tier: 'ADMIN' | 'USUARIO';
        nick: string;
        senha_hash: string;
        ativo: number;
        precisa_trocar_senha: number;
      }
    | undefined;

  if (!user || !user.ativo || !verifyPassword(parsed.data.senha, user.senha_hash)) {
    res.status(401).json({ error: 'Nick ou senha inválidos.' });
    return;
  }

  const { raw, hash } = generateSessionToken();
  const idleMs = getSessionIdleMs();
  const expiraEm = new Date(Date.now() + idleMs).toISOString();

  db.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)').run(
    hash,
    user.id,
    expiraEm
  );

  logAudit(user.id, 'LOGIN', 'usuarios', user.id);

  res.cookie(SESSION_COOKIE_NAME, raw, {
    ...getSessionCookieOptions(req),
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    session_idle_minutes: env.sessionIdleMinutes,
    user: {
      id: user.id,
      nome: user.nome,
      tier: user.tier,
      nick: user.nick,
      precisa_trocar_senha: user.precisa_trocar_senha,
    },
  });
});

router.post('/logout', (req, res) => {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (rawToken && typeof rawToken === 'string') {
    const db = getDb();
    const tokenHash = hashToken(rawToken);
    const session = db
      .prepare('SELECT usuario_id FROM sessoes WHERE token_hash = ?')
      .get(tokenHash) as { usuario_id: number } | undefined;

    db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(tokenHash);
    if (session) {
      const acao = req.body?.motivo === 'INATIVIDADE' ? 'LOGOUT_INATIVIDADE' : 'LOGOUT';
      logAudit(session.usuario_id, acao, 'usuarios', session.usuario_id);
    }
  }

  // Limpa cookie com exatamente os mesmos atributos (httpOnly, sameSite, secure, path)
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(req));
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user, session_idle_minutes: env.sessionIdleMinutes });
});

// Alteração de senha na tela de login confirmando nick + CPF + data de nascimento
router.post('/change-password', rateLimit(10, 15 * 60 * 1000), (req, res) => {
  const parsed = selfResetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const cpfClean = normalizeCpf(parsed.data.cpf);
  if (cpfClean.length !== 11) {
    res.status(400).json({ error: 'CPF deve conter 11 dígitos.' });
    return;
  }

  const user = db
    .prepare('SELECT id, cpf_hash, data_nascimento, ativo FROM usuarios WHERE nick = ?')
    .get(parsed.data.nick) as
    | { id: number; cpf_hash: string; data_nascimento: string; ativo: number }
    | undefined;

  const expectedHash = hmacSensitive(cpfClean);
  const hashMatches =
    user !== undefined &&
    user.cpf_hash.length === expectedHash.length &&
    crypto.timingSafeEqual(Buffer.from(user.cpf_hash, 'utf8'), Buffer.from(expectedHash, 'utf8'));

  if (
    !user ||
    !user.ativo ||
    !hashMatches ||
    user.data_nascimento !== parsed.data.data_nascimento
  ) {
    res.status(400).json({
      error: 'Os dados informados (nick, CPF e data de nascimento) não conferem com o cadastro.',
    });
    return;
  }

  db.prepare(
    "UPDATE usuarios SET senha_hash = ?, precisa_trocar_senha = 0, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
  ).run(hashPassword(parsed.data.nova_senha), user.id);

  db.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(user.id);
  logAudit(user.id, 'TROCA_SENHA_PROPRIA', 'usuarios', user.id);

  res.json({ ok: true, message: 'Senha alterada com sucesso! Faça login com a nova senha.' });
});

export default router;
