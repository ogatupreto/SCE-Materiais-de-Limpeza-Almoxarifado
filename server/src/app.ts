import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import healthRoutes from './routes/health.routes.js';
import authRoutes from './routes/auth.routes.js';
import usersRoutes from './routes/users.routes.js';
import productsRoutes from './routes/products.routes.js';
import tiposMaterialRoutes from './routes/tiposMaterial.routes.js';
import postosRoutes from './routes/postos.routes.js';
import entradasRoutes from './routes/entradas.routes.js';
import entregasRoutes from './routes/entregas.routes.js';
import reportsRoutes from './routes/reports.routes.js';
import settingsRoutes from './routes/settings.routes.js';

export function createApp() {
  const app = express();

  // Compatibilidade com proxy corporativo interno
  app.set('trust proxy', true);

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Uploads locais (fotos de produtos e logos)
  app.use('/uploads/produtos', express.static(env.uploadsDir, { maxAge: '7d' }));
  app.use('/uploads/logos', express.static(env.logosDir, { maxAge: '7d' }));

  // API REST
  app.use('/api', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/products', productsRoutes);
  app.use('/api/tipos-material', tiposMaterialRoutes);
  app.use('/api/postos', postosRoutes);
  app.use('/api/entradas', entradasRoutes);
  app.use('/api/entregas', entregasRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/settings', settingsRoutes);

  // Frontend compilado (mesma porta 443 — zero CORS)
  if (fs.existsSync(env.clientDistDir)) {
    app.use(
      express.static(env.clientDistDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get(/^\/(?!api|uploads).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(env.clientDistDir, 'index.html'));
    });
  }

  // Error handler global
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[API Error]', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro interno do servidor.',
    });
  });

  return app;
}
