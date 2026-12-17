import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../config/db.js';
import { env } from '../config/env.js';
import { hashToken } from '../services/cryptoService.js';

export interface AuthUser {
  id: number;
  nome: string;
  tier: 'ADMIN' | 'USUARIO';
  nick: string;
  precisa_trocar_senha: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const SESSION_COOKIE_NAME = 'sce_session';

export function getSessionIdleMs(): number {
  return env.sessionIdleMinutes * 60 * 1000;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken || typeof rawToken !== 'string') {
    res.status(401).json({ error: 'Não autenticado.' });
    return;
  }

  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(`
      SELECT u.id, u.nome, u.tier, u.nick, u.ativo, u.precisa_trocar_senha, s.expira_em
      FROM sessoes s
      JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.token_hash = ?
    `)
    .get(tokenHash) as
    | (AuthUser & { ativo: number; expira_em: string })
    | undefined;

  if (!row || !row.ativo) {
    res.status(401).json({ error: 'Sessão inválida ou usuário inativo.' });
    return;
  }

  if (new Date(row.expira_em).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({
      error: 'Sessão expirada por inatividade.',
      code: 'SESSION_EXPIRED',
    });
    return;
  }

  // Sliding expiration: renova por mais 15 minutos a partir desta atividade
  const nextExpiry = new Date(Date.now() + getSessionIdleMs()).toISOString();
  db.prepare('UPDATE sessoes SET expira_em = ? WHERE token_hash = ?').run(nextExpiry, tokenHash);

  req.user = {
    id: row.id,
    nome: row.nome,
    tier: row.tier,
    nick: row.nick,
    precisa_trocar_senha: row.precisa_trocar_senha,
  };

  // Força troca de senha no backend antes de permitir uso de qualquer outra rota
  const isAuthBypassRoute =
    req.baseUrl === '/api/auth' &&
    (req.path === '/me' || req.path === '/logout' || req.path === '/change-password');

  if (row.precisa_trocar_senha === 1 && !isAuthBypassRoute) {
    res.status(403).json({
      error: 'Você precisa alterar sua senha antes de acessar o sistema.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }

  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Não autenticado.' });
    return;
  }
  if (req.user.tier !== 'ADMIN') {
    res.status(403).json({ error: 'Acesso restrito a administradores.' });
    return;
  }
  next();
}
