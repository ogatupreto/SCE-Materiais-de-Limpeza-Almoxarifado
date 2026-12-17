import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import {
  cleanupTempFiles,
  createDiskUploadSingle,
  initNdjsonStream,
  MAX_IMPORT_STREAM_BYTES,
  sleepYield,
  writeNdjsonEvent,
} from '../services/importStreamService.js';
import { findDuplicateOrSimilar, normalizeName } from '../services/nameSimilarity.js';
import {
  buildPostosExcelBuffer,
  streamPostosXlsx,
  type PostoExportRow,
} from '../services/postosExcelService.js';

const router = Router();
router.use(requireAuth);

const uploadPostosXlsx = createDiskUploadSingle('arquivo', MAX_IMPORT_STREAM_BYTES, ['.xlsx']);

const postoSchema = z.object({
  nome: z.string().trim().min(2),
  codigo: z.string().optional().default(''),
  endereco_setor: z.string().optional().default(''),
  responsavel: z.string().optional().default(''),
  telefone: z.string().optional().default(''),
  observacoes: z.string().optional().default(''),
  ativo: z.boolean().optional().default(true),
});

router.get('/', (req, res) => {
  const db = getDb();
  const isAdmin = req.user!.tier === 'ADMIN';
  const onlyActive = !isAdmin || req.query.ativo !== 'all';
  const rows = db
    .prepare(
      onlyActive
        ? 'SELECT * FROM postos_servico WHERE ativo = 1 ORDER BY nome ASC'
        : 'SELECT * FROM postos_servico ORDER BY ativo DESC, nome ASC'
    )
    .all() as Array<Record<string, unknown>>;

  if (!isAdmin) {
    res.json(
      rows.map((r) => ({
        id: r.id,
        nome: r.nome,
        codigo: r.codigo,
        endereco_setor: r.endereco_setor,
        responsavel: r.responsavel,
        ativo: Boolean(r.ativo),
      }))
    );
    return;
  }

  res.json(rows.map((r) => ({ ...r, ativo: Boolean(r.ativo) })));
});

// Exportar listagem de postos em XLSX com ID único (Admin e Usuário)
router.get('/export/xlsx', async (req, res) => {
  const db = getDb();
  const isAdmin = req.user!.tier === 'ADMIN';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const onlyActive = !isAdmin || req.query.ativo === '1' || req.query.ativo === 'true';

  let sql = 'SELECT * FROM postos_servico WHERE 1=1';
  const params: (string | number)[] = [];
  if (onlyActive) {
    sql += ' AND ativo = 1';
  }
  if (q) {
    sql += isAdmin
      ? ' AND (nome LIKE ? OR codigo LIKE ? OR responsavel LIKE ? OR endereco_setor LIKE ? OR telefone LIKE ?)'
      : ' AND (nome LIKE ? OR codigo LIKE ? OR responsavel LIKE ? OR endereco_setor LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like, like);
    if (isAdmin) params.push(like);
  }
  sql += ' ORDER BY id ASC';

  const rows = (db.prepare(sql).all(...params) as Array<Record<string, unknown>>).map((r) => ({
    ...r,
    telefone: isAdmin ? r.telefone : '',
    observacoes: isAdmin ? r.observacoes : '',
    ativo: Boolean(r.ativo),
  })) as unknown as PostoExportRow[];

  const buf = await buildPostosExcelBuffer(rows);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="postos-almoxarifado.xlsx"');
  res.send(buf);
});

