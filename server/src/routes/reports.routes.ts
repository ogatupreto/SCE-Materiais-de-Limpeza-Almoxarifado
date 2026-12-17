import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { buildExcelBuffer } from '../services/excelReportService.js';
import { streamEntregasXlsx } from '../services/excelImportService.js';
import {
  cleanupTempFiles,
  createDiskUploadSingle,
  initNdjsonStream,
  MAX_IMPORT_STREAM_BYTES,
  writeNdjsonEvent,
} from '../services/importStreamService.js';
import { findDuplicateOrSimilar, normalizeName } from '../services/nameSimilarity.js';

const router = Router();
router.use(requireAuth);

const uploadXlsx = createDiskUploadSingle('arquivo', MAX_IMPORT_STREAM_BYTES, ['.xlsx']);

function resolveDateRange(query: Record<string, unknown>): { inicio: string; fim: string; label: string } {
  const preset = String(query.preset || '');
  const now = new Date();
  const toIso = (d: Date) => d.toISOString().slice(0, 10);

  if (preset === '3m') {
    const start = new Date(now);
    start.setMonth(start.getMonth() - 3);
    return { inicio: toIso(start), fim: toIso(now), label: 'Últimos 3 meses' };
  }
  if (preset === '6m') {
    const start = new Date(now);
    start.setMonth(start.getMonth() - 6);
    return { inicio: toIso(start), fim: toIso(now), label: 'Últimos 6 meses' };
  }
  if (preset === '1y') {
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 1);
    return { inicio: toIso(start), fim: toIso(now), label: 'Último ano (12 meses)' };
  }
  if (preset === 'mes' && typeof query.mes === 'string' && /^\d{4}-\d{2}$/.test(query.mes)) {
    const [y, m] = query.mes.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      inicio: `${query.mes}-01`,
      fim: `${query.mes}-${String(lastDay).padStart(2, '0')}`,
      label: `Mês ${query.mes}`,
    };
  }

  const inicio = typeof query.inicio === 'string' && query.inicio ? query.inicio : '2000-01-01';
  const fim = typeof query.fim === 'string' && query.fim ? query.fim : toIso(now);
  return { inicio, fim, label: `Período ${inicio} a ${fim}` };
}

function queryEntregasReport(query: Record<string, unknown>) {
  const db = getDb();
  const { inicio, fim, label } = resolveDateRange(query);
  const postoId = query.posto_id ? Number(query.posto_id) : 0;
  const produtoId = query.produto_id ? Number(query.produto_id) : 0;
  const status = typeof query.status === 'string' ? query.status : '';

  let sql = `
    SELECT
      e.id as entrega_id,
      date(e.criado_em) as data_entrega,
      e.status,
      ps.nome as posto_nome,
      pr.id as produto_id,
      pr.nome as produto_nome,
      ei.unidade_snapshot as unidade,
      ei.quantidade,
      u.nome as separador_nome,
      e.recebido_por
    FROM entrega_itens ei
    JOIN entregas e ON e.id = ei.entrega_id
    JOIN postos_servico ps ON ps.id = e.posto_id
    JOIN produtos pr ON pr.id = ei.produto_id
    LEFT JOIN usuarios u ON u.id = e.usuario_separador_id
    WHERE e.status != 'CANCELADA'
      AND date(e.criado_em) >= date(?)
      AND date(e.criado_em) <= date(?)
  `;
  const params: (string | number)[] = [inicio, fim];

  if (postoId > 0) {
    sql += ' AND e.posto_id = ?';
    params.push(postoId);
  }
  if (produtoId > 0) {
    sql += ' AND ei.produto_id = ?';
    params.push(produtoId);
  }
  if (status && status !== 'ALL') {
    sql += ' AND e.status = ?';
    params.push(status);
  }
  sql += ' ORDER BY e.criado_em DESC, ps.nome ASC, pr.nome ASC';

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  return { rows, inicio, fim, label };
}

