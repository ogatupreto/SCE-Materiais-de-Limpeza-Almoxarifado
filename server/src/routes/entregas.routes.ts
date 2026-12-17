import { Router } from 'express';
import { z } from 'zod';
import { getDb, logAudit, runTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { generateAndSaveDeliveryPdf } from '../services/pdfDeliveryService.js';
import { printPdfOnWindows } from '../services/printService.js';

const router = Router();
router.use(requireAuth);

const itemSchema = z.object({
  produto_id: z.number().int().positive(),
  quantidade: z.coerce.number().positive(),
});

const entregaSchema = z.object({
  client_uuid: z.string().trim().min(8).max(120).optional(),
  posto_id: z.number().int().positive(),
  status: z.enum(['EM_SEPARACAO', 'PRONTO_PARA_ENTREGA']).optional().default('EM_SEPARACAO'),
  observacoes: z.string().optional().default(''),
  itens: z.array(itemSchema).min(1, 'Adicione pelo menos um item à separação.'),
});

const DEDUCTED_STATUSES = new Set(['PRONTO_PARA_ENTREGA', 'IMPRESSO', 'ENTREGUE']);

function getEntregaCompleta(id: number): (Record<string, unknown> & {
  itens: Array<Record<string, unknown>>;
  impressoes: Array<Record<string, unknown>>;
}) | null {
  const db = getDb();
  const entrega = db
    .prepare(`
      SELECT e.*, p.nome as posto_nome, p.codigo as posto_codigo,
             p.endereco_setor as posto_endereco, p.responsavel as posto_responsavel,
             u.nome as separador_nome
      FROM entregas e
      JOIN postos_servico p ON p.id = e.posto_id
      LEFT JOIN usuarios u ON u.id = e.usuario_separador_id
      WHERE e.id = ?
    `)
    .get(id) as Record<string, unknown> | undefined;

  if (!entrega) return null;

  const itens = db
    .prepare(`
      SELECT ei.*, pr.nome as produto_nome, pr.foto_path as produto_foto,
             pr.unidade_padrao as produto_unidade, pr.estoque_atual as produto_estoque
      FROM entrega_itens ei
      JOIN produtos pr ON pr.id = ei.produto_id
      WHERE ei.entrega_id = ?
      ORDER BY ei.id ASC
    `)
    .all(id);

  const impressoes = db
    .prepare(`
      SELECT im.id, im.entrega_id, im.numero_impressao, im.nome_arquivo_pdf,
             im.origem, im.usuario_id, im.impresso_em, u.nome as usuario_nome
      FROM entrega_impressoes im
      LEFT JOIN usuarios u ON u.id = im.usuario_id
      WHERE im.entrega_id = ?
      ORDER BY im.numero_impressao DESC
    `)
    .all(id);

  return { ...entrega, itens, impressoes };
}

router.get('/', (req, res) => {
  const db = getDb();
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const postoId = req.query.posto_id ? Number(req.query.posto_id) : 0;

  let sql = `
    SELECT e.*, p.nome as posto_nome, u.nome as separador_nome,
           (SELECT COUNT(*) FROM entrega_itens ei WHERE ei.entrega_id = e.id) as total_itens,
           (SELECT COALESCE(SUM(ei.quantidade), 0) FROM entrega_itens ei WHERE ei.entrega_id = e.id) as total_quantidade
    FROM entregas e
    JOIN postos_servico p ON p.id = e.posto_id
    LEFT JOIN usuarios u ON u.id = e.usuario_separador_id
    WHERE 1=1
  `;
  const params: (string | number)[] = [];

  if (status && status !== 'ALL') {
    sql += ' AND e.status = ?';
    params.push(status);
  }
  if (postoId > 0) {
    sql += ' AND e.posto_id = ?';
    params.push(postoId);
  }
  sql += ' ORDER BY e.criado_em DESC LIMIT 200';

  res.json(db.prepare(sql).all(...params));
});

router.get('/:id', (req, res) => {
  const data = getEntregaCompleta(Number(req.params.id));
  if (!data) {
    res.status(404).json({ error: 'Pedido de entrega não encontrado.' });
    return;
  }
  res.json(data);
});

router.post('/', (req, res) => {
  const parsed = entregaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    const { id, alreadySynced } = runTransaction((db) => {
      if (parsed.data.client_uuid) {
        const existing = db
          .prepare('SELECT id FROM entregas WHERE client_uuid = ?')
          .get(parsed.data.client_uuid) as { id: number } | undefined;
        if (existing) {
          return { id: existing.id, alreadySynced: true };
        }
      }

      const posto = db
        .prepare('SELECT id, ativo FROM postos_servico WHERE id = ?')
        .get(parsed.data.posto_id) as { id: number; ativo: number } | undefined;
      if (!posto) throw new Error('Posto de serviço não encontrado.');
      if (!posto.ativo) throw new Error('Posto de serviço inativo não pode receber novas entregas.');

      const info = db
        .prepare(`
          INSERT INTO entregas (posto_id, status, usuario_separador_id, observacoes, client_uuid)
          VALUES (?, ?, ?, ?, ?)
        `)
        .run(
          parsed.data.posto_id,
          parsed.data.status,
          req.user!.id,
          parsed.data.observacoes,
          parsed.data.client_uuid ?? null
        );

      const entregaId = Number(info.lastInsertRowid);
      const shouldDeduct = DEDUCTED_STATUSES.has(parsed.data.status);

      for (const item of parsed.data.itens) {
        const prod = db
          .prepare('SELECT id, unidade_padrao, estoque_atual, ativo FROM produtos WHERE id = ?')
          .get(item.produto_id) as { id: number; unidade_padrao: string; estoque_atual: number; ativo: number } | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);
        if (!prod.ativo) throw new Error(`Produto #${item.produto_id} está inativo e não pode ser separado.`);

        const novoSaldo = Number((prod.estoque_atual - item.quantidade).toFixed(4));
        const alertaNegativo = novoSaldo < 0 ? 1 : 0;

        db.prepare(`
          INSERT INTO entrega_itens (entrega_id, produto_id, quantidade, unidade_snapshot, alerta_saldo_negativo)
          VALUES (?, ?, ?, ?, ?)
        `).run(entregaId, prod.id, item.quantidade, prod.unidade_padrao, alertaNegativo);

        if (shouldDeduct) {
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prod.id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'SAIDA_ENTREGA', ?, ?, ?, 'ENTREGA', ?, ?, ?)
          `).run(
            prod.id,
            -item.quantidade,
            prod.estoque_atual,
            novoSaldo,
            entregaId,
            `Separação pronta — Pedido #${entregaId}`,
            req.user!.id
          );
        }
      }

      return { id: entregaId, alreadySynced: false };
    });

    if (!alreadySynced) {
      logAudit(req.user!.id, 'CRIAR_ENTREGA', 'entregas', id, { status: parsed.data.status });
    }
    res.status(alreadySynced ? 200 : 201).json({ id, ok: true, already_synced: alreadySynced });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar separação.' });
  }
});

