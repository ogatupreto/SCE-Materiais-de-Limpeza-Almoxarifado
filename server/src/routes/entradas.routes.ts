import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { importNfeXmlContent } from '../services/xmlWatcherService.js';

const router = Router();
router.use(requireAuth);

const uploadXml = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const confirmItemSchema = z.object({
  id: z.number().optional(),
  produto_id: z.number().int().positive(),
  fator_conversao: z.coerce.number().positive(),
  qtd_conferida_xml: z.coerce.number().min(0),
  observacao_divergencia: z.string().optional().default(''),
  salvar_mapeamento: z.boolean().optional().default(true),
});

const confirmEntradaSchema = z.object({
  observacoes: z.string().optional().default(''),
  itens: z.array(confirmItemSchema).min(1),
});

const manualEntradaSchema = z.object({
  nome_fornecedor: z.string().trim().min(2),
  numero_nf: z.string().optional().default(''),
  data_emissao: z.string().optional(),
  observacoes: z.string().optional().default(''),
  itens: z
    .array(
      z.object({
        produto_id: z.number().int().positive(),
        quantidade: z.coerce.number().positive(),
        unidade_xml: z.string().optional().default('UN'),
        fator_conversao: z.coerce.number().positive().optional().default(1),
        valor_unitario_xml: z.coerce.number().min(0).optional().default(0),
      })
    )
    .min(1),
});

const criticalRevisionSchema = z.object({
  motivo_revisao: z.string().trim().min(5, 'Informe o motivo da revisão crítica (mín. 5 caracteres).'),
  nome_fornecedor: z.string().optional(),
  numero_nf: z.string().optional(),
  observacoes: z.string().optional(),
  itens: z
    .array(
      z.object({
        id: z.number().optional(),
        produto_id: z.number().int().positive(),
        descricao_xml: z.string().optional(),
        unidade_xml: z.string().optional().default('UN'),
        qtd_conferida_xml: z.coerce.number().min(0),
        fator_conversao: z.coerce.number().positive(),
        observacao_divergencia: z.string().optional().default(''),
      })
    )
    .min(1),
});

function getEntradaCompleta(id: number) {
  const db = getDb();
  const entrada = db
    .prepare(`
      SELECT e.*, u.nome as usuario_nome
      FROM entradas e
      LEFT JOIN usuarios u ON u.id = e.usuario_id
      WHERE e.id = ?
    `)
    .get(id) as Record<string, unknown> | undefined;

  if (!entrada) return null;

  const itens = db
    .prepare(`
      SELECT ei.*, p.nome as produto_nome, p.unidade_padrao as produto_unidade,
             p.foto_path as produto_foto, p.estoque_atual as produto_estoque
      FROM entrada_itens ei
      LEFT JOIN produtos p ON p.id = ei.produto_id
      WHERE ei.entrada_id = ?
      ORDER BY ei.id ASC
    `)
    .all(id);

  return { ...entrada, itens };
}

