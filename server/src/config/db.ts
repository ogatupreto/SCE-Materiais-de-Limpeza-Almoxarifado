import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from './env.js';
import { encryptSensitive, hashPassword, hmacSensitive, normalizeCpf } from '../services/cryptoService.js';

let _db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!_db) {
    _db = initDatabase(env.dbPath);
  }
  return _db;
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}

export function runTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function initDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      tier TEXT NOT NULL CHECK (tier IN ('ADMIN', 'USUARIO')),
      nick TEXT NOT NULL UNIQUE COLLATE NOCASE,
      cpf_enc TEXT NOT NULL,
      cpf_hash TEXT NOT NULL UNIQUE,
      data_nascimento TEXT NOT NULL,
      senha_hash TEXT NOT NULL,
      ativo INTEGER NOT NULL DEFAULT 1,
      precisa_trocar_senha INTEGER NOT NULL DEFAULT 0,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS sessoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      expira_em TEXT NOT NULL,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS tipos_material (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
      estoque_minimo REAL NOT NULL DEFAULT 0,
      unidade_padrao TEXT NOT NULL DEFAULT 'UN',
      ativo INTEGER NOT NULL DEFAULT 1,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS produtos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      tipo_material TEXT DEFAULT '',
      tipo_material_id INTEGER REFERENCES tipos_material(id) ON DELETE SET NULL,
      categoria TEXT DEFAULT 'Geral',
      unidade_padrao TEXT NOT NULL DEFAULT 'UN',
      estoque_atual REAL NOT NULL DEFAULT 0,
      estoque_minimo REAL NOT NULL DEFAULT 0,
      foto_path TEXT DEFAULT '',
      ativo INTEGER NOT NULL DEFAULT 1,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS produto_codigos_barras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
      codigo TEXT NOT NULL UNIQUE,
      descricao_embalagem TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS fornecedor_produto_mapa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cnpj_fornecedor TEXT NOT NULL,
      codigo_fornecedor_xml TEXT NOT NULL,
      produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
      unidade_xml TEXT DEFAULT '',
      fator_conversao_padrao REAL NOT NULL DEFAULT 1,
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      UNIQUE(cnpj_fornecedor, codigo_fornecedor_xml)
    );

    CREATE TABLE IF NOT EXISTS entradas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tipo TEXT NOT NULL CHECK (tipo IN ('NFE', 'MANUAL')),
      status TEXT NOT NULL CHECK (status IN ('PENDENTE_CONFERENCIA', 'CONFIRMADA', 'CANCELADA')),
      chave_acesso TEXT UNIQUE,
      numero_nf TEXT DEFAULT '',
      serie_nf TEXT DEFAULT '',
      cnpj_fornecedor TEXT DEFAULT '',
      nome_fornecedor TEXT DEFAULT '',
      data_emissao TEXT DEFAULT '',
      xml_arquivo_path TEXT DEFAULT '',
      observacoes TEXT DEFAULT '',
      usuario_id INTEGER REFERENCES usuarios(id),
      conferido_em TEXT,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS entrada_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entrada_id INTEGER NOT NULL REFERENCES entradas(id) ON DELETE CASCADE,
      produto_id INTEGER REFERENCES produtos(id),
      codigo_xml TEXT DEFAULT '',
      ean_xml TEXT DEFAULT '',
      descricao_xml TEXT NOT NULL,
      unidade_xml TEXT DEFAULT 'UN',
      qtd_xml REAL NOT NULL DEFAULT 0,
      fator_conversao REAL NOT NULL DEFAULT 1,
      qtd_conferida_xml REAL NOT NULL DEFAULT 0,
      qtd_estoque_final REAL NOT NULL DEFAULT 0,
      valor_unitario_xml REAL DEFAULT 0,
      observacao_divergencia TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS postos_servico (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE,
      codigo TEXT DEFAULT '',
      endereco_setor TEXT DEFAULT '',
      responsavel TEXT DEFAULT '',
      telefone TEXT DEFAULT '',
      observacoes TEXT DEFAULT '',
      ativo INTEGER NOT NULL DEFAULT 1,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS entregas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      posto_id INTEGER NOT NULL REFERENCES postos_servico(id),
      status TEXT NOT NULL CHECK (status IN ('EM_SEPARACAO', 'PRONTO_PARA_ENTREGA', 'IMPRESSO', 'ENTREGUE', 'CANCELADA')),
      usuario_separador_id INTEGER REFERENCES usuarios(id),
      observacoes TEXT DEFAULT '',
      recebido_por TEXT DEFAULT '',
      entregue_em TEXT,
      total_impressoes INTEGER NOT NULL DEFAULT 0,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS entrega_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entrega_id INTEGER NOT NULL REFERENCES entregas(id) ON DELETE CASCADE,
      produto_id INTEGER NOT NULL REFERENCES produtos(id),
      quantidade REAL NOT NULL,
      unidade_snapshot TEXT NOT NULL DEFAULT 'UN',
      alerta_saldo_negativo INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS entrega_impressoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entrega_id INTEGER NOT NULL REFERENCES entregas(id) ON DELETE CASCADE,
      numero_impressao INTEGER NOT NULL UNIQUE,
      nome_arquivo_pdf TEXT NOT NULL,
      caminho_pdf TEXT NOT NULL,
      origem TEXT NOT NULL CHECK (origem IN ('CELULAR_PC', 'NAVEGADOR_PC')),
      usuario_id INTEGER REFERENCES usuarios(id),
      impresso_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS movimentacoes_estoque (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      produto_id INTEGER NOT NULL REFERENCES produtos(id),
      tipo TEXT NOT NULL CHECK (tipo IN (
        'ENTRADA_NFE', 'ENTRADA_MANUAL', 'REVISAO_ENTRADA',
        'SAIDA_ENTREGA', 'ESTORNO_ENTREGA', 'AJUSTE_MANUAL'
      )),
      quantidade_delta REAL NOT NULL,
      saldo_anterior REAL NOT NULL,
      saldo_posterior REAL NOT NULL,
      referencia_tipo TEXT DEFAULT '',
      referencia_id INTEGER,
      motivo TEXT DEFAULT '',
      usuario_id INTEGER REFERENCES usuarios(id),
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS configuracoes (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auditoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario_id INTEGER REFERENCES usuarios(id),
      acao TEXT NOT NULL,
      entidade TEXT NOT NULL,
      entidade_id INTEGER,
      detalhes_json TEXT DEFAULT '{}',
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS importacoes_entregas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome_arquivo TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PENDENTE', 'CONFIRMADA', 'CANCELADA')) DEFAULT 'PENDENTE',
      baixar_estoque INTEGER NOT NULL DEFAULT 0,
      observacoes TEXT DEFAULT '',
      usuario_id INTEGER REFERENCES usuarios(id),
      confirmado_em TEXT,
      criado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS importacao_entrega_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      importacao_id INTEGER NOT NULL REFERENCES importacoes_entregas(id) ON DELETE CASCADE,
      linha_origem INTEGER DEFAULT 0,
      pedido_ref TEXT DEFAULT '',
      data_entrega TEXT NOT NULL,
      status_entrega TEXT NOT NULL DEFAULT 'ENTREGUE',
      posto_nome TEXT NOT NULL,
      produto_nome TEXT NOT NULL,
      unidade TEXT NOT NULL DEFAULT 'UN',
      quantidade REAL NOT NULL,
      separador_nome TEXT DEFAULT '',
      recebido_por TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_prod_barcodes_codigo ON produto_codigos_barras(codigo);
    CREATE INDEX IF NOT EXISTS idx_entradas_chave ON entradas(chave_acesso);
    CREATE INDEX IF NOT EXISTS idx_entregas_posto_data ON entregas(posto_id, criado_em);
    CREATE INDEX IF NOT EXISTS idx_mov_produto_data ON movimentacoes_estoque(produto_id, criado_em);
    CREATE INDEX IF NOT EXISTS idx_imp_entregas_status ON importacoes_entregas(status, criado_em);
  `);

  // Migrações aditivas seguras (sem perda de dados em bancos já existentes)
  const hasColumn = (table: string, col: string): boolean => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === col);
  };

  const pendingMigrations: Array<{ table: string; col: string; ddl: string }> = [
    {
      table: 'entradas',
      col: 'modo_atualizacao',
      ddl: "ALTER TABLE entradas ADD COLUMN modo_atualizacao TEXT NOT NULL DEFAULT 'SOMA'",
    },
    {
      table: 'entradas',
      col: 'client_uuid',
      ddl: 'ALTER TABLE entradas ADD COLUMN client_uuid TEXT',
    },
    {
      table: 'entregas',
      col: 'client_uuid',
      ddl: 'ALTER TABLE entregas ADD COLUMN client_uuid TEXT',
    },
  ].filter((m) => !hasColumn(m.table, m.col));

  // Migração segura: renomear produtos.descricao -> produtos.tipo_material e vincular tipos_material
  const hasProdDescricao = hasColumn('produtos', 'descricao');
  const hasProdTipoMaterial = hasColumn('produtos', 'tipo_material');
  const hasProdTipoMaterialId = hasColumn('produtos', 'tipo_material_id');
  if (hasProdDescricao && !hasProdTipoMaterial) {
    pendingMigrations.push({
      table: 'produtos',
      col: 'tipo_material',
      ddl: 'ALTER TABLE produtos RENAME COLUMN descricao TO tipo_material',
    });
  } else if (!hasProdDescricao && !hasProdTipoMaterial) {
    pendingMigrations.push({
      table: 'produtos',
      col: 'tipo_material',
      ddl: "ALTER TABLE produtos ADD COLUMN tipo_material TEXT DEFAULT ''",
    });
  }
  if (!hasProdTipoMaterialId) {
    pendingMigrations.push({
      table: 'produtos',
      col: 'tipo_material_id',
      ddl: 'ALTER TABLE produtos ADD COLUMN tipo_material_id INTEGER REFERENCES tipos_material(id) ON DELETE SET NULL',
    });
  }

  if (pendingMigrations.length > 0) {
    // Backup automático de segurança antes de aplicar migração em banco já populado
    try {
      const existingUsers = db.prepare('SELECT COUNT(*) as c FROM usuarios').get() as { c: number };
      if (existingUsers.c > 0 && dbPath !== ':memory:') {
        fs.mkdirSync(env.backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const target = path.join(env.backupDir, `pre-migration-${stamp}.db`);
        const escaped = target.replace(/'/g, "''");
        db.exec(`VACUUM INTO '${escaped}'`);
      }
    } catch (err) {
      console.warn('[DB Migration] Aviso ao gerar backup pré-migração:', err);
    }

    for (const m of pendingMigrations) {
      db.exec(m.ddl);
    }
  }

  // Vincular automaticamente valores distintos já existentes em produtos.tipo_material à tabela tipos_material
  const unlinkedTipos = db
    .prepare(`
      SELECT TRIM(tipo_material) as nome, MAX(unidade_padrao) as unidade_padrao
      FROM produtos
      WHERE TRIM(COALESCE(tipo_material, '')) != '' AND tipo_material_id IS NULL
      GROUP BY LOWER(TRIM(tipo_material))
    `)
    .all() as Array<{ nome: string; unidade_padrao: string }>;

  if (unlinkedTipos.length > 0) {
    const insertTipo = db.prepare(
      'INSERT OR IGNORE INTO tipos_material (nome, estoque_minimo, unidade_padrao, ativo) VALUES (?, 0, ?, 1)'
    );
    for (const t of unlinkedTipos) {
      insertTipo.run(t.nome, t.unidade_padrao || 'UN');
    }
    db.exec(`
      UPDATE produtos
      SET tipo_material = TRIM(tipo_material),
          tipo_material_id = (
            SELECT id FROM tipos_material WHERE nome = TRIM(produtos.tipo_material) COLLATE NOCASE LIMIT 1
          )
      WHERE TRIM(COALESCE(tipo_material, '')) != '' AND tipo_material_id IS NULL
    `);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_produtos_tipo_material_id ON produtos(tipo_material_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_entradas_client_uuid
      ON entradas(client_uuid) WHERE client_uuid IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_entregas_client_uuid
      ON entregas(client_uuid) WHERE client_uuid IS NOT NULL;
  `);

  // Seed default Admin user if none exists (parametrizável via .env)
  const userCount = db.prepare('SELECT COUNT(*) as c FROM usuarios').get() as { c: number };
  if (userCount.c === 0) {
    const initialNick = (process.env.INITIAL_ADMIN_NICK || 'admin').trim();
    const initialPassword = (process.env.INITIAL_ADMIN_PASSWORD || 'admin123').trim();
    const initialDob = (process.env.INITIAL_ADMIN_DOB || '1990-01-01').trim();
    const cpf = normalizeCpf(process.env.INITIAL_ADMIN_CPF || '00000000000');
    db.prepare(`
      INSERT INTO usuarios (nome, tier, nick, cpf_enc, cpf_hash, data_nascimento, senha_hash, ativo)
      VALUES (?, 'ADMIN', ?, ?, ?, ?, ?, 1)
    `).run(
      'Administrador',
      initialNick,
      encryptSensitive(cpf),
      hmacSensitive(cpf),
      initialDob,
      hashPassword(initialPassword)
    );
  }

  // Seed default settings
  const defaultSettings: Record<string, string> = {
    empresa_nome: 'Almoxarifado — Materiais de Limpeza',
    empresa_subtitulo: 'Controle de Estoque e Entregas',
    impressora_padrao: env.defaultPrinter,
    pasta_xml: env.xmlWatchDir,
    pasta_pdf: env.pdfOutputDir,
    logo_path: '',
  };
  const upsertSetting = db.prepare(
    'INSERT OR IGNORE INTO configuracoes (chave, valor) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(defaultSettings)) {
    upsertSetting.run(k, v);
  }

  return db;
}

export function createDatabaseBackup(): string {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const target = path.join(env.backupDir, `almoxarifado-${stamp}.db`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  const escaped = target.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  return target;
}

export function logAudit(
  usuarioId: number | null,
  acao: string,
  entidade: string,
  entidadeId: number | null,
  detalhes: Record<string, unknown> = {}
): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO auditoria (usuario_id, acao, entidade, entidade_id, detalhes_json) VALUES (?, ?, ?, ?, ?)'
  ).run(usuarioId, acao, entidade, entidadeId, JSON.stringify(detalhes));
}
