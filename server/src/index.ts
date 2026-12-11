import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createDatabaseBackup, getDb } from './config/db.js';
import { env } from './config/env.js';
import { createApp } from './app.js';
import { startXmlWatcher } from './services/xmlWatcherService.js';

// Inicializa SQLite e migrations
getDb();

const app = createApp();

let server: http.Server | https.Server;
let protocol = 'http';

if (env.useHttps && fs.existsSync(env.certKeyPath) && fs.existsSync(env.certCrtPath)) {
  server = https.createServer(
    {
      key: fs.readFileSync(env.certKeyPath),
      cert: fs.readFileSync(env.certCrtPath),
    },
    app
  );
  protocol = 'https';
} else {
  server = http.createServer(app);
  if (env.useHttps) {
    console.warn(
      '[HTTPS] Certificados não encontrados em data/certs/. Rodando em HTTP. Execute scripts/generate-cert.ps1 para habilitar HTTPS e câmera nos celulares.'
    );
  }
}

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(env.port, env.host, () => {
  console.log(`=============================================================`);
  console.log(` SCE Materiais de Limpeza (Almoxarifado) rodando em:`);
  console.log(` ${protocol}://localhost:${env.port}`);
  console.log(` Pasta XML monitorada: ${env.xmlWatchDir}`);
  console.log(` Pasta PDFs entregas : ${env.pdfOutputDir}`);
  console.log(`=============================================================`);
});

// Monitor de pasta XML NF-e
const stopWatcher = startXmlWatcher();

// Backup automático diário do SQLite (a cada 24h)
const backupInterval = setInterval(() => {
  try {
    const file = createDatabaseBackup();
    console.log(`[Backup] Backup automático criado: ${file}`);
  } catch (err) {
    console.error('[Backup] Falha ao criar backup diário:', err);
  }
}, 24 * 60 * 60 * 1000);

process.on('SIGINT', async () => {
  clearInterval(backupInterval);
  await stopWatcher();
  server.close(() => process.exit(0));
});
