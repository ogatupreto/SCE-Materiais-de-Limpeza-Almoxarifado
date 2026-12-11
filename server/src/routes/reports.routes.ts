import { Router } from 'express';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { buildExcelBuffer } from '../services/excelReportService.js';

const router = Router();
router.use(requireAuth);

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
  const abaixoMinimo = (
    db
      .prepare('SELECT COUNT(*) as c FROM produtos WHERE ativo = 1 AND estoque_atual <= estoque_minimo AND estoque_minimo > 0')
      .get() as { c: number }
  ).c;
  const saldoNegativo = (
    db.prepare('SELECT COUNT(*) as c FROM produtos WHERE ativo = 1 AND estoque_atual < 0').get() as { c: number }
  ).c;
  const nfsPendentes = (
    db.prepare("SELECT COUNT(*) as c FROM entradas WHERE status = 'PENDENTE_CONFERENCIA'").get() as { c: number }
  ).c;
  const entregasProntas = (
    db.prepare("SELECT COUNT(*) as c FROM entregas WHERE status = 'PRONTO_PARA_ENTREGA'").get() as { c: number }
  ).c;
  const alertasProdutos = db
    .prepare(
      'SELECT id, nome, unidade_padrao, estoque_atual, estoque_minimo, foto_path FROM produtos WHERE ativo = 1 AND (estoque_atual < 0 OR (estoque_minimo > 0 AND estoque_atual <= estoque_minimo)) ORDER BY estoque_atual ASC LIMIT 10'
    )
    .all();

  res.json({
    totalProdutos,
    abaixoMinimo,
    saldoNegativo,
    nfsPendentes,
    entregasProntas,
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

export default router;