router.get('/', (req, res) => {
  const db = getDb();
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  let sql = `
    SELECT e.*, u.nome as usuario_nome,
           (SELECT COUNT(*) FROM entrada_itens ei WHERE ei.entrada_id = e.id) as total_itens
    FROM entradas e
    LEFT JOIN usuarios u ON u.id = e.usuario_id
    WHERE 1=1
  `;
  const params: string[] = [];

  if (status && status !== 'ALL') {
    sql += ' AND e.status = ?';
    params.push(status);
  }
  if (q) {
    sql += ' AND (e.nome_fornecedor LIKE ? OR e.numero_nf LIKE ? OR e.chave_acesso LIKE ?)';
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  sql += ' ORDER BY e.criado_em DESC LIMIT 200';

  res.json(db.prepare(sql).all(...params));
});

router.get('/chave/:chave', (req, res) => {
  const chave = req.params.chave.replace(/\D/g, '');
  const db = getDb();
  const row = db.prepare('SELECT id FROM entradas WHERE chave_acesso = ?').get(chave) as
    | { id: number }
    | undefined;

  if (!row) {
    res.status(404).json({
      error: 'NF-e não encontrada no sistema. Importe o XML primeiro (ou salve na pasta monitorada).',
    });
    return;
  }

  res.json(getEntradaCompleta(row.id));
});

router.get('/:id', (req, res) => {
  const data = getEntradaCompleta(Number(req.params.id));
  if (!data) {
    res.status(404).json({ error: 'Entrada não encontrada.' });
    return;
  }
  res.json(data);
});

router.post('/upload-xml', uploadXml.array('xmls', 20), (req, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({ error: 'Envie ao menos um arquivo .xml de NF-e.' });
    return;
  }

  const results: Array<{ arquivo: string; ok: boolean; id?: number; duplicated?: boolean; error?: string }> = [];

  for (const file of files) {
    try {
      const xmlText = file.buffer.toString('utf8');
      const imported = importNfeXmlContent(xmlText, file.originalname, req.user!.id);
      if (!imported.duplicated) {
        logAudit(req.user!.id, 'IMPORTAR_XML_NFE', 'entradas', imported.id, {
          chave_acesso: imported.chave_acesso,
        });
      }
      results.push({ arquivo: file.originalname, ok: true, id: imported.id, duplicated: imported.duplicated });
    } catch (err) {
      results.push({
        arquivo: file.originalname,
        ok: false,
        error: err instanceof Error ? err.message : 'Erro ao ler XML.',
      });
    }
  }

  res.status(201).json({ results });
});