// Edição total (posto, itens, quantidades, status) com ajuste automático de delta no estoque
router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const parsed = entregaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Dados inválidos.' });
    return;
  }

  try {
    runTransaction((db) => {
      const existing = db.prepare('SELECT id, status FROM entregas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!existing) throw new Error('NOT_FOUND');
      if (existing.status === 'CANCELADA') throw new Error('Pedido cancelado não pode ser editado.');
      if (existing.status === 'ENTREGUE' && req.user!.tier !== 'ADMIN') {
        throw new Error('FORBIDDEN_DELIVERED');
      }

      const posto = db
        .prepare('SELECT id, ativo FROM postos_servico WHERE id = ?')
        .get(parsed.data.posto_id) as { id: number; ativo: number } | undefined;
      if (!posto) throw new Error('Posto de serviço não encontrado.');
      if (!posto.ativo) throw new Error('Posto de serviço inativo não pode ser selecionado.');

      const wasDeducted = DEDUCTED_STATUSES.has(existing.status);
      // Mantém IMPRESSO/ENTREGUE se já estava impresso/entregue e o payload mandou PRONTO_PARA_ENTREGA
      const nextStatus =
        existing.status === 'IMPRESSO' || existing.status === 'ENTREGUE'
          ? existing.status
          : parsed.data.status;
      const willBeDeducted = DEDUCTED_STATUSES.has(nextStatus);

      const oldItems = db
        .prepare('SELECT produto_id, quantidade FROM entrega_itens WHERE entrega_id = ?')
        .all(id) as Array<{ produto_id: number; quantidade: number }>;

      const oldMap = new Map<number, number>();
      if (wasDeducted) {
        for (const oi of oldItems) {
          oldMap.set(oi.produto_id, (oldMap.get(oi.produto_id) || 0) + oi.quantidade);
        }
      }

      const newMap = new Map<number, number>();
      db.prepare('DELETE FROM entrega_itens WHERE entrega_id = ?').run(id);

      for (const item of parsed.data.itens) {
        const prod = db
          .prepare('SELECT id, unidade_padrao, estoque_atual, ativo FROM produtos WHERE id = ?')
          .get(item.produto_id) as { id: number; unidade_padrao: string; estoque_atual: number; ativo: number } | undefined;
        if (!prod) throw new Error(`Produto #${item.produto_id} não encontrado.`);
        if (!prod.ativo) throw new Error(`Produto #${item.produto_id} está inativo.`);

        const oldQty = oldMap.get(prod.id) || 0;
        const projectedSaldo = prod.estoque_atual + oldQty - item.quantidade;
        const alertaNegativo = projectedSaldo < 0 ? 1 : 0;

        db.prepare(`
          INSERT INTO entrega_itens (entrega_id, produto_id, quantidade, unidade_snapshot, alerta_saldo_negativo)
          VALUES (?, ?, ?, ?, ?)
        `).run(id, prod.id, item.quantidade, prod.unidade_padrao, alertaNegativo);

        if (willBeDeducted) {
          newMap.set(prod.id, (newMap.get(prod.id) || 0) + item.quantidade);
        }
      }

      if (wasDeducted || willBeDeducted) {
        const allIds = new Set([...oldMap.keys(), ...newMap.keys()]);
        for (const prodId of allIds) {
          const oldQty = oldMap.get(prodId) || 0;
          const newQty = newMap.get(prodId) || 0;
          // Se newQty > oldQty, precisa baixar mais (delta negativo); se newQty < oldQty, estorna (delta positivo)
          const stockDelta = Number((oldQty - newQty).toFixed(4));
          if (stockDelta === 0) continue;

          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(prodId) as {
            estoque_atual: number;
          };
          const novoSaldo = Number((prod.estoque_atual + stockDelta).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            prodId
          );

          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, ?, ?, ?, ?, 'ENTREGA', ?, ?, ?)
          `).run(
            prodId,
            stockDelta < 0 ? 'SAIDA_ENTREGA' : 'ESTORNO_ENTREGA',
            stockDelta,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Atualização Pedido #${id}`,
            req.user!.id
          );
        }
      }

      db.prepare(`
        UPDATE entregas
        SET posto_id = ?, status = ?, observacoes = ?, atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(parsed.data.posto_id, nextStatus, parsed.data.observacoes, id);
    });

    logAudit(req.user!.id, 'EDITAR_ENTREGA', 'entregas', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pedido não encontrado.' });
      return;
    }
    if (msg === 'FORBIDDEN_DELIVERED') {
      res.status(403).json({ error: 'Apenas administradores podem editar pedidos já entregues.' });
      return;
    }
    res.status(400).json({ error: msg || 'Erro ao atualizar pedido.' });
  }
});

// Exclusão / cancelamento com estorno automático
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  try {
    runTransaction((db) => {
      const existing = db.prepare('SELECT id, status FROM entregas WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!existing) throw new Error('NOT_FOUND');
      if (existing.status === 'CANCELADA') throw new Error('ALREADY_CANCELED');
      if (existing.status === 'ENTREGUE' && req.user!.tier !== 'ADMIN') {
        throw new Error('FORBIDDEN_DELIVERED');
      }

      if (DEDUCTED_STATUSES.has(existing.status)) {
        const items = db
          .prepare('SELECT produto_id, quantidade FROM entrega_itens WHERE entrega_id = ?')
          .all(id) as Array<{ produto_id: number; quantidade: number }>;

        for (const item of items) {
          const prod = db.prepare('SELECT estoque_atual FROM produtos WHERE id = ?').get(item.produto_id) as {
            estoque_atual: number;
          };
          const novoSaldo = Number((prod.estoque_atual + item.quantidade).toFixed(4));
          db.prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(
            novoSaldo,
            item.produto_id
          );
          db.prepare(`
            INSERT INTO movimentacoes_estoque
              (produto_id, tipo, quantidade_delta, saldo_anterior, saldo_posterior, referencia_tipo, referencia_id, motivo, usuario_id)
            VALUES (?, 'ESTORNO_ENTREGA', ?, ?, ?, 'ENTREGA', ?, ?, ?)
          `).run(
            item.produto_id,
            item.quantidade,
            prod.estoque_atual,
            novoSaldo,
            id,
            `Cancelamento/exclusão Pedido #${id}`,
            req.user!.id
          );
        }
      }

      db.prepare("UPDATE entregas SET status = 'CANCELADA', atualizado_em = datetime('now', 'localtime') WHERE id = ?").run(id);
    });

    logAudit(req.user!.id, 'CANCELAR_ENTREGA', 'entregas', id);
    res.json({ ok: true });
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pedido não encontrado.' });
      return;
    }
    if (err instanceof Error && err.message === 'ALREADY_CANCELED') {
      res.status(400).json({ error: 'Pedido já está cancelado.' });
      return;
    }
    if (err instanceof Error && err.message === 'FORBIDDEN_DELIVERED') {
      res.status(403).json({ error: 'Apenas administradores podem cancelar pedidos já entregues.' });
      return;
    }
    throw err;
  }
});

