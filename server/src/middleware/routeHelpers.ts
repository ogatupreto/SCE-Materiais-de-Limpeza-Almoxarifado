import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';

const IMAGE_MIME_REGEX = /^image\/(png|jpeg|jpg|webp|gif|bmp|avif|heic|heif)$/i;

export function parsePositiveIntId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function createImageUploadMiddleware(fieldName: string, maxBytes: number) {
  const uploader = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter: (_req, file, cb) => {
      if (!IMAGE_MIME_REGEX.test(file.mimetype || '')) {
        cb(new Error('Envie apenas arquivos de imagem válidos (PNG, JPG, WebP ou GIF).'));
        return;
      }
      cb(null, true);
    },
  }).single(fieldName);

  return (req: Request, res: Response, next: NextFunction): void => {
    uploader(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Arquivo de imagem inválido.' });
        return;
      }
      next();
    });
  };
}
