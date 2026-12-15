import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  Pause,
  Pencil,
  Play,
  Plus,
  Printer,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { consumeNdjsonStream, MAX_IMPORT_BYTES } from '../lib/ndjsonStream';

type Tab = 'entregas' | 'estoque' | 'kardex';

interface ImportacaoSummary {
  id: number;
  nome_arquivo: string;
  status: string;
  baixar_estoque: boolean;
  total_itens: number;
  criado_em: string;
  atualizado_em: string;
}

interface ImportacaoItemRow {
  id?: number;
  linha_origem?: number;
  pedido_ref: string;
  data_entrega: string;
  status_entrega: 'EM_SEPARACAO' | 'PRONTO_PARA_ENTREGA' | 'IMPRESSO' | 'ENTREGUE';
  posto_nome: string;
  produto_nome: string;
  unidade: string;
  quantidade: number;
  separador_nome: string;
  recebido_por: string;
  posto_novo?: boolean;
  posto_similares?: string[];
  produto_novo?: boolean;
}

interface ImportacaoDetail {
  id: number;
  nome_arquivo: string;
  status: string;
  baixar_estoque: boolean;
  observacoes: string;
  itens: ImportacaoItemRow[];
}

export function ReportsPage() {
  const { user } = useAuth();
  const isAdmin = user?.tier === 'ADMIN';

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

  // Importações XLSX Pendentes (Admin)
  const [importacoes, setImportacoes] = useState<ImportacaoSummary[]>([]);
  const [editingImp, setEditingImp] = useState<ImportacaoDetail | null>(null);
  const [impMsg, setImpMsg] = useState('');
  const [impErr, setImpErr] = useState('');
  const [impBusy, setImpBusy] = useState(false);
  const [impStreaming, setImpStreaming] = useState(false);
  const [impPaused, setImpPaused] = useState(false);
  const impPausedRef = useRef(false);
  const impAbortRef = useRef<AbortController | null>(null);

  async function loadPostos() {
    try {
      setPostos(await apiFetch<Array<{ id: number; nome: string }>>('/api/postos?ativo=all'));
    } catch {
      // ignore
    }
  }

  async function loadImportacoes() {
    if (!isAdmin) return;
    try {
      setImportacoes(await apiFetch<ImportacaoSummary[]>('/api/reports/entregas/importacoes'));
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadPostos();
    void loadImportacoes();
  }, [isAdmin]);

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

  const pendentes = importacoes.filter((i) => i.status === 'PENDENTE');

  async function handleUploadXlsx(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImpErr('');
    setImpMsg('');

    if (file.size > MAX_IMPORT_BYTES) {
      setImpErr('Arquivo excede o limite máximo de 60 MB por importação em stream.');
      return;
    }

    setImpBusy(true);
    setImpStreaming(true);
    setImpPaused(false);
    impPausedRef.current = false;

    const ctrl = new AbortController();
    impAbortRef.current = ctrl;

    const fd = new FormData();
    fd.append('arquivo', file);

    try {
      let createdId = 0;
      await consumeNdjsonStream<{
        type: string;
        id?: number;
        nome_arquivo?: string;
        itens?: ImportacaoItemRow[];
        error?: string;
      }>(
        '/api/reports/entregas/importacoes/upload-stream',
        { method: 'POST', body: fd },
        {
          isPausedRef: impPausedRef,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'start' && ev.id) {
              createdId = ev.id;
              setEditingImp({
                id: ev.id,
                nome_arquivo: ev.nome_arquivo || file.name,
                status: 'PENDENTE',
                baixar_estoque: false,
                observacoes: '',
                itens: [],
              });
            } else if (ev.type === 'batch' && ev.itens) {
              setEditingImp((prev) =>
                prev ? { ...prev, itens: [...prev.itens, ...ev.itens!] } : prev
              );
            } else if (ev.type === 'error') {
              setImpErr(ev.error || 'Erro ao ler planilha XLSX em stream.');
            }
          },
        }
      );

      await loadImportacoes();
      if (createdId) {
        setImpMsg(
          `Planilha "${file.name}" carregada gradualmente como pendência (#${createdId}). Revise item a item e salve o rascunho ou clique em Salvar Baixa.`
        );
      }
    } catch (ex) {
      if (!(ex instanceof DOMException && ex.name === 'AbortError')) {
        setImpErr(ex instanceof Error ? ex.message : 'Erro ao importar planilha XLSX.');
      }
    } finally {
      setImpBusy(false);
      setImpStreaming(false);
      impPausedRef.current = false;
      setImpPaused(false);
    }
  }

  async function openPendingImport(id: number) {
    setImpErr('');
    const detail = await apiFetch<ImportacaoDetail>(`/api/reports/entregas/importacoes/${id}`);
    setEditingImp(detail);
  }

  function updateImpItem(idx: number, patch: Partial<ImportacaoItemRow>) {
    if (!editingImp) return;
    const next = [...editingImp.itens];
    next[idx] = { ...next[idx], ...patch };
    setEditingImp({ ...editingImp, itens: next });
  }

  function addImpRow() {
    if (!editingImp) return;
    setEditingImp({
      ...editingImp,
      itens: [
        ...editingImp.itens,
        {
          pedido_ref: '',
          data_entrega: new Date().toISOString().slice(0, 10),
          status_entrega: 'ENTREGUE',
          posto_nome: '',
          produto_nome: '',
          unidade: 'UN',
          quantidade: 1,
          separador_nome: '',
          recebido_por: '',
        },
      ],
    });
  }

  async function handleSaveDraft() {
    if (!editingImp) return;
    setImpErr('');
    setImpMsg('');
    setImpBusy(true);
    try {
      const res = await apiFetch<{ importacao: ImportacaoDetail }>(
        `/api/reports/entregas/importacoes/${editingImp.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            baixar_estoque: editingImp.baixar_estoque,
            observacoes: editingImp.observacoes || '',
            itens: editingImp.itens.map((it) => ({
              ...it,
              quantidade: Number(it.quantidade) || 0,
            })),
          }),
        }
      );
      setEditingImp(res.importacao);
      await loadImportacoes();
      setImpMsg(`Rascunho da importação #${editingImp.id} salvo! Você pode fechar e continuar editando depois.`);
    } catch (ex) {
      setImpErr(ex instanceof Error ? ex.message : 'Erro ao salvar rascunho.');
    } finally {
      setImpBusy(false);
    }
  }

  async function handleConfirmBaixa() {
    if (!editingImp) return;
    setImpErr('');
    setImpMsg('');
    setImpBusy(true);
    try {
      // Primeiro salva eventuais edições pendentes no rascunho
      await apiFetch(`/api/reports/entregas/importacoes/${editingImp.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          baixar_estoque: editingImp.baixar_estoque,
          observacoes: editingImp.observacoes || '',
          itens: editingImp.itens.map((it) => ({
            ...it,
            quantidade: Number(it.quantidade) || 0,
          })),
        }),
      });

      const res = await apiFetch<{
        entregas_criadas: number;
        itens_importados: number;
        postos_criados: number;
        produtos_criados: number;
        baixou_estoque: boolean;
      }>(`/api/reports/entregas/importacoes/${editingImp.id}/confirmar`, {
        method: 'POST',
        body: JSON.stringify({ baixar_estoque: editingImp.baixar_estoque }),
      });

      setEditingImp(null);
      await Promise.all([loadImportacoes(), loadPostos(), loadCurrentTab()]);
      setImpMsg(
        `Baixa concluída! ${res.itens_importados} item(ns) em ${res.entregas_criadas} entrega(s) importado(s)` +
          `${res.postos_criados ? `, ${res.postos_criados} posto(s) criado(s)` : ''}` +
          `${res.produtos_criados ? `, ${res.produtos_criados} produto(s) criado(s)` : ''}` +
          `${res.baixou_estoque ? ' (estoque baixado).' : ' (apenas histórico — estoque mantido).'}`
      );
    } catch (ex) {
      setImpErr(ex instanceof Error ? ex.message : 'Erro ao confirmar baixa da importação.');
    } finally {
      setImpBusy(false);
    }
  }

  async function handleDeletePending(id: number) {
    if (!confirm(`Descartar a importação pendente #${id}?`)) return;
    await apiFetch(`/api/reports/entregas/importacoes/${id}`, { method: 'DELETE' });
    if (editingImp?.id === id) setEditingImp(null);
    await loadImportacoes();
    setImpMsg(`Importação pendente #${id} descartada.`);
  }

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Relatórios</h2>
          <p className="text-sm text-slate-500">
            Filtros por posto e período, impressão A4, exportação e importação XLSX (Excel).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" /> Imprimir
          </button>
          {tab === 'entregas' && isAdmin && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              <FileUp className="h-4 w-4" /> Importar XLSX
              <input
                type="file"
                accept=".xlsx"
                disabled={impBusy}
                onChange={handleUploadXlsx}
                className="hidden"
              />
            </label>
          )}
          <a
            href={xlsxUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <FileSpreadsheet className="h-4 w-4" /> Exportar XLSX
          </a>
        </div>
      </div>

      {impErr && (
        <div role="alert" className="no-print rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {impErr}
        </div>
      )}
      {impMsg && (
        <div className="no-print rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{impMsg}</div>
      )}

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
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${
              tab === key ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Painel de Importações Pendentes (Admin, aba Entregas) */}
      {tab === 'entregas' && isAdmin && pendentes.length > 0 && (
        <div className="no-print rounded-xl border-2 border-amber-300 bg-amber-50 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Importações XLSX Pendentes de Revisão ({pendentes.length})</span>
          </div>
          <div className="divide-y divide-amber-200">
            {pendentes.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                <div>
                  <span className="font-bold text-slate-900">
                    #{p.id} — {p.nome_arquivo}
                  </span>{' '}
                  <span className="text-slate-600">
                    ({p.total_itens} item(ns) · atualizado em {p.atualizado_em})
                  </span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void openPendingImport(p.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Continuar Edição
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeletePending(p.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Descartar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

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
                type="button"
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

      {/* Modal Editor de Importação Pendente (Item a Item) */}
      {editingImp && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Revisar Importação Pendente #{editingImp.id} — {editingImp.nome_arquivo}
                </h3>
                <p className="text-xs text-slate-500">
                  {impStreaming
                    ? impPaused
                      ? `Leitura em stream pausada (${editingImp.itens.length} itens carregados) — clique em Retomar.`
                      : `Carregando itens gradualmente em stream (${editingImp.itens.length} lidos)...`
                    : 'Edite item a item, salve como rascunho para continuar depois ou clique em Salvar Baixa quando tudo estiver conferido.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {impStreaming && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !impPaused;
                        impPausedRef.current = next;
                        setImpPaused(next);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                    >
                      {impPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                      {impPaused ? 'Retomar' : 'Pausar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        impPausedRef.current = false;
                        setImpPaused(false);
                        impAbortRef.current?.abort();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Cancelar
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={impStreaming}
                  onClick={addImpRow}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Adicionar Linha
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase">
                  <tr>
                    <th className="px-2 py-2">Pedido #</th>
                    <th className="px-2 py-2">Data *</th>
                    <th className="px-2 py-2">Status</th>
                    <th className="px-2 py-2">Posto de Serviço *</th>
                    <th className="px-2 py-2">Material *</th>
                    <th className="px-2 py-2">UN</th>
                    <th className="px-2 py-2">Qtd. *</th>
                    <th className="px-2 py-2">Recebido por</th>
                    <th className="px-2 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {editingImp.itens.map((it, idx) => (
                    <tr key={idx} className="align-top">
                      <td className="px-1.5 py-2">
                        <input
                          value={it.pedido_ref}
                          onChange={(e) => updateImpItem(idx, { pedido_ref: e.target.value })}
                          className="w-20 rounded border border-slate-300 px-1.5 py-1"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          type="date"
                          value={it.data_entrega}
                          onChange={(e) => updateImpItem(idx, { data_entrega: e.target.value })}
                          className="rounded border border-slate-300 px-1.5 py-1"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <select
                          value={it.status_entrega}
                          onChange={(e) =>
                            updateImpItem(idx, {
                              status_entrega: e.target.value as ImportacaoItemRow['status_entrega'],
                            })
                          }
                          className="rounded border border-slate-300 px-1.5 py-1"
                        >
                          <option value="ENTREGUE">ENTREGUE</option>
                          <option value="IMPRESSO">IMPRESSO</option>
                          <option value="PRONTO_PARA_ENTREGA">PRONTO_PARA_ENTREGA</option>
                        </select>
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          value={it.posto_nome}
                          onChange={(e) => updateImpItem(idx, { posto_nome: e.target.value })}
                          className="w-40 rounded border border-slate-300 px-1.5 py-1"
                        />
                        {it.posto_novo && (
                          <div className="mt-0.5 text-[10px] font-semibold text-blue-700">
                            NOVO posto será criado
                          </div>
                        )}
                        {it.posto_similares && it.posto_similares.length > 0 && (
                          <div className="mt-0.5 text-[10px] font-semibold text-amber-700">
                            Parecido com: {it.posto_similares.join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          value={it.produto_nome}
                          onChange={(e) => updateImpItem(idx, { produto_nome: e.target.value })}
                          className="w-48 rounded border border-slate-300 px-1.5 py-1"
                        />
                        {it.produto_novo && (
                          <div className="mt-0.5 text-[10px] font-semibold text-blue-700">
                            NOVO material será criado
                          </div>
                        )}
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          value={it.unidade}
                          onChange={(e) => updateImpItem(idx, { unidade: e.target.value.toUpperCase() })}
                          className="w-14 rounded border border-slate-300 px-1.5 py-1 uppercase"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          type="number"
                          step="any"
                          min="0.01"
                          value={it.quantidade}
                          onChange={(e) => updateImpItem(idx, { quantidade: Number(e.target.value) })}
                          className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right font-bold"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          value={it.recebido_por}
                          onChange={(e) => updateImpItem(idx, { recebido_por: e.target.value })}
                          className="w-28 rounded border border-slate-300 px-1.5 py-1"
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingImp({
                              ...editingImp,
                              itens: editingImp.itens.filter((_, i) => i !== idx),
                            })
                          }
                          className="rounded p-1 text-red-500 hover:bg-red-50"
                          title="Remover linha"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-3 space-y-3 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={editingImp.baixar_estoque}
                    onChange={(e) => setEditingImp({ ...editingImp, baixar_estoque: e.target.checked })}
                  />
                  Também baixar as quantidades do saldo atual de estoque (desmarcado = apenas histórico de relatório)
                </label>
                <input
                  value={editingImp.observacoes || ''}
                  onChange={(e) => setEditingImp({ ...editingImp, observacoes: e.target.value })}
                  placeholder="Observações da importação (opcional)..."
                  className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingImp(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
                >
                  Fechar
                </button>
                <button
                  type="button"
                  disabled={impBusy || editingImp.itens.length === 0}
                  onClick={() => void handleSaveDraft()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-900 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" /> Salvar Rascunho
                </button>
                <button
                  type="button"
                  disabled={impBusy || editingImp.itens.length === 0}
                  onClick={() => void handleConfirmBaixa()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" /> Salvar Baixa
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