router.get('/dashboard', (_req, res) => {
  const db = getDb();
  const totalProdutos = (db.prepare('SELECT COUNT(*) as c FROM produtos WHERE ativo = 1').get() as { c: number }).c;

  // Alertas consolidados por Tipo de Material (soma dos produtos ativos do tipo < estoque_minimo do tipo)
  const alertasTipos = db
    .prepare(`
      SELECT
        t.id,
        t.nome,
        t.unidade_padrao,
        t.estoque_minimo,
        COUNT(CASE WHEN p.ativo = 1 THEN 1 END) AS total_produtos,
        COALESCE(SUM(CASE WHEN p.ativo = 1 THEN p.estoque_atual ELSE 0 END), 0) AS estoque_atual
      FROM tipos_material t
      LEFT JOIN produtos p ON p.tipo_material_id = t.id AND p.ativo = 1
      WHERE t.ativo = 1 AND t.estoque_minimo > 0
      GROUP BY t.id
      HAVING COALESCE(SUM(CASE WHEN p.ativo = 1 THEN p.estoque_atual ELSE 0 END), 0) < t.estoque_minimo
      ORDER BY estoque_atual ASC
    `)
    .all() as Array<{
      id: number;
      nome: string;
      unidade_padrao: string;
      estoque_minimo: number;
      total_produtos: number;
      estoque_atual: number;
    }>;

  // Produtos sem tipo com mínimo configurado (ou tipo inativo / mínimo 0) abaixo do mínimo individual
  const abaixoMinimoIndividuais = (
    db
      .prepare(`
        SELECT COUNT(*) as c
        FROM produtos p
        LEFT JOIN tipos_material t ON t.id = p.tipo_material_id AND t.ativo = 1
        WHERE p.ativo = 1
          AND COALESCE(t.estoque_minimo, 0) <= 0
          AND p.estoque_minimo > 0
          AND p.estoque_atual < p.estoque_minimo
      `)
      .get() as { c: number }
  ).c;

  const abaixoMinimo = alertasTipos.length + abaixoMinimoIndividuais;

  const saldoNegativo = (
    db.prepare('SELECT COUNT(*) as c FROM produtos WHERE ativo = 1 AND estoque_atual < 0').get() as { c: number }
  ).c;
  const nfsPendentes = (
    db.prepare("SELECT COUNT(*) as c FROM entradas WHERE status = 'PENDENTE_CONFERENCIA'").get() as { c: number }
  ).c;
  const entregasProntas = (
    db.prepare("SELECT COUNT(*) as c FROM entregas WHERE status = 'PRONTO_PARA_ENTREGA'").get() as { c: number }
  ).c;

  const alertasIndividuais = db
    .prepare(`
      SELECT p.id, p.nome, p.unidade_padrao, p.estoque_atual, p.estoque_minimo, p.foto_path
      FROM produtos p
      LEFT JOIN tipos_material t ON t.id = p.tipo_material_id AND t.ativo = 1
      WHERE p.ativo = 1
        AND (
          p.estoque_atual < 0
          OR (
            COALESCE(t.estoque_minimo, 0) <= 0
            AND p.estoque_minimo > 0
            AND p.estoque_atual < p.estoque_minimo
          )
        )
      ORDER BY p.estoque_atual ASC
      LIMIT 15
    `)
    .all() as Array<{
      id: number;
      nome: string;
      unidade_padrao: string;
      estoque_atual: number;
      estoque_minimo: number;
      foto_path: string;
    }>;

  const alertasProdutos = [
    ...alertasTipos.map((t) => ({
      id: t.id,
      tipo_alerta: 'TIPO' as const,
      nome: t.nome,
      unidade_padrao: t.unidade_padrao,
      estoque_atual: Number(t.estoque_atual),
      estoque_minimo: Number(t.estoque_minimo),
      total_produtos: Number(t.total_produtos),
      foto_path: '',
    })),
    ...alertasIndividuais.map((p) => ({
      ...p,
      tipo_alerta: 'PRODUTO' as const,
      total_produtos: 1,
    })),
  ].slice(0, 20);

  res.json({
    totalProdutos,
    abaixoMinimo,
    saldoNegativo,
    nfsPendentes,
    entregasProntas,
    alertasTipos,
    alertasProdutos,
  });
});

router.get('/entregas', (req, res) => {
  const result = queryEntregasReport(req.query as Record<string, unknown>);
  res.json(result);
});