router.post('/manual', requireAdmin, (req, res) => {
  const parsed = manualEntradaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  const entradaId = runTransaction((db) => {
    const info = db
      .prepare(`
        INSERT INTO entradas (
          tipo, status, numero_nf, nome_fornecedor, data_emissao, observacoes, usuario_id, conferido_em
        ) VALUES ('MANUAL', 'CONFIRMADA', ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      `)
      .run(
        parsed.data.numero_nf,
        parsed.data.nome_fornecedor,
        parsed.data.data_emissao || new Date().toISOString().slice(0, 10),
        parsed.data.observacoes,
        req.user!.id
      );

    const id = Number(info.lastInsertRowid);

    for (const item of parsed.data.itens) {
      const prod = db.prepare('SELECT id, nome, estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as
        | { id: number; nome: string; estoque_atual: number }
        | undefined;
      if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

      const qtdFinal = Number((item.quantidade * item.fator_conversao).toFixed(4));
      db.prepare(`
        INSERT INTO entrada_itens (
          entrada_id, produto_id, descricao_xml, unidade_xml,
          qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, valor_unitario_xml
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        item.produto_id,
        prod.nome,
        item.unidade_xml,
        item.quantidade,
        item.fator_conversao,
        item.quantidade,
        qtdFinal,
        item.valor_unitario_xml
      );

      const novoSaldo = Number((prod.estoque_atual + qtdFinal).toFixed(4));
      db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
        novoSaldo,
        prod.id
      );

      db.prepare(`
        INSERT INTO movimentacoes_estoque
          (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
        VALUES (?, 'ENTRADA_MANUAL', ?, ?, ?, 'ENTRADA', ?, ?, ?)
      `).run(prod.id, qtdFinal, prod.estoque_atual, novoSaldo, id, `Entrada manual (${parsed.data.nome_fornecedor})`, req.user!.id);
    }

    return id;
  });

  logAudit(req.user!.id, 'CRIAR_ENTRADA_MANUAL', 'entradas', entradaId);
  res.status(201).json({ id: entradaId, ok: true });
});

// Confirmação de entrada NF-e (com conversão em tempo real)
router.post('/:id/confirmar', (req, res) => {
  const id = Number(req.params.id);
  const parsed = confirmEntradaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT * FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string; cnpj_fornecedor: string; numero_nf: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');
      if (entrada.status !== 'PENDENTE_CONFERENCIA') {
        throw new Error('ALREADY_CONFIRMED');
      }

      for (const item of parsed.data.itens) {
        const prod = db.prepare('SELECT id, estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as
          | { id: number; estoque_atual: number }
          | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

        const qtdFinal = Number((item.qtd_conferida_xml * item.fator_conversao).toFixed(4));

        if (item.id) {
          const orig = db
            .prepare('SELECT codigo_xml, unidade_xml FROM entrada_itens WHERE id = ? AND entrada_id = ?')
            .get(item.id, id) as { codigo_xml: string; unidade_xml: string } | undefined;

          db.prepare(`
            UPDATE entrada_itens
            SET produto_id = ?, fator_conversao = ?, qtd_conferida_xml = ?,
                qtd_estoque_final = ?, observacao_divergencia = ?
            WHERE id = ? AND entrada_id = ?
          `).run(
            item.produto_id,
            item.fator_conversao,
            item.qtd_conferida_xml,
            qtdFinal,
            item.observacao_divergencia,
            item.id,
            id
          );

          if (item.salvar_mapeamento && entrada.cnpj_fornecedor && orig?.codigo_xml) {
            db.prepare(`
              INSERT INTO fornecedor_produto_mapa
                (cnpj_fornecedor, codigo_fornecedor_xml, produto_id, unidade_xml, fator_conversao_padrao)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(cnpj_fornecedor, codigo_fornecedor_xml) DO UPDATE SET
                produto_id = excluded.produto_id,
                unidade_xml = excluded.unidade_xml,
                fator_conversao_padrao = excluded.fator_conversao_padrao,
                atualizado_em = datetime('now', 'localtime')
            `).run(
              entrada.cnpj_fornecedor,
              orig.codigo_xml,
              item.produto_id,
              orig.unidade_xml || 'UN',
              item.fator_conversao
            );
          }
        }

        if (qtdFinal > 0) {
          const novoSaldo = Number((prod.estoque_atual + qtdFinal).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prod.id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'ENTRADA_NFE', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            prod.id,
            qtdFinal,
            prod.estoque_atual,
            novoSaldo,
            id,
            `NF-e ${entrada.numero_nf || id} (fator ${item.fator_conversao})`,
            req.user!.id
          );
        }
      }

      db.prepare(`
        UPDATE entradas
        SET status = 'CONFIRMADA', observacoes = ?, usuario_id = ?,
            conferido_em = datetime('now', 'localtime'), atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(parsed.data.observacoes, req.user!.id, id);
    });

    logAudit(req.user!.id, 'CONFIRMAR_ENTRADA_NFE', 'entradas', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    if (msg === 'ALREADY_CONFIRMED') {
      res.status(400).json({ error: 'Esta entrada já foi confirmada ou cancelada.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro ao confirmar entrada.' });
  }
});

// Revisão Crítica de Entrada (Admin) — recalcula deltas no estoque automaticamente
router.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const parsed = criticalRevisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT * FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');

      const oldItems = db
        .prepare('SELECT produto_id, qtd_estoque_final FROM entrada_itens WHERE entrada_id = ?')
        .all(id) as Array<{ produto_id: number | null; qtd_estoque_final: number }>;

      const oldTotals = new Map<number, number>();
      if (entrada.status === 'CONFIRMADA') {
        for (const oi of oldItems) {
          if (oi.produto_id) {
            oldTotals.set(oi.produto_id, (oldTotals.get(oi.produto_id) || 0) + oi.qtd_estoque_final);
          }
        }
      }

      db.prepare('DELETE FROM entrada_itens WHERE entrada_id = ?').run(id);

      const newTotals = new Map<number, number>();
      for (const item of parsed.data.itens) {
        const prod = db.prepare('SELECT id, nome FROM produtos WHERE id = ?').get(item.produto_id) as
          | { id: number; nome: string }
          | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);

        const qtdFinal = Number((item.qtd_conferida_xml * item.fator_conversao).toFixed(4));
        db.prepare(`
          INSERT INTO entrada_itens (
            entrada_id, produto_id, descricao_xml, unidade_xml,
            qtd_xml, fator_conversao, qtd_conferida_xml, qtd_estoque_final, observacao_divergencia
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          item.produto_id,
          item.descricao_xml || prod.nome,
          item.unidade_xml,
          item.qtd_conferida_xml,
          item.fator_conversao,
          item.qtd_conferida_xml,
          qtdFinal,
          item.observacao_divergencia
        );

        if (entrada.status === 'CONFIRMADA') {
          newTotals.set(item.produto_id, (newTotals.get(item.produto_id) || 0) + qtdFinal);
        }
      }

      if (entrada.status === 'CONFIRMADA') {
        const allProdIds = new Set([...oldTotals.keys(), ...newTotals.keys()]);
        for (const prodId of allProdIds) {
          const delta = Number(((newTotals.get(prodId) || 0) - (oldTotals.get(prodId) || 0)).toFixed(4));
          if (delta === 0) continue;

          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(prodId) as {
            estoque_atual: number;
          };
          const novoSaldo = Number((prod.estoque_atual + delta).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prodId
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'REVISAO_ENTRADA', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            prodId,
            delta,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Revisão crítica: ${parsed.data.motivo_revisao}`,
            req.user!.id
          );
        }
      }

      db.prepare(`
        UPDATE entradas
        SET nome_fornecedor = COALESCE(?, nome_fornecedor),
            numero_nf = COALESCE(?, numero_nf),
            observacoes = COALESCE(?, observacoes),
            atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        parsed.data.nome_fornecedor ?? null,
        parsed.data.numero_nf ?? null,
        parsed.data.observacoes ?? null,
        id
      );
    });

    logAudit(req.user!.id, 'REVISAO_CRITICA_ENTRADA', 'entradas', id, {
      motivo: parsed.data.motivo_revisao,
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro na revisão da entrada.' });
  }
});

// Exclusão / Estorno Crítico de Entrada (Admin)
router.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const motivo = String(req.body?.motivo_revisao || req.query.motivo || '').trim();

  try {
    runTransaction((db) => {
      const entrada = db.prepare('SELECT id, status FROM entradas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!entrada) throw new Error('NOT_FOUND');

      if (entrada.status === 'CONFIRMADA') {
        if (motivo.length < 5) {
          throw new Error('MOTIVO_REQUIRED');
        }

        const items = db
          .prepare('SELECT produto_id, qtd_estoque_final FROM entrada_itens WHERE entrada_id = ?')
          .all(id) as Array<{ produto_id: number | null; qtd_estoque_final: number }>;

        for (const item of items) {
          if (!item.produto_id || item.qtd_estoque_final <= 0) continue;
          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as {
            estoque_atual: number;
          };
          const delta = -item.qtd_estoque_final;
          const novoSaldo = Number((prod.estoque_atual + delta).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            item.produto_id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'REVISAO_ENTRADA', ?, ?, ?, 'ENTRADA', ?, ?, ?)
          `).run(
            item.produto_id,
            delta,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Estorno/exclusão crítica de entrada: ${motivo}`,
            req.user!.id
          );
        }
      }

      db.prepare('DELETE FROM entradas WHERE id = ?').run(id);
    });

    logAudit(req.user!.id, 'EXCLUIR_ENTRADA_CRITICA', 'entradas', id, { motivo });
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Entrada não encontrada.' });
      return;
    }
    if (msg === 'MOTIVO_REQUIRED') {
      res.status(400).json({ error: 'Informe o motivo da exclusão crítica (mín. 5 caracteres).' });
      return;
    }
    throw err;
  }
});

export default router;