// Prévia em Stream (≤ 60 MB, NDJSON gradual) da importação de Postos com upsert por ID e detecção de duplicidade/similaridade
router.post('/import/preview-stream', requireAdmin, uploadPostosXlsx, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Envie uma planilha .xlsx de postos (máximo 60 MB).' });
    return;
  }

  const filePath = req.file.path;
  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  try {
    const db = getDb();
    const existingList = db
      .prepare('SELECT id, nome FROM postos_servico')
      .all() as Array<{ id: number; nome: string }>;
    const existingById = new Map(existingList.map((p) => [p.id, p]));
    const seenNormalizedInFile = new Map<string, number>();

    const resumo = { total: 0, atualizar: 0, novos: 0, similares: 0, erros: 0 };

    writeNdjsonEvent(res, {
      type: 'start',
      arquivo: req.file.originalname,
      tamanho_bytes: req.file.size,
    });

    await streamPostosXlsx(
      filePath,
      async (batch, processedRows) => {
        const classified = batch.map((row) => {
          let acao: 'ATUALIZAR' | 'NOVO' | 'ERRO' = row.id !== null ? 'ATUALIZAR' : 'NOVO';
          let erro = '';
          let nome_atual = '';
          let similares: string[] = [];

          if (!row.nome.trim() || row.nome.trim().length < 2) {
            acao = 'ERRO';
            erro = 'Nome do posto inválido ou vazio.';
          } else if (row.id !== null) {
            const found = existingById.get(row.id);
            if (!found) {
              acao = 'ERRO';
              erro = `ID #${row.id} não encontrado no cadastro de postos.`;
            } else {
              nome_atual = found.nome;
            }
          }

          if (acao !== 'ERRO') {
            const norm = normalizeName(row.nome);
            const prevLine = seenNormalizedInFile.get(norm);
            if (prevLine !== undefined) {
              acao = 'ERRO';
              erro = `Nome duplicado na própria planilha (mesmo nome da linha ${prevLine}).`;
            } else {
              const check = findDuplicateOrSimilar(row.nome, existingList, row.id ?? undefined);
              if (check.exactDuplicate) {
                acao = 'ERRO';
                erro = `Já existe um posto cadastrado com este nome ("${check.exactDuplicate.nome}").`;
              } else {
                seenNormalizedInFile.set(norm, row.linha_origem);
                similares = check.similar.map((s) => s.nome);
              }
            }
          }

          resumo.total += 1;
          if (acao === 'ATUALIZAR') resumo.atualizar += 1;
          else if (acao === 'NOVO') resumo.novos += 1;
          else resumo.erros += 1;
          if (acao !== 'ERRO' && similares.length > 0) resumo.similares += 1;

          return {
            ...row,
            acao,
            erro,
            nome_atual,
            similares,
          };
        });

        writeNdjsonEvent(res, {
          type: 'batch',
          processed: processedRows,
          resumo: { ...resumo },
          itens: classified,
        });
      },
      { shouldAbort: () => aborted }
    );

    if (!aborted) {
      writeNdjsonEvent(res, { type: 'done', resumo });
    }
  } catch (err: unknown) {
    writeNdjsonEvent(res, {
      type: 'error',
      error: err instanceof Error ? err.message : 'Erro ao ler planilha XLSX de postos em stream.',
    });
  } finally {
    cleanupTempFiles([filePath]);
    if (!res.writableEnded) res.end();
  }
});

const confirmPostosImportSchema = z.object({
  itens: z
    .array(
      z.object({
        id: z.number().int().positive().nullable().optional(),
        acao: z.enum(['ATUALIZAR', 'NOVO']),
        nome: z.string().trim().min(2),
        codigo: z.string().optional().default(''),
        endereco_setor: z.string().optional().default(''),
        responsavel: z.string().optional().default(''),
        telefone: z.string().optional().default(''),
        observacoes: z.string().optional().default(''),
        ativo: z.boolean().optional().default(true),
      })
    )
    .min(1, 'Nenhum posto válido para importar.'),
});