router.get('/entregas/xlsx', async (req, res) => {
  const { rows, label } = queryEntregasReport(req.query as Record<string, unknown>);
  const buf = await buildExcelBuffer({
    sheetName: 'Entregas',
    title: 'Relatório de Materiais Entregues',
    subtitle: `${label} — Gerado em ${new Date().toLocaleString('pt-BR')}`,
    columns: [
      { header: 'Pedido #', key: 'entrega_id', width: 12 },
      { header: 'Data', key: 'data_entrega', width: 14 },
      { header: 'Status', key: 'status', width: 22 },
      { header: 'Posto de Serviço', key: 'posto_nome', width: 28 },
      { header: 'Material', key: 'produto_nome', width: 36 },
      { header: 'Unidade', key: 'unidade', width: 10 },
      { header: 'Quantidade', key: 'quantidade', width: 14 },
      { header: 'Separador', key: 'separador_nome', width: 22 },
      { header: 'Recebido por', key: 'recebido_por', width: 22 },
    ],
    rows,
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="relatorio-entregas.xlsx"');
  res.send(buf);
});

router.get('/estoque', (req, res) => {
  const db = getDb();
  const filtro = String(req.query.filtro || 'ALL');
  let sql = 'SELECT id, nome, categoria, unidade_padrao, estoque_atual, estoque_minimo, foto_path FROM produtos WHERE ativo = 1';
  if (filtro === 'MINIMO') {
    sql += ' AND estoque_minimo > 0 AND estoque_atual <= estoque_minimo';
  } else if (filtro === 'NEGATIVO') {
    sql += ' AND estoque_atual < 0';
  }
  sql += ' ORDER BY nome ASC';
  res.json(db.prepare(sql).all());
});

router.get('/estoque/xlsx', async (req, res) => {
  const db = getDb();
  const filtro = String(req.query.filtro || 'ALL');
  let sql = 'SELECT id, nome, categoria, unidade_padrao, estoque_atual, estoque_minimo FROM produtos WHERE ativo = 1';
  if (filtro === 'MINIMO') sql += ' AND estoque_minimo > 0 AND estoque_atual <= estoque_minimo';
  if (filtro === 'NEGATIVO') sql += ' AND estoque_atual < 0';
  sql += ' ORDER BY nome ASC';
  const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;

  const buf = await buildExcelBuffer({
    sheetName: 'Posicao Estoque',
    title: 'Relatório de Posição Atual de Estoque',
    subtitle: `Filtro: ${filtro} — Gerado em ${new Date().toLocaleString('pt-BR')}`,
    columns: [
      { header: 'Cód.', key: 'id', width: 10 },
      { header: 'Material', key: 'nome', width: 38 },
      { header: 'Categoria', key: 'categoria', width: 18 },
      { header: 'Unidade', key: 'unidade_padrao', width: 12 },
      { header: 'Estoque Atual', key: 'estoque_atual', width: 16 },
      { header: 'Estoque Mínimo', key: 'estoque_minimo', width: 16 },
    ],
    rows,
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="relatorio-estoque.xlsx"');
  res.send(buf);
});

router.get('/kardex', (req, res) => {
  const db = getDb();
  const produtoId = req.query.produto_id ? Number(req.query.produto_id) : 0;
  let sql = `
    SELECT m.*, p.nome as produto_nome, p.unidade_padrao as unidade, u.nome as usuario_nome
    FROM movimentacoes_estoque m
    JOIN produtos p ON p.id = m.produto_id
    LEFT JOIN usuarios u ON u.id = m.usuario_id
    WHERE 1=1
  `;
  const params: number[] = [];
  if (produtoId > 0) {
    sql += ' AND m.produto_id = ?';
    params.push(produtoId);
  }
  sql += ' ORDER BY m.id DESC LIMIT 300';
  res.json(db.prepare(sql).all(...params));
});

router.get('/kardex/xlsx', async (req, res) => {
  const db = getDb();
  const produtoId = req.query.produto_id ? Number(req.query.produto_id) : 0;
  let sql = `
    SELECT m.criado_em, m.tipo, p.nome as produto_nome, p.unidade_padrao as unidade,
           m.quantidade_delta, m.saldo_anterior, m.saldo_posterior, m.motivo, u.nome as usuario_nome
    FROM movimentacoes_estoque m
    JOIN produtos p ON p.id = m.produto_id
    LEFT JOIN usuarios u ON u.id = m.usuario_id
    WHERE 1=1
  `;
  const params: number[] = [];
  if (produtoId > 0) {
    sql += ' AND m.produto_id = ?';
    params.push(produtoId);
  }
  sql += ' ORDER BY m.id DESC LIMIT 500';
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

  const buf = await buildExcelBuffer({
    sheetName: 'Kardex',
    title: 'Extrato de Movimentações de Estoque (Kardex)',
    subtitle: `Gerado em ${new Date().toLocaleString('pt-BR')}`,
    columns: [
      { header: 'Data/Hora', key: 'criado_em', width: 20 },
      { header: 'Tipo', key: 'tipo', width: 20 },
      { header: 'Material', key: 'produto_nome', width: 34 },
      { header: 'UN', key: 'unidade', width: 8 },
      { header: 'Movimento', key: 'quantidade_delta', width: 14 },
      { header: 'Saldo Ant.', key: 'saldo_anterior', width: 14 },
      { header: 'Saldo Pós', key: 'saldo_posterior', width: 14 },
      { header: 'Motivo', key: 'motivo', width: 32 },
      { header: 'Usuário', key: 'usuario_nome', width: 20 },
    ],
    rows,
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="relatorio-kardex.xlsx"');
  res.send(buf);
});

// =========================================================================
// IMPORTAÇÃO DE ITENS ENTREGUES VIA XLSX (Admin) — Rascunho Pendente -> Baixa
// =========================================================================

const importItemSchema = z.object({
  id: z.number().optional(),
  linha_origem: z.coerce.number().optional().default(0),
  pedido_ref: z.string().optional().default(''),
  data_entrega: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato YYYY-MM-DD.'),
  status_entrega: z
    .enum(['EM_SEPARACAO', 'PRONTO_PARA_ENTREGA', 'IMPRESSO', 'ENTREGUE'])
    .optional()
    .default('ENTREGUE'),
  posto_nome: z.string().trim().min(1, 'Informe o nome do Posto de Serviço.'),
  produto_nome: z.string().trim().min(1, 'Informe o nome do Material.'),
  unidade: z.string().trim().min(1).optional().default('UN'),
  quantidade: z.coerce.number().positive('Quantidade deve ser maior que zero.'),
  separador_nome: z.string().optional().default(''),
  recebido_por: z.string().optional().default(''),
});

const updateImportSchema = z.object({
  baixar_estoque: z.boolean().optional(),
  observacoes: z.string().optional(),
  itens: z.array(importItemSchema).min(1, 'A importação deve conter ao menos um item.'),
});

function getImportacaoCompleta(id: number) {
  const db = getDb();
  const imp = db
    .prepare(`
      SELECT i.*, u.nome as usuario_nome
      FROM importacoes_entregas i
      LEFT JOIN usuarios u ON u.id = i.usuario_id
      WHERE i.id = ?
    `)
    .get(id) as Record<string, unknown> | undefined;
  if (!imp) return null;

  const itensRaw = db
    .prepare('SELECT * FROM importacao_entrega_itens WHERE importacao_id = ? ORDER BY id ASC')
    .all(id) as Array<Record<string, unknown>>;

  const existingPostos = db
    .prepare('SELECT id, nome FROM postos_servico')
    .all() as Array<{ id: number; nome: string }>;
  const existingProds = db
    .prepare('SELECT id, nome FROM produtos')
    .all() as Array<{ id: number; nome: string }>;

  const prodNormSet = new Set(existingProds.map((p) => normalizeName(p.nome)));

  const itens = itensRaw.map((row) => {
    const postoNome = String(row.posto_nome || '');
    const prodNome = String(row.produto_nome || '');
    const { exactDuplicate, similar } = findDuplicateOrSimilar(postoNome, existingPostos);
    return {
      ...row,
      posto_novo: !exactDuplicate,
      posto_similares: exactDuplicate ? [] : similar.map((s) => s.nome),
      produto_novo: !prodNormSet.has(normalizeName(prodNome)),
    };
  });

  return {
    ...imp,
    baixar_estoque: Boolean(imp.baixar_estoque),
    itens,
  };
}

router.get('/entregas/importacoes', requireAdmin, (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT i.*, u.nome as usuario_nome,
             (SELECT COUNT(*) FROM importacao_entrega_itens it WHERE it.importacao_id = i.id) as total_itens
      FROM importacoes_entregas i
      LEFT JOIN usuarios u ON u.id = i.usuario_id
      ORDER BY CASE WHEN i.status = 'PENDENTE' THEN 0 ELSE 1 END, i.atualizado_em DESC
      LIMIT 50
    `)
    .all() as Array<Record<string, unknown>>;

  res.json(rows.map((r) => ({ ...r, baixar_estoque: Boolean(r.baixar_estoque) })));
});

router.get('/entregas/importacoes/:id', requireAdmin, (req, res) => {
  const data = getImportacaoCompleta(Number(req.params.id));
  if (!data) {
    res.status(404).json({ error: 'Importação não encontrada.' });
    return;
  }
  res.json(data);
});

router.post('/entregas/importacoes/upload', requireAdmin, uploadXlsx, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Envie um arquivo .xlsx no molde do relatório exportado (máximo 60 MB).' });
    return;
  }

  const filePath = req.file.path;
  try {
    const allAvisos: string[] = [];
    let impId = 0;
    let totalItens = 0;

    const db = getDb();
    const info = db
      .prepare(`
        INSERT INTO importacoes_entregas (nome_arquivo, status, baixar_estoque, usuario_id)
        VALUES (?, 'PENDENTE', 0, ?)
      `)
      .run(req.file.originalname, req.user!.id);
    impId = Number(info.lastInsertRowid);

    try {
      await streamEntregasXlsx(filePath, (batch, avisos) => {
        allAvisos.push(...avisos);
        runTransaction((tx) => {
          const insertItem = tx.prepare(`
            INSERT INTO importacao_entrega_itens (
              importacao_id, linha_origem, pedido_ref, data_entrega, status_entrega,
              posto_nome, produto_nome, unidade, quantidade, separador_nome, recebido_por
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const it of batch) {
            insertItem.run(
              impId,
              it.linha_origem,
              it.pedido_ref,
              it.data_entrega,
              it.status_entrega,
              it.posto_nome,
              it.produto_nome,
              it.unidade,
              it.quantidade,
              it.separador_nome,
              it.recebido_por
            );
            totalItens += 1;
          }
        });
      });

      if (totalItens === 0) {
        throw new Error('Nenhuma linha de item encontrada na planilha abaixo do cabeçalho.');
      }
    } catch (innerErr) {
      db.prepare('DELETE FROM importacoes_entregas WHERE id = ?').run(impId);
      throw innerErr;
    }

    logAudit(req.user!.id, 'UPLOAD_IMPORTACAO_XLSX', 'importacoes_entregas', impId, {
      arquivo: req.file.originalname,
      total_itens: totalItens,
    });

    res.status(201).json({ ok: true, id: impId, avisos: allAvisos, importacao: getImportacaoCompleta(impId) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao ler planilha XLSX.' });
  } finally {
    cleanupTempFiles([filePath]);
  }
});

// Upload em Stream NDJSON (≤ 60 MB) enviando itens gradualmente para o modal de revisão
router.post('/entregas/importacoes/upload-stream', requireAdmin, uploadXlsx, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Envie um arquivo .xlsx no molde do relatório exportado (máximo 60 MB).' });
    return;
  }

  const filePath = req.file.path;
  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  const db = getDb();
  let impId = 0;
  let totalItens = 0;

  try {
    const existingPostos = db
      .prepare('SELECT id, nome FROM postos_servico')
      .all() as Array<{ id: number; nome: string }>;
    const existingProds = db
      .prepare('SELECT id, nome FROM produtos')
      .all() as Array<{ id: number; nome: string }>;
    const prodNormSet = new Set(existingProds.map((p) => normalizeName(p.nome)));

    const info = db
      .prepare(`
        INSERT INTO importacoes_entregas (nome_arquivo, status, baixar_estoque, usuario_id)
        VALUES (?, 'PENDENTE', 0, ?)
      `)
      .run(req.file.originalname, req.user!.id);
    impId = Number(info.lastInsertRowid);

    writeNdjsonEvent(res, {
      type: 'start',
      id: impId,
      nome_arquivo: req.file.originalname,
      tamanho_bytes: req.file.size,
    });

    await streamEntregasXlsx(
      filePath,
      (batch, avisos, processed) => {
        const enriched = runTransaction((tx) => {
          const insertItem = tx.prepare(`
            INSERT INTO importacao_entrega_itens (
              importacao_id, linha_origem, pedido_ref, data_entrega, status_entrega,
              posto_nome, produto_nome, unidade, quantidade, separador_nome, recebido_por
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          return batch.map((it) => {
            const ins = insertItem.run(
              impId,
              it.linha_origem,
              it.pedido_ref,
              it.data_entrega,
              it.status_entrega,
              it.posto_nome,
              it.produto_nome,
              it.unidade,
              it.quantidade,
              it.separador_nome,
              it.recebido_por
            );
            totalItens += 1;
            const { exactDuplicate, similar } = findDuplicateOrSimilar(it.posto_nome, existingPostos);
            return {
              id: Number(ins.lastInsertRowid),
              ...it,
              posto_novo: !exactDuplicate,
              posto_similares: exactDuplicate ? [] : similar.map((s) => s.nome),
              produto_novo: !prodNormSet.has(normalizeName(it.produto_nome)),
            };
          });
        });

        writeNdjsonEvent(res, {
          type: 'batch',
          id: impId,
          processed,
          avisos,
          itens: enriched,
        });
      },
      { shouldAbort: () => aborted }
    );

    if (totalItens === 0) {
      throw new Error('Nenhuma linha de item encontrada na planilha abaixo do cabeçalho.');
    }

    logAudit(req.user!.id, 'UPLOAD_IMPORTACAO_XLSX', 'importacoes_entregas', impId, {
      arquivo: req.file.originalname,
      total_itens: totalItens,
    });

    if (!aborted) {
      writeNdjsonEvent(res, { type: 'done', id: impId, total_itens: totalItens });
    }
  } catch (err: unknown) {
    if (impId && totalItens === 0) {
      try {
        db.prepare('DELETE FROM importacoes_entregas WHERE id = ?').run(impId);
      } catch {
        // ignore
      }
    }
    writeNdjsonEvent(res, {
      type: 'error',
      error: err instanceof Error ? err.message : 'Erro ao ler planilha XLSX em stream.',
    });
  } finally {
    cleanupTempFiles([filePath]);
    if (!res.writableEnded) res.end();
  }
});

// Salvar Rascunho (permite editar item a item e continuar depois)
router.put('/entregas/importacoes/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = updateImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const existing = db.prepare('SELECT id, status FROM importacoes_entregas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!existing) throw new Error('NOT_FOUND');
      if (existing.status !== 'PENDENTE') throw new Error('NOT_PENDING');

      db.prepare(`
        UPDATE importacoes_entregas
        SET baixar_estoque = COALESCE(?, baixar_estoque),
            observacoes = COALESCE(?, observacoes),
            atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        parsed.data.baixar_estoque === undefined ? null : parsed.data.baixar_estoque ? 1 : 0,
        parsed.data.observacoes ?? null,
        id
      );

      db.prepare('DELETE FROM importacao_entrega_itens WHERE importacao_id = ?').run(id);
      const insertItem = db.prepare(`
        INSERT INTO importacao_entrega_itens (
          importacao_id, linha_origem, pedido_ref, data_entrega, status_entrega,
          posto_nome, produto_nome, unidade, quantidade, separador_nome, recebido_por
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const it of parsed.data.itens) {
        insertItem.run(
          id,
          it.linha_origem,
          it.pedido_ref,
          it.data_entrega,
          it.status_entrega,
          it.posto_nome,
          it.produto_nome,
          it.unidade.toUpperCase(),
          it.quantidade,
          it.separador_nome,
          it.recebido_por
        );
      }
    });

    res.json({ ok: true, importacao: getImportacaoCompleta(id) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Importação não encontrada.' });
      return;
    }
    if (msg === 'NOT_PENDING') {
      res.status(400).json({ error: 'Apenas importações pendentes podem ser editadas.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro ao salvar rascunho.' });
  }
});

// Salvar Baixa / Confirmar Importação
router.post('/entregas/importacoes/:id/confirmar', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const overrideBaixar = typeof req.body?.baixar_estoque === 'boolean' ? req.body.baixar_estoque : undefined;

  try {
    const summary = runTransaction((db) => {
      const imp = db.prepare('SELECT * FROM importacoes_entregas WHERE id = ?').get(id) as
        | { id: number; status: string; baixar_estoque: number; nome_arquivo: string; observacoes: string }
        | undefined;
      if (!imp) throw new Error('NOT_FOUND');
      if (imp.status !== 'PENDENTE') throw new Error('NOT_PENDING');

      const itens = db
        .prepare('SELECT * FROM importacao_entrega_itens WHERE importacao_id = ? ORDER BY id ASC')
        .all(id) as Array<{
        pedido_ref: string;
        data_entrega: string;
        status_entrega: string;
        posto_nome: string;
        produto_nome: string;
        unidade: string;
        quantidade: number;
        separador_nome: string;
        recebido_por: string;
      }>;

      if (itens.length === 0) throw new Error('Importação sem itens.');

      const baixarEstoque = overrideBaixar !== undefined ? overrideBaixar : Boolean(imp.baixar_estoque);

      // Carrega mapas case/accent-insensitive de postos e produtos
      const postosMap = new Map<string, number>();
      for (const p of db.prepare('SELECT id, nome FROM postos_servico').all() as Array<{ id: number; nome: string }>) {
        postosMap.set(normalizeName(p.nome), p.id);
      }

      const prodsMap = new Map<string, { id: number; unidade_padrao: string; estoque_atual: number }>();
      for (const pr of db
        .prepare('SELECT id, nome, unidade_padrao, estoque_atual FROM produtos')
        .all() as Array<{ id: number; nome: string; unidade_padrao: string; estoque_atual: number }>) {
        prodsMap.set(normalizeName(pr.nome), {
          id: pr.id,
          unidade_padrao: pr.unidade_padrao,
          estoque_atual: pr.estoque_atual,
        });
      }

      let postosCriados = 0;
      let produtosCriados = 0;

      // Agrupa itens por (pedido_ref || data+posto)
      const groups = new Map<
        string,
        {
          posto_id: number;
          data_entrega: string;
          status: string;
          recebido_por: string;
          itens: Array<{ produto_id: number; quantidade: number; unidade: string }>;
        }
      >();

      for (const it of itens) {
        const postoKey = normalizeName(it.posto_nome);
        let postoId = postosMap.get(postoKey);
        if (!postoId) {
          const pInfo = db
            .prepare('INSERT INTO postos_servico (nome, ativo) VALUES (?, 1)')
            .run(it.posto_nome.trim());
          postoId = Number(pInfo.lastInsertRowid);
          postosMap.set(postoKey, postoId);
          postosCriados += 1;
        }

        const prodKey = normalizeName(it.produto_nome);
        let prod = prodsMap.get(prodKey);
        if (!prod) {
          const unit = (it.unidade || 'UN').toUpperCase();
          const prInfo = db
            .prepare('INSERT INTO produtos (nome, unidade_padrao, estoque_atual, ativo) VALUES (?, ?, 0, 1)')
            .run(it.produto_nome.trim(), unit);
          prod = { id: Number(prInfo.lastInsertRowid), unidade_padrao: unit, estoque_atual: 0 };
          prodsMap.set(prodKey, prod);
          produtosCriados += 1;
        }

        const groupKey = it.pedido_ref.trim()
          ? `REF:${it.pedido_ref.trim()}|P:${postoId}|D:${it.data_entrega}`
          : `AUTO:P:${postoId}|D:${it.data_entrega}`;

        let group = groups.get(groupKey);
        if (!group) {
          group = {
            posto_id: postoId,
            data_entrega: it.data_entrega,
            status: it.status_entrega || 'ENTREGUE',
            recebido_por: it.recebido_por || '',
            itens: [],
          };
          groups.set(groupKey, group);
        }
        group.itens.push({
          produto_id: prod.id,
          quantidade: it.quantidade,
          unidade: (it.unidade || prod.unidade_padrao || 'UN').toUpperCase(),
        });
      }

      let entregasCriadas = 0;
      for (const grp of groups.values()) {
        const createdAt = `${grp.data_entrega} 12:00:00`;
        const eInfo = db
          .prepare(`
            INSERT INTO entregas (posto_id, status, usuario_separador_id, observacoes, recebido_por, entregue_em, criado_em, atualizado_em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            grp.posto_id,
            grp.status,
            req.user!.id,
            `Importado via XLSX (${imp.nome_arquivo})${imp.observacoes ? ` — ${imp.observacoes}` : ''}`,
            grp.recebido_por,
            grp.status === 'ENTREGUE' ? createdAt : null,
            createdAt,
            createdAt
          );

        const entregaId = Number(eInfo.lastInsertRowid);
        entregasCriadas += 1;

        for (const gi of grp.itens) {
          const currProd = db
            .prepare('SELECT estoque_atual FROM produtos WHERE id = ?')
            .get(gi.produto_id) as { estoque_atual: number };
          const novoSaldo = baixarEstoque
            ? Number((currProd.estoque_atual - gi.quantidade).toFixed(4))
            : currProd.estoque_atual;
          const alertaNeg = baixarEstoque && novoSaldo < 0 ? 1 : 0;

          db.prepare(`
            INSERT INTO entrega_itens (entrega_id, produto_id, quantidade, unidade_snapshot, alerta_saldo_negativo)
            VALUES (?, ?, ?, ?, ?)
          `).run(entregaId, gi.produto_id, gi.quantidade, gi.unidade, alertaNeg);

          if (baixarEstoque) {
            db.prepare(
              "UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?"
            ).run(novoSaldo, gi.produto_id);
            db.prepare(`
              INSERT INTO movimentacoes_estoque
                (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
              VALUES (?, 'SAIDA_ENTREGA', ?, ?, ?, 'ENTREGA', ?, ?, ?)
            `).run(
              gi.produto_id,
              -gi.quantidade,
              currProd.estoque_atual,
              novoSaldo,
              entregaId,
              `Importação XLSX #${id} (${imp.nome_arquivo})`,
              req.user!.id
            );
          }
        }
      }

      db.prepare(`
        UPDATE importacoes_entregas
        SET status = 'CONFIRMADA', baixar_estoque = ?, confirmado_em = datetime('now', 'localtime'),
            atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(baixarEstoque ? 1 : 0, id);

      return {
        entregas_criadas: entregasCriadas,
        itens_importados: itens.length,
        postos_criados: postosCriados,
        produtos_criados: produtosCriados,
        baixou_estoque: baixarEstoque,
      };
    });

    logAudit(req.user!.id, 'IMPORTAR_ENTREGAS_XLSX', 'importacoes_entregas', id, summary);
    res.json({ ok: true, ...summary });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Importação não encontrada.' });
      return;
    }
    if (msg === 'NOT_PENDING') {
      res.status(400).json({ error: 'Esta importação já foi confirmada ou cancelada.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro ao confirmar baixa da importação.' });
  }
});

router.delete('/entregas/importacoes/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT id, status FROM importacoes_entregas WHERE id = ?').get(id) as
    | { id: number; status: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Importação não encontrada.' });
    return;
  }
  if (existing.status !== 'PENDENTE') {
    res.status(400).json({ error: 'Apenas importações pendentes podem ser excluídas.' });
    return;
  }
  db.prepare('DELETE FROM importacoes_entregas WHERE id = ?').run(id);
  logAudit(req.user!.id, 'EXCLUIR_IMPORTACAO_XLSX', 'importacoes_entregas', id);
  res.json({ ok: true });
});

export default router;