async function createDeliveryPrintRecord(entregaId: number, origem: 'CELULAR_PC' | 'NAVEGADOR_PC', usuarioId: number) {
  const entrega = getEntregaCompleta(entregaId);
  if (!entrega) throw new Error('NOT_FOUND');
  if (entrega.status === 'CANCELADA') throw new Error('Pedido cancelado não pode ser impresso.');

  const db = getDb();
  const maxRow = db.prepare('SELECT COALESCE(MAX(numero_impressao), 0) as m FROM entrega_impressoes').get() as {
    m: number;
  };
  const numeroImpressao = maxRow.m + 1;
  const now = new Date();

  const items = (entrega.itens as Array<Record<string, unknown>>).map((i) => ({
    produto_id: Number(i.produto_id),
    nome: String(i.produto_nome),
    unidade: String(i.unidade_snapshot || i.produto_unidade || 'UN'),
    quantidade: Number(i.quantidade),
  }));

  const pdf = await generateAndSaveDeliveryPdf({
    entregaId,
    numeroImpressao,
    dataHora: now,
    posto: {
      nome: String(entrega.posto_nome),
      codigo: String(entrega.posto_codigo || ''),
      endereco_setor: String(entrega.posto_endereco || ''),
      responsavel: String(entrega.posto_responsavel || ''),
    },
    separadorNome: String(entrega.separador_nome || ''),
    observacoes: String(entrega.observacoes || ''),
    itens: items,
  });

  runTransaction((tx) => {
    tx.prepare(`
      INSERT INTO entrega_impressoes (entrega_id, numero_impressao, nome_arquivo_pdf, caminho_pdf, origem, usuario_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(entregaId, numeroImpressao, pdf.filename, pdf.fullPath, origem, usuarioId);

    const nextStatus = entrega.status === 'ENTREGUE' ? 'ENTREGUE' : 'IMPRESSO';
    tx.prepare(`
      UPDATE entregas
      SET status = ?, total_impressoes = total_impressoes + 1, atualizado_em = datetime('now', 'localtime')
      WHERE id = ?
    `).run(nextStatus, entregaId);
  });

  return { ...pdf, numeroImpressao };
}

// Disparo silencioso para a impressora padrão do Windows (usado pelo celular ou PC)
router.post('/:id/imprimir-pc', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const result = await createDeliveryPrintRecord(id, 'CELULAR_PC', req.user!.id);
    const db = getDb();
    const printerCfg = db
      .prepare("SELECT valor FROM configuracoes WHERE chave = 'impressora_padrao'")
      .get() as { valor: string } | undefined;

    const usedPrinter = await printPdfOnWindows(result.fullPath, printerCfg?.valor);
    logAudit(req.user!.id, 'IMPRIMIR_ENTREGA_PC', 'entregas', id, {
      arquivo: result.filename,
      impressora: usedPrinter,
    });

    res.json({
      ok: true,
      numero_impressao: result.numeroImpressao,
      arquivo: result.filename,
      impressora: usedPrinter,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erro ao imprimir no PC.';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pedido não encontrado.' });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

// Visualização / impressão via navegador do PC (também salva cópia no disco no padrão YYYYMMDD...)
router.get('/:id/pdf', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const result = await createDeliveryPrintRecord(id, 'NAVEGADOR_PC', req.user!.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${result.filename}"`);
    res.send(result.buffer);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erro ao gerar PDF.';
    if (msg === 'NOT_FOUND') {
      res.status(404).json({ error: 'Pedido não encontrado.' });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

const confirmarEntregaSchema = z.object({
  recebido_por: z.string().trim().min(2, 'Informe o nome de quem recebeu os materiais (mín. 2 caracteres).'),
});

// Confirmação opcional após folha voltar assinada
router.post('/:id/confirmar-entrega', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }
  const parsed = confirmarEntregaSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Informe quem recebeu os materiais.' });
    return;
  }

  const recebidoPor = parsed.data.recebido_por;
  const db = getDb();
  const existing = db.prepare('SELECT id, status FROM entregas WHERE id = ?').get(id) as
    | { id: number; status: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Pedido não encontrado.' });
    return;
  }
  if (existing.status === 'CANCELADA') {
    res.status(400).json({ error: 'Não é possível confirmar entrega de um pedido cancelado.' });
    return;
  }
  if (existing.status === 'EM_SEPARACAO') {
    res.status(400).json({ error: 'Finalize a separação antes de confirmar a entrega.' });
    return;
  }

  db.prepare(`
    UPDATE entregas
    SET status = 'ENTREGUE', recebido_por = ?, entregue_em = datetime('now', 'localtime'),
        atualizado_em = datetime('now', 'localtime')
    WHERE id = ?
  `).run(recebidoPor, id);

  logAudit(req.user!.id, 'CONFIRMAR_ENTREGA_ASSINADA', 'entregas', id, { recebido_por: recebidoPor });
  res.json({ ok: true });
});

export default router;