router.post('/import/confirm-stream', requireAdmin, async (req, res) => {
  const parsed = confirmPostosImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos na confirmação.' });
    return;
  }

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  initNdjsonStream(res);

  const CHUNK_SIZE = 25;
  const allItems = parsed.data.itens;
  let atualizados = 0;
  let criados = 0;

  try {
    writeNdjsonEvent(res, { type: 'start', total: allItems.length });

    for (let offset = 0; offset < allItems.length; offset += CHUNK_SIZE) {
      if (aborted) break;
      const slice = allItems.slice(offset, offset + CHUNK_SIZE);

      runTransaction((db) => {
        for (const item of slice) {
          if (item.acao === 'ATUALIZAR' && item.id) {
            const curr = db.prepare('SELECT id FROM postos_servico WHERE id = ?').get(item.id);
            if (!curr) continue;
            db.prepare(`
              UPDATE postos_servico
              SET nome = ?, codigo = ?, endereco_setor = ?, responsavel = ?, telefone = ?, observacoes = ?, ativo = ?
              WHERE id = ?
            `).run(
              item.nome,
              item.codigo,
              item.endereco_setor,
              item.responsavel,
              item.telefone,
              item.observacoes,
              item.ativo ? 1 : 0,
              item.id
            );
            atualizados += 1;
          } else if (item.acao === 'NOVO') {
            db.prepare(`
              INSERT INTO postos_servico (nome, codigo, endereco_setor, responsavel, telefone, observacoes, ativo)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
              item.nome,
              item.codigo,
              item.endereco_setor,
              item.responsavel,
              item.telefone,
              item.observacoes,
              item.ativo ? 1 : 0
            );
            criados += 1;
          }
        }
      });

      writeNdjsonEvent(res, {
        type: 'progress',
        processed: Math.min(offset + CHUNK_SIZE, allItems.length),
        total: allItems.length,
        atualizados,
        criados,
      });

      await sleepYield();
    }

    logAudit(req.user!.id, 'IMPORTAR_POSTOS_XLSX', 'postos_servico', null, {
      atualizados,
      criados,
    });

    if (!aborted) {
      writeNdjsonEvent(res, { type: 'done', ok: true, atualizados, criados });
    }
  } catch (err: unknown) {
    writeNdjsonEvent(res, {
      type: 'error',
      error: err instanceof Error ? err.message : 'Erro ao gravar postos importados.',
    });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

router.post('/', requireAdmin, (req, res) => {
  const parsed = postoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const existingPostos = db
    .prepare('SELECT id, nome FROM postos_servico')
    .all() as Array<{ id: number; nome: string }>;

  const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, existingPostos);
  if (exactDuplicate) {
    res.status(409).json({
      error: `Já existe um Posto de Serviço cadastrado com este nome ("${exactDuplicate.nome}").`,
    });
    return;
  }

  try {
    const info = db
      .prepare(`
        INSERT INTO postos_servico (nome, codigo, endereco_setor, responsavel, telefone, observacoes, ativo)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        parsed.data.nome,
        parsed.data.codigo,
        parsed.data.endereco_setor,
        parsed.data.responsavel,
        parsed.data.telefone,
        parsed.data.observacoes,
        parsed.data.ativo ? 1 : 0
      );

    const id = Number(info.lastInsertRowid);
    logAudit(req.user!.id, 'CRIAR_POSTO', 'postos_servico', id, { nome: parsed.data.nome });
    res.status(201).json({ id, ok: true, similares: similar.map((s) => s.nome) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Posto de Serviço com este nome.' });
      return;
    }
    throw err;
  }
});

router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = postoSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const db = getDb();
  const exists = db.prepare('SELECT id FROM postos_servico WHERE id = ?').get(id);
  if (!exists) {
    res.status(404).json({ error: 'Posto de Serviço não encontrado.' });
    return;
  }

  let similarNames: string[] = [];
  if (parsed.data.nome !== undefined) {
    const allPostos = db
      .prepare('SELECT id, nome FROM postos_servico')
      .all() as Array<{ id: number; nome: string }>;
    const { exactDuplicate, similar } = findDuplicateOrSimilar(parsed.data.nome, allPostos, id);
    if (exactDuplicate) {
      res.status(409).json({
        error: `Já existe outro Posto de Serviço cadastrado com este nome ("${exactDuplicate.nome}").`,
      });
      return;
    }
    similarNames = similar.map((s) => s.nome);
  }

  const fields: string[] = [];
  const values: (string | number)[] = [];
  for (const key of ['nome', 'codigo', 'endereco_setor', 'responsavel', 'telefone', 'observacoes'] as const) {
    if (parsed.data[key] !== undefined) {
      fields.push(`${key} = ?`);
      values.push(parsed.data[key]!);
    }
  }
  if (parsed.data.ativo !== undefined) {
    fields.push('ativo = ?');
    values.push(parsed.data.ativo ? 1 : 0);
  }

  if (fields.length === 0) {
    res.json({ ok: true, similares: similarNames });
    return;
  }

  values.push(id);
  try {
    db.prepare(`UPDATE postos_servico SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    logAudit(req.user!.id, 'EDITAR_POSTO', 'postos_servico', id);
    res.json({ ok: true, similares: similarNames });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um Posto de Serviço com este nome.' });
      return;
    }
    throw err;
  }
});

router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const used = db.prepare('SELECT COUNT(*) as c FROM entregas WHERE posto_id = ?').get(id) as { c: number };
  if (used.c > 0) {
    db.prepare('UPDATE postos_servico SET ativo = 0 WHERE id = ?').run(id);
    logAudit(req.user!.id, 'INATIVAR_POSTO', 'postos_servico', id);
    res.json({ ok: true, inativado: true, message: 'Posto possui histórico de entregas e foi inativado.' });
    return;
  }
  db.prepare('DELETE FROM postos_servico WHERE id = ?').run(id);
  logAudit(req.user!.id, 'EXCLUIR_POSTO', 'postos_servico', id);
  res.json({ ok: true });
});

export default router;
