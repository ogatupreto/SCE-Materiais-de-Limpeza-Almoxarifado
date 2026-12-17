import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';

/** Limite rígido de 60 MB por stream de importação */
export const MAX_IMPORT_STREAM_BYTES = 60 * 1024 * 1024;
export const DEFAULT_STREAM_BATCH_SIZE = 20;

export function getStreamPauseMs(): number {
  if (process.env.STREAM_PAUSE_MS !== undefined) {
    const n = Number(process.env.STREAM_PAUSE_MS);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return process.env.NODE_ENV === 'test' || process.env.VITEST ? 0 : 50;
}

export function sleepYield(ms = getStreamPauseMs()): Promise<void> {
  if (ms <= 0) {
    return new Promise((resolve) => setImmediate(resolve));
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(env.tmpImportsDir, { recursive: true });
    cb(null, env.tmpImportsDir);
  },
  filename: (_req, file, cb) => {
    const safeExt = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
    cb(null, `imp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`);
  },
});

export function createDiskUploadSingle(
  fieldName: string,
  maxBytes = MAX_IMPORT_STREAM_BYTES,
  allowedExtensions?: string[]
) {
  const allowedSet = allowedExtensions?.length
    ? new Set(allowedExtensions.map((e) => e.toLowerCase()))
    : null;
  const uploader = multer({
    storage: diskStorage,
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (allowedSet) {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!allowedSet.has(ext)) {
          cb(new Error(`Extensão de arquivo não permitida (${ext || 'sem extensão'}). Permitido: ${[...allowedSet].join(', ')}.`));
          return;
        }
      }
      cb(null, true);
    },
  }).single(fieldName);

  return (req: Request, res: Response, next: NextFunction): void => {
    uploader(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: `Arquivo excede o limite máximo permitido de ${Math.round(maxBytes / (1024 * 1024))} MB por stream.`,
          });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Erro no upload do arquivo.' });
        return;
      }
      next();
    });
  };
}

export function createDiskUploadArray(
  fieldName: string,
  maxCount = 50,
  maxTotalBytes = MAX_IMPORT_STREAM_BYTES,
  allowedExtensions?: string[]
) {
  const allowedSet = allowedExtensions?.length
    ? new Set(allowedExtensions.map((e) => e.toLowerCase()))
    : null;
  const uploader = multer({
    storage: diskStorage,
    limits: { fileSize: maxTotalBytes, files: maxCount },
    fileFilter: (_req, file, cb) => {
      if (allowedSet) {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!allowedSet.has(ext)) {
          cb(new Error(`Extensão de arquivo não permitida (${ext || 'sem extensão'}). Permitido: ${[...allowedSet].join(', ')}.`));
          return;
        }
      }
      cb(null, true);
    },
  }).array(fieldName, maxCount);

  return (req: Request, res: Response, next: NextFunction): void => {
    uploader(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: `Arquivo excede o limite máximo permitido de ${Math.round(maxTotalBytes / (1024 * 1024))} MB por stream.`,
          });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Erro no upload dos arquivos.' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) || [];
      const totalSize = files.reduce((acc, f) => acc + (f.size || 0), 0);
      if (totalSize > maxTotalBytes) {
        cleanupTempFiles(files.map((f) => f.path));
        res.status(413).json({
          error: `Soma dos arquivos (${(totalSize / (1024 * 1024)).toFixed(1)} MB) excede o limite máximo de ${Math.round(maxTotalBytes / (1024 * 1024))} MB por stream.`,
        });
        return;
      }
      next();
    });
  };
}

export function initNdjsonStream(res: Response): void {
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

export function writeNdjsonEvent(res: Response, payload: Record<string, unknown>): boolean {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`${JSON.stringify(payload)}\n`);
  return true;
}

export function readFileStreamUtf8(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    const rs = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 });
    rs.on('data', (chunk) => chunks.push(String(chunk)));
    rs.on('end', () => resolve(chunks.join('')));
    rs.on('error', reject);
  });
}

export function cleanupTempFiles(paths: Array<string | undefined | null>): void {
  for (const p of paths) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore cleanup error
    }
  }
}
