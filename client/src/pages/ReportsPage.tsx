import { useEffect, useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import { apiFetch } from '../lib/api';

type Tab = 'entregas' | 'estoque' | 'kardex';

export function ReportsPage() {
  const [tab, setTab] = useState<Tab>('entregas');
  const [postos, setPostos] = useState<Array<{ id: number; nome: string }>>([]);

  // Filtros entregas
  const [postoId, setPostoId] = useState('0');
  const [preset, setPreset] = useState('3m');
  const [mes, setMes] = useState(new Date().toISOString().slice(0, 7));
  const [inicio, setInicio] = useState('');
  const [fim, setFim] = useState('');
  const [entregasRows, setEntregasRows] = useState<Array<Record<string, unknown>>>([]);
  const [entregasLabel, setEntregasLabel] = useState('');

  // Estoque
  const [estoqueFiltro, setEstoqueFiltro] = useState('ALL');
  const [estoqueRows, setEstoqueRows] = useState<Array<Record<string, unknown>>>([]);

  // Kardex
  const [kardexRows, setKardexRows] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    void apiFetch<Array<{ id: number; nome: string }>>('/api/postos?ativo=all').then(setPostos).catch(() => {});
  }, []);

  function buildEntregasQuery() {
    const p = new URLSearchParams();
    if (postoId !== '0') p.set('posto_id', postoId);
    if (preset === 'mes') {
      p.set('preset', 'mes');
      p.set('mes', mes);
    } else if (preset === 'custom') {
      if (inicio) p.set('inicio', inicio);
      if (fim) p.set('fim', fim);
    } else {
      p.set('preset', preset);
    }
    return p.toString();
  }

  async function loadCurrentTab() {
    if (tab === 'entregas') {
      const qs = buildEntregasQuery();
      const res = await apiFetch<{ rows: Array<Record<string, unknown>>; label: string }>(`/api/reports/entregas?${qs}`);
      setEntregasRows(res.rows);
      setEntregasLabel(res.label);
    } else if (tab === 'estoque') {
      setEstoqueRows(await apiFetch(`/api/reports/estoque?filtro=${estoqueFiltro}`));
    } else {
      setKardexRows(await apiFetch('/api/reports/kardex'));
    }
  }

  useEffect(() => {
    void loadCurrentTab();
  }, [tab, postoId, preset, mes, inicio, fim, estoqueFiltro]);

  const xlsxUrl =
    tab === 'entregas'
      ? `/api/reports/entregas/xlsx?${buildEntregasQuery()}`
      : tab === 'estoque'
        ? `/api/reports/estoque/xlsx?filtro=${estoqueFiltro}`
        : `/api/reports/kardex/xlsx`;

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Relatórios</h2>
          <p className="text-sm text-slate-500">Filtros por posto e período, impressão A4 e exportação XLSX (Excel).</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" /> Imprimir
          </button>
          <a
            href={xlsxUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <FileSpreadsheet className="h-4 w-4" /> Exportar XLSX
          </a>
        </div>
      </div>

      {/* Tabs */}
      <div className="no-print flex gap-2 border-b border-slate-200 pb-2">
        {(
          [
            ['entregas', 'Itens Entregues'],
            ['estoque', 'Posição Atual de Estoque'],
            ['kardex', 'Extrato / Kardex'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${
              tab === key ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'entregas' && (
        <div className="space-y-4">
          <div className="no-print grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Posto de Serviço</label>
              <select
                value={postoId}
                onChange={(e) => setPostoId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
              >
                <option value="0">Todos os Postos</option>
                {postos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nome}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Período</label>
              <select
                value={preset}
                onChange={(e) => setPreset(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
              >
                <option value="mes">Por Mês</option>
                <option value="custom">Por Período (Datas)</option>
                <option value="3m">Últimos 3 meses</option>
                <option value="6m">Últimos 6 meses</option>
                <option value="1y">Último ano</option>
              </select>
            </div>
            {preset === 'mes' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Mês/Ano</label>
                <input
                  type="month"
                  value={mes}
                  onChange={(e) => setMes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
            )}
            {preset === 'custom' && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Data Inicial</label>
                  <input
                    type="date"
                    value={inicio}
                    onChange={(e) => setInicio(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Data Final</label>
                  <input
                    type="date"
                    value={fim}
                    onChange={(e) => setFim(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
              </>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="mb-2 text-sm font-bold text-slate-800">
              Relatório de Materiais Entregues — {entregasLabel} ({entregasRows.length} registros)
            </h3>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 uppercase">
                <tr>
                  <th className="px-3 py-2">Data</th>
                  <th className="px-3 py-2">Pedido</th>
                  <th className="px-3 py-2">Posto de Serviço</th>
                  <th className="px-3 py-2">Material</th>
                  <th className="px-3 py-2 text-right">Qtd.</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entregasRows.map((r, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2">{String(r.data_entrega)}</td>
                    <td className="px-3 py-2 font-mono">#{String(r.entrega_id)}</td>
                    <td className="px-3 py-2 font-medium">{String(r.posto_nome)}</td>
                    <td className="px-3 py-2">{String(r.produto_nome)}</td>
                    <td className="px-3 py-2 text-right font-bold">
                      {String(r.quantidade)} {String(r.unidade)}
                    </td>
                    <td className="px-3 py-2">{String(r.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'estoque' && (
        <div className="space-y-3">
          <div className="no-print flex gap-2">
            {(['ALL', 'MINIMO', 'NEGATIVO'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setEstoqueFiltro(f)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  estoqueFiltro === f ? 'bg-emerald-600 text-white' : 'border border-slate-300 bg-white text-slate-700'
                }`}
              >
                {f === 'ALL' ? 'Todos' : f === 'MINIMO' ? 'Abaixo do Mínimo' : 'Saldo Negativo'}
              </button>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 uppercase">
                <tr>
                  <th className="px-3 py-2">Material</th>
                  <th className="px-3 py-2">Categoria</th>
                  <th className="px-3 py-2 text-right">Estoque Atual</th>
                  <th className="px-3 py-2 text-right">Mínimo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {estoqueRows.map((r, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 font-medium">{String(r.nome)}</td>
                    <td className="px-3 py-2">{String(r.categoria)}</td>
                    <td
                      className={`px-3 py-2 text-right font-bold ${
                        Number(r.estoque_atual) < 0 ? 'text-red-600' : 'text-slate-900'
                      }`}
                    >
                      {String(r.estoque_atual)} {String(r.unidade_padrao)}
                    </td>
                    <td className="px-3 py-2 text-right">{String(r.estoque_minimo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'kardex' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 uppercase">
              <tr>
                <th className="px-3 py-2">Data/Hora</th>
                <th className="px-3 py-2">Tipo</th>
                <th className="px-3 py-2">Material</th>
                <th className="px-3 py-2 text-right">Movimento</th>
                <th className="px-3 py-2 text-right">Saldo Pós</th>
                <th className="px-3 py-2">Motivo</th>
                <th className="px-3 py-2">Usuário</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {kardexRows.map((r, idx) => (
                <tr key={idx}>
                  <td className="px-3 py-2 text-slate-500">{String(r.criado_em)}</td>
                  <td className="px-3 py-2 font-semibold">{String(r.tipo)}</td>
                  <td className="px-3 py-2">{String(r.produto_nome)}</td>
                  <td
                    className={`px-3 py-2 text-right font-bold ${
                      Number(r.quantidade_delta) >= 0 ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {Number(r.quantidade_delta) > 0 ? `+${r.quantidade_delta}` : String(r.quantidade_delta)}
                  </td>
                  <td className="px-3 py-2 text-right">{String(r.saldo_posterior)}</td>
                  <td className="px-3 py-2 text-slate-600">{String(r.motivo)}</td>
                  <td className="px-3 py-2">{String(r.usuario_nome || '-')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
