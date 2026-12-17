import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { createDatabaseBackup, getDb, logAudit } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { listWindowsPrinters } from '../services/printService.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!/^image\/(png|jpeg|jpg|webp|gif|bmp|avif)$/i.test(file.mimetype || '')) {
      cb(new Error('Envie apenas arquivos de imagem válidos (PNG, JPG, WebP ou GIF).'));
      return;
    }
    cb(null, true);
  },
});

const PUBLIC_SETTING_KEYS = new Set(['empresa_nome', 'empresa_subtitulo', 'logo_path']);

router.get('/', requireAuth, (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT chave, valor FROM configuracoes').all() as Array<{
    chave: string;
    valor: string;
  }>;
  const isAdmin = req.user!.tier === 'ADMIN';
  const map: Record<string, string> = {};
  for (const r of rows) {
    if (isAdmin || PUBLIC_SETTING_KEYS.has(r.chave)) {
      map[r.chave] = r.valor;
    }
  }
  res.json({
    ...map,
    has_ca_cert: fs.existsSync(env.caCrtPath),
  });
});

router.put('/', requireAuth, requireAdmin, (req, res) => {
  const allowed = ['empresa_nome', 'empresa_subtitulo', 'impressora_padrao', 'pasta_xml', 'pasta_pdf'];
  const sanitized: Record<string, string> = {};

  for (const key of allowed) {
    if (typeof req.body?.[key] === 'string') {
      const val = req.body[key].trim();
      if ((key === 'pasta_xml' || key === 'pasta_pdf') && (val.includes('..') || val.includes('\0'))) {
        res.status(400).json({ error: `Caminho inválido informado em ${key}.` });
        return;
      }
      sanitized[key] = val;
    }
  }

  const db = getDb();
  const stmt = db.prepare(
    'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor'
  );

  for (const [key, val] of Object.entries(sanitized)) {
    stmt.run(key, val);
  }

  logAudit(req.user!.id, 'ATUALIZAR_CONFIGURACOES', 'configuracoes', null, sanitized);
  res.json({ ok: true });
});

router.post('/logo', requireAuth, requireAdmin, (req, res, next) => {
  upload.single('logo')(req, res, (err: unknown) => {
    if (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Arquivo de logo inválido.' });
      return;
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Envie uma imagem para o logo.' });
    return;
  }

  const filename = `logo-${Date.now()}.png`;
  const dest = path.join(env.logosDir, filename);
  await sharp(req.file.buffer)
    .resize({ width: 400, height: 200, fit: 'inside', withoutEnlargement: true })
    .png()
    .toFile(dest);

  const relPath = `/uploads/logos/${filename}`;
  const db = getDb();
  db.prepare(
    'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor'
  ).run('logo_path', relPath);

  res.json({ ok: true, logo_path: relPath });
});

router.get('/printers', requireAuth, requireAdmin, async (_req, res) => {
  const printers = await listWindowsPrinters();
  res.json({ printers });
});

router.post('/backup', requireAuth, requireAdmin, (req, res) => {
  const file = createDatabaseBackup();
  const filename = path.basename(file);
  logAudit(req.user!.id, 'BACKUP_MANUAL', 'sistema', null, { file: filename });
  res.json({ ok: true, file: filename });
});

router.get('/ca-cert', (_req, res) => {
  if (!fs.existsSync(env.caCrtPath)) {
    res.status(404).json({ error: 'Certificado CA ainda não foi gerado.' });
    return;
  }
  res.download(env.caCrtPath, 'almoxarifado-ca.crt');
});

export default router;
