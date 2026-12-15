import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

const rootDir = path.resolve(import.meta.dirname, '..', '..', '..');
dotenv.config({ path: path.join(rootDir, '.env') });

function resolveFromRoot(p: string | undefined, fallbackRel: string): string {
  if (!p || !p.trim()) return path.join(rootDir, fallbackRel);
  return path.isAbsolute(p) ? p : path.resolve(rootDir, p);
}

const dataDir = resolveFromRoot(process.env.DATA_DIR, 'data');

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

ensureDir(dataDir);
const uploadsDir = ensureDir(path.join(dataDir, 'uploads', 'produtos'));
const logosDir = ensureDir(path.join(dataDir, 'uploads', 'logos'));
const certsDir = ensureDir(path.join(dataDir, 'certs'));
const xmlWatchDir = ensureDir(resolveFromRoot(process.env.XML_WATCH_DIR, 'data/xml-entrada'));
const xmlProcessedDir = ensureDir(path.join(xmlWatchDir, 'processados'));
const pdfOutputDir = ensureDir(resolveFromRoot(process.env.PDF_OUTPUT_DIR, 'data/pdfs-entregas'));
const backupDir = ensureDir(resolveFromRoot(process.env.BACKUP_DIR, 'data/backups'));
const tmpImportsDir = ensureDir(path.join(dataDir, 'tmp-imports'));

function loadOrGenerateSecret(): string {
  if (process.env.APP_SECRET && process.env.APP_SECRET.trim().length >= 32) {
    return process.env.APP_SECRET.trim();
  }
  const secretFile = path.join(dataDir, '.secret');
  if (fs.existsSync(secretFile)) {
    return fs.readFileSync(secretFile, 'utf8').trim();
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

export const env = {
  rootDir,
  port: Number(process.env.PORT || 443),
  host: process.env.HOST || '0.0.0.0',
  useHttps: (process.env.USE_HTTPS ?? 'true').toLowerCase() === 'true',
  certKeyPath: resolveFromRoot(process.env.CERT_KEY_PATH, 'data/certs/server.key'),
  certCrtPath: resolveFromRoot(process.env.CERT_CRT_PATH, 'data/certs/server.crt'),
  caCrtPath: path.join(certsDir, 'ca.crt'),
  appSecret: loadOrGenerateSecret(),
  dataDir,
  dbPath: process.env.TEST_DB_PATH || path.join(dataDir, 'almoxarifado.db'),
  uploadsDir,
  logosDir,
  certsDir,
  xmlWatchDir,
  xmlProcessedDir,
  pdfOutputDir,
  backupDir,
  tmpImportsDir,
  defaultPrinter: process.env.DEFAULT_PRINTER || '',
  sessionIdleMinutes: Math.max(1, Number(process.env.SESSION_IDLE_MINUTES || 15)),
  clientDistDir: path.join(rootDir, 'client', 'dist'),
};
