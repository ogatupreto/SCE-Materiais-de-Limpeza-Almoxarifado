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
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get('/', requireAuth, (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT chave, valor FROM configuracoes').all() as Array<{
    chave: string;
    valor: string;
  }>;
  const map: Record<string, string> = {};
  for (const r of rows) map[r.chave] = r.valor;
  res.json({
    ...map,
    has_ca_cert: fs.existsSync(env.caCrtPath),
  });
});

router.put('/', requireAuth, requireAdmin, (req, res) => {
  const allowed = ['empresa_nome', 'empresa_subtitulo', 'impressora_padrao', 'pasta_xml', 'pasta_pdf'];
  const db = getDb();
  const stmt = db.prepare(
    'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor'
  );

  for (const key of allowed) {
    if (typeof req.body?.[key] === 'string') {
      stmt.run(key, req.body[key].trim());
    }
  }

  logAudit(req.user!.id, 'ATUALIZAR_CONFIGURACOES', 'configuracoes', null, req.body || {});
  res.json({ ok: true });
});

router.post('/logo', requireAuth, requireAdmin, upload.single('logo'), async (req, res) => {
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

router.get('/printers', requireAuth, async (_req, res) => {
  const printers = await listWindowsPrinters();
  res.json({ printers });
});

router.post('/backup', requireAuth, requireAdmin, (req, res) => {
  const file = createDatabaseBackup();
  logAudit(req.user!.id, 'BACKUP_MANUAL', 'sistema', null, { file });
  res.json({ ok: true, file });
});

router.get('/ca-cert', (_req, res) => {
  if (!fs.existsSync(env.caCrtPath)) {
    res.status(404).json({ error: 'Certificado CA ainda não foi gerado.' });
    return;
  }
  res.download(env.caCrtPath, 'almoxarifado-ca.crt');
});

export default router;
