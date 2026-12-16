import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  Grid3x3,
  LayoutGrid,
  List,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { findDuplicateOrSimilar } from '../lib/nameSimilarity';
import { consumeNdjsonStream, MAX_IMPORT_BYTES } from '../lib/ndjsonStream';
import { useAuth } from '../context/AuthContext';

interface Posto {
  id: number;
  nome: string;
  codigo: string;
  endereco_setor: string;
  responsavel: string;
  telefone: string;
  observacoes: string;
  ativo: boolean;
  criado_em?: string;
}

type StatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE';
type ViewMode = 'details' | 'small' | 'medium' | 'large';
const VIEW_MODE_STORAGE_KEY = 'sce_postos_view_mode';

interface ImportPostoPreviewItem {
  linha_origem: number;
  id: number | null;
  acao: 'ATUALIZAR' | 'NOVO' | 'ERRO';
  erro: string;
  nome_atual: string;
  similares: string[];
  nome: string;
  codigo: string;
  endereco_setor: string;
  responsavel: string;
  telefone: string;
  observacoes: string;
  ativo: boolean;
}

function loadSavedViewMode(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (v === 'details' || v === 'small' || v === 'medium' || v === 'large') return v;
  } catch {
    // ignore
  }
  return 'medium';
}

export function PostosPage() {
  const { user } = useAuth();
  const isAdmin = user?.tier === 'ADMIN';

  const [postos, setPostos] = useState<Posto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Filtros e visualização
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [viewMode, setViewMode] = useState<ViewMode>(loadSavedViewMode);

  // Formulário novo posto
  const [nome, setNome] = useState('');
  const [codigo, setCodigo] = useState('');
  const [responsavel, setResponsavel] = useState('');
  const [telefone, setTelefone] = useState('');
  const [endereco, setEndereco] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  // Modal de edição
  const [editing, setEditing] = useState<Posto | null>(null);
  const [editError, setEditError] = useState('');

  // Modal Importação XLSX em Stream (≤ 60 MB, gradual + pausável)
  const [impOpen, setImpOpen] = useState(false);
  const [impFileName, setImpFileName] = useState('');
  const [impStreaming, setImpStreaming] = useState(false);
  const [impConfirming, setImpConfirming] = useState(false);
  const [impPaused, setImpPaused] = useState(false);
  const [impItems, setImpItems] = useState<ImportPostoPreviewItem[]>([]);
  const [impResumo, setImpResumo] = useState({ total: 0, atualizar: 0, novos: 0, similares: 0, erros: 0 });
  const [impSaveProgress, setImpSaveProgress] = useState<{ processed: number; total: number } | null>(null);
  const [impError, setImpError] = useState('');
  const isPausedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  function changeViewMode(mode: ViewMode) {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  }

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const list = await apiFetch<Posto[]>('/api/postos?ativo=all');
      setPostos(list);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Erro ao carregar postos cadastrados.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Validação em tempo real (criação)
  const createCheck = useMemo(() => findDuplicateOrSimilar(nome, postos), [nome, postos]);

  // Validação em tempo real (edição)
  const editCheck = useMemo(
    () => (editing ? findDuplicateOrSimilar(editing.nome, postos, editing.id) : { exactDuplicate: null, similar: [] }),
    [editing, postos]
  );

  const filteredPostos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return postos.filter((p) => {
      if (statusFilter === 'ACTIVE' && !p.ativo) return false;
      if (statusFilter === 'INACTIVE' && p.ativo) return false;
      if (!q) return true;
      return (
        p.nome.toLowerCase().includes(q) ||
        (p.codigo || '').toLowerCase().includes(q) ||
        (p.responsavel || '').toLowerCase().includes(q) ||
        (p.endereco_setor || '').toLowerCase().includes(q) ||
        (p.telefone || '').toLowerCase().includes(q)
      );
    });
  }, [postos, search, statusFilter]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setMsg('');
    if (createCheck.exactDuplicate) {
      setError(`Já existe um posto cadastrado com este nome ("${createCheck.exactDuplicate.nome}").`);
      return;
    }

    try {
      await apiFetch('/api/postos', {
        method: 'POST',
        body: JSON.stringify({
          nome,
          codigo,
          endereco_setor: endereco,
          responsavel,
          telefone,
          observacoes,
        }),
      });
      setNome('');
      setCodigo('');
      setResponsavel('');
      setTelefone('');
      setEndereco('');
      setObservacoes('');
      setMsg('Posto de Serviço cadastrado com sucesso!');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar posto.');
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setEditError('');
    if (editCheck.exactDuplicate) {
      setEditError(`Já existe outro posto cadastrado com este nome ("${editCheck.exactDuplicate.nome}").`);
      return;
    }

    try {
      await apiFetch(`/api/postos/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          nome: editing.nome,
          codigo: editing.codigo,
          responsavel: editing.responsavel,
          telefone: editing.telefone,
          endereco_setor: editing.endereco_setor,
          observacoes: editing.observacoes,
          ativo: editing.ativo,
        }),
      });
      setEditing(null);
      setMsg('Posto de Serviço atualizado com sucesso!');
      await load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Erro ao atualizar posto.');
    }
  }

  async function handleReactivate(p: Posto) {
    setError('');
    setMsg('');
    await apiFetch(`/api/postos/${p.id}`, {
      method: 'PUT',
      body: JSON.stringify({ ativo: true }),
    });
    setMsg(`Posto "${p.nome}" reativado!`);
    await load();
  }

  async function handleDelete(id: number) {
    if (!confirm('Deseja excluir/inativar este posto de serviço?')) return;
    setError('');
    setMsg('');
    const res = await apiFetch<{ inativado?: boolean; message?: string }>(`/api/postos/${id}`, {
      method: 'DELETE',
    });
    setMsg(res.message || 'Posto removido com sucesso.');
    await load();
  }

  function togglePauseStream() {
    const next = !impPaused;
    isPausedRef.current = next;
    setImpPaused(next);
  }

  function cancelStream() {
    isPausedRef.current = false;
    setImpPaused(false);
    abortRef.current?.abort();
    setImpStreaming(false);
    setImpConfirming(false);
  }

  async function handleImportFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError('');
    setMsg('');
    if (file.size > MAX_IMPORT_BYTES) {
      setError('Arquivo excede o limite máximo de 60 MB por importação em stream.');
      return;
    }

    setImpFileName(file.name);
    setImpItems([]);
    setImpResumo({ total: 0, atualizar: 0, novos: 0, similares: 0, erros: 0 });
    setImpSaveProgress(null);
    setImpError('');
    setImpPaused(false);
    isPausedRef.current = false;
    setImpOpen(true);
    setImpStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const fd = new FormData();
    fd.append('arquivo', file);

    try {
      await consumeNdjsonStream<{
        type: string;
        resumo?: { total: number; atualizar: number; novos: number; similares: number; erros: number };
        itens?: ImportPostoPreviewItem[];
        error?: string;
      }>(
        '/api/postos/import/preview-stream',
        { method: 'POST', body: fd },
        {
          isPausedRef,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'batch' && ev.itens) {
              setImpItems((prev) => [...prev, ...ev.itens!]);
              if (ev.resumo) setImpResumo(ev.resumo);
            } else if (ev.type === 'done' && ev.resumo) {
              setImpResumo(ev.resumo);
            } else if (ev.type === 'error') {
              setImpError(ev.error || 'Erro ao processar planilha de postos.');
            }
          },
        }
      );
    } catch (ex) {
      if (!(ex instanceof DOMException && ex.name === 'AbortError')) {
        setImpError(ex instanceof Error ? ex.message : 'Erro durante a leitura em stream.');
      }
    } finally {
      setImpStreaming(false);
    }
  }

  async function handleConfirmImport() {
    const validItems = impItems.filter((i) => i.acao !== 'ERRO');
    if (validItems.length === 0) return;

    setImpError('');
    setImpConfirming(true);
    setImpPaused(false);
    isPausedRef.current = false;
    setImpSaveProgress({ processed: 0, total: validItems.length });

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      let summaryMsg = '';
      await consumeNdjsonStream<{
        type: string;
        processed?: number;
        total?: number;
        atualizados?: number;
        criados?: number;
        error?: string;
      }>(
        '/api/postos/import/confirm-stream',
        {
          method: 'POST',
          body: JSON.stringify({
            itens: validItems.map((i) => ({
              id: i.id,
              acao: i.acao,
              nome: i.nome,
              codigo: i.codigo,
              endereco_setor: i.endereco_setor,
              responsavel: i.responsavel,
              telefone: i.telefone,
              observacoes: i.observacoes,
              ativo: i.ativo,
            })),
          }),
        },
        {
          isPausedRef,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'progress') {
              setImpSaveProgress({ processed: ev.processed || 0, total: ev.total || validItems.length });
            } else if (ev.type === 'done') {
              summaryMsg = `Importação de postos concluída: ${ev.atualizados || 0} atualizado(s) e ${ev.criados || 0} novo(s).`;
            } else if (ev.type === 'error') {
              setImpError(ev.error || 'Erro ao confirmar importação de postos.');
            }
          },
        }
      );

      if (summaryMsg) {
        setImpOpen(false);
        setMsg(summaryMsg);
        await load();
      }
    } catch (ex) {
      if (!(ex instanceof DOMException && ex.name === 'AbortError')) {
        setImpError(ex instanceof Error ? ex.message : 'Erro ao gravar postos importados.');
      }
    } finally {
      setImpConfirming(false);
    }
  }

  const exportUrl = `/api/postos/export/xlsx?q=${encodeURIComponent(search)}&ativo=${
    statusFilter === 'ACTIVE' ? '1' : 'all'
  }`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Postos de Serviço</h2>
          <p className="text-sm text-slate-500">
            Cadastre, visualize, exporte e importe os destinos disponíveis para separação e entrega de materiais.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={exportUrl}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" /> Exportar XLSX
          </a>
          {isAdmin && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              <FileUp className="h-4 w-4" /> Importar XLSX
              <input type="file" accept=".xlsx" onChange={handleImportFileSelected} className="hidden" />
            </label>
          )}
        </div>
      </div>

      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{msg}</div>}

      {/* Formulário de Novo Posto */}
      <form
        onSubmit={handleAdd}
        className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-6"
      >
        <div className="col-span-full text-xs font-bold text-slate-600 uppercase">Cadastrar Novo Posto</div>

        {error && (
          <div role="alert" className="col-span-full rounded-lg bg-red-50 p-2.5 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        {createCheck.exactDuplicate && (
          <div
            role="alert"
            className="col-span-full flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs font-semibold text-red-800"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
            <span>
              Duplicidade bloqueada: já existe um posto cadastrado com o nome &quot;{createCheck.exactDuplicate.nome}&quot;.
            </span>
          </div>
        )}

        {!createCheck.exactDuplicate && createCheck.similar.length > 0 && (
          <div
            role="status"
            className="col-span-full flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs font-medium text-amber-900"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              Atenção — nome parecido com posto(s) já cadastrado(s):{' '}
              <strong>{createCheck.similar.map((s) => s.nome).join(', ')}</strong>. Verifique se não é duplicidade antes de salvar.
            </span>
          </div>
        )}

        <input
          required
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          placeholder="Nome do Posto *"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-2"
        />
        <input
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          placeholder="Código / Sigla"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          value={responsavel}
          onChange={(e) => setResponsavel(e.target.value)}
          placeholder="Responsável"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          value={telefone}
          onChange={(e) => setTelefone(e.target.value)}
          placeholder="Telefone"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={Boolean(createCheck.exactDuplicate)}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-4 w-4" /> Adicionar
        </button>
        <input
          value={endereco}
          onChange={(e) => setEndereco(e.target.value)}
          placeholder="Endereço / Setor (opcional)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-3"
        />
        <input
          value={observacoes}
          onChange={(e) => setObservacoes(e.target.value)}
          placeholder="Observações (opcional)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-3"
        />
      </form>

      {/* Seção de Listagem dos Postos Criados */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-slate-900">
              Postos Cadastrados ({filteredPostos.length}
              {filteredPostos.length !== postos.length ? ` de ${postos.length}` : ''})
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute top-2.5 left-2.5 h-4 w-4 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar posto..."
                className="rounded-lg border border-slate-300 py-1.5 pr-3 pl-8 text-sm"
              />
            </div>
            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
              {(
                [
                  ['ALL', 'Todos'],
                  ['ACTIVE', 'Ativos'],
                  ['INACTIVE', 'Inativos'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`rounded-md px-2.5 py-1 ${
                    statusFilter === key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div
              role="group"
              aria-label="Modo de visualização de postos"
              className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold shadow-2xs"
            >
              {(
                [
                  ['details', 'Detalhes', List],
                  ['small', 'Ícones Pequenos', Grid3x3],
                  ['medium', 'Ícones Médios', LayoutGrid],
                  ['large', 'Ícones Grandes', Square],
                ] as const
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={viewMode === mode}
                  onClick={() => changeViewMode(mode)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                    viewMode === mode ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                  title={label}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {loadError && (
          <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {loadError}
          </div>
        )}

        {loading ? (
          <p className="py-6 text-center text-sm text-slate-500">Carregando postos cadastrados...</p>
        ) : filteredPostos.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">
            {postos.length === 0
              ? 'Nenhum posto de serviço cadastrado ainda. Utilize o formulário acima para criar o primeiro.'
              : 'Nenhum posto encontrado com os filtros aplicados.'}
          </p>
        ) : (
          <>
            {/* MODO 1: DETALHES (Tabela) */}
            {viewMode === 'details' && (
              <div data-testid="postos-view-details" className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 uppercase">
                    <tr>
                      <th className="px-3 py-2">ID</th>
                      <th className="px-3 py-2">Posto</th>
                      <th className="px-3 py-2">Código</th>
                      <th className="px-3 py-2">Responsável</th>
                      <th className="px-3 py-2">Telefone</th>
                      <th className="px-3 py-2">Endereço / Setor</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPostos.map((p) => (
                      <tr key={p.id} className={p.ativo ? 'hover:bg-slate-50' : 'bg-slate-50 opacity-75'}>
                        <td className="px-3 py-2 font-mono font-bold text-slate-500">#{p.id}</td>
                        <td className="px-3 py-2 font-semibold text-slate-900">{p.nome}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{p.codigo || '-'}</td>
                        <td className="px-3 py-2 text-slate-600">{p.responsavel || '-'}</td>
                        <td className="px-3 py-2 text-slate-600">{p.telefone || '-'}</td>
                        <td className="px-3 py-2 text-slate-500">{p.endereco_setor || '-'}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              p.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {p.ativo ? 'Ativo' : 'Inativo'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditing({ ...p });
                                setEditError('');
                              }}
                              className="rounded p-1.5 text-blue-600 hover:bg-blue-50"
                              title="Editar posto"
                              aria-label={`Editar ${p.nome}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            {!p.ativo && (
                              <button
                                type="button"
                                onClick={() => void handleReactivate(p)}
                                className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50"
                                title="Reativar posto"
                                aria-label={`Reativar ${p.nome}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDelete(p.id)}
                              className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                              title="Excluir/Inativar"
                              aria-label={`Excluir ${p.nome}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* MODO 2: ÍCONES PEQUENOS */}
            {viewMode === 'small' && (
              <div
                data-testid="postos-view-small"
                className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
              >
                {filteredPostos.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => {
                      setEditing({ ...p });
                      setEditError('');
                    }}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 hover:border-emerald-400 ${
                      p.ativo ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-75'
                    }`}
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-600">
                      <Building2 className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-slate-900">
                        <span className="mr-1 font-mono text-[10px] text-slate-400">#{p.id}</span>
                        {p.nome}
                      </p>
                      <span
                        className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          p.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {p.codigo || (p.ativo ? 'Ativo' : 'Inativo')}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* MODO 3: ÍCONES MÉDIOS */}
            {viewMode === 'medium' && (
              <div data-testid="postos-view-medium" className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredPostos.map((p) => (
                  <div
                    key={p.id}
                    className={`flex items-start justify-between gap-3 rounded-xl border p-4 ${
                      p.ativo ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-80'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                        <Building2 className="h-5 w-5" />
                      </div>
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
                            #{p.id}
                          </span>
                          <p className="font-semibold text-slate-900">{p.nome}</p>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              p.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {p.ativo ? 'Ativo' : 'Inativo'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">
                          {p.codigo && <strong>{p.codigo}</strong>}
                          {p.codigo && ' · '}
                          Resp.: {p.responsavel || 'Não informado'}
                          {p.telefone && ` · Tel.: ${p.telefone}`}
                        </p>
                        {p.endereco_setor && <p className="text-xs text-slate-500">Setor/End.: {p.endereco_setor}</p>}
                        {p.observacoes && <p className="text-xs text-slate-500 italic">Obs.: {p.observacoes}</p>}
                        {p.criado_em && <p className="text-[11px] text-slate-400">Criado em: {p.criado_em}</p>}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing({ ...p });
                          setEditError('');
                        }}
                        className="rounded-lg p-2 text-blue-600 hover:bg-blue-50"
                        title="Editar posto"
                        aria-label={`Editar ${p.nome}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      {!p.ativo && (
                        <button
                          type="button"
                          onClick={() => void handleReactivate(p)}
                          className="rounded-lg p-2 text-emerald-600 hover:bg-emerald-50"
                          title="Reativar posto"
                          aria-label={`Reativar ${p.nome}`}
                        >
                          <RotateCcw className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(p.id)}
                        className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        title="Excluir/Inativar"
                        aria-label={`Excluir ${p.nome}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* MODO 4: ÍCONES GRANDES */}
            {viewMode === 'large' && (
              <div
                data-testid="postos-view-large"
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
              >
                {filteredPostos.map((p) => (
                  <div
                    key={p.id}
                    className={`flex flex-col justify-between overflow-hidden rounded-xl border shadow-2xs ${
                      p.ativo ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-80'
                    }`}
                  >
                    <div className="flex items-center justify-between bg-slate-100 px-4 py-4">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white text-slate-700 shadow-2xs">
                          <Building2 className="h-6 w-6" />
                        </div>
                        <div>
                          <span className="font-mono text-xs font-bold text-slate-500">#{p.id}</span>
                          {p.codigo && <p className="text-xs font-bold text-slate-700">{p.codigo}</p>}
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          p.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {p.ativo ? 'Ativo' : 'Inativo'}
                      </span>
                    </div>
                    <div className="space-y-1 p-4">
                      <h4 className="text-base font-bold text-slate-900">{p.nome}</h4>
                      <p className="text-xs text-slate-600">
                        Resp.: {p.responsavel || 'Não informado'}
                        {p.telefone && ` · Tel.: ${p.telefone}`}
                      </p>
                      {p.endereco_setor && <p className="text-xs text-slate-500">Setor/End.: {p.endereco_setor}</p>}
                      {p.observacoes && <p className="text-xs text-slate-500 italic">Obs.: {p.observacoes}</p>}
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2.5 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setEditing({ ...p });
                          setEditError('');
                        }}
                        className="font-semibold text-blue-600 hover:underline"
                      >
                        Editar
                      </button>
                      {!p.ativo && (
                        <button
                          type="button"
                          onClick={() => void handleReactivate(p)}
                          className="font-semibold text-emerald-600 hover:underline"
                        >
                          Reativar
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(p.id)}
                        className="font-semibold text-red-600 hover:underline"
                      >
                        Excluir
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Modal de Edição de Posto */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="mb-4 text-lg font-bold text-slate-900">Editar Posto de Serviço</h3>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              {editError && (
                <div role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                  {editError}
                </div>
              )}
              {editCheck.exactDuplicate && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs font-semibold text-red-800"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
                  <span>
                    Já existe outro posto cadastrado com este nome (&quot;{editCheck.exactDuplicate.nome}&quot;).
                  </span>
                </div>
              )}
              {!editCheck.exactDuplicate && editCheck.similar.length > 0 && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs font-medium text-amber-900"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    Nome parecido com: <strong>{editCheck.similar.map((s) => s.nome).join(', ')}</strong>.
                  </span>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Nome do Posto *</label>
                <input
                  required
                  value={editing.nome}
                  onChange={(e) => setEditing({ ...editing, nome: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Código / Sigla</label>
                  <input
                    value={editing.codigo || ''}
                    onChange={(e) => setEditing({ ...editing, codigo: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Telefone</label>
                  <input
                    value={editing.telefone || ''}
                    onChange={(e) => setEditing({ ...editing, telefone: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Responsável</label>
                <input
                  value={editing.responsavel || ''}
                  onChange={(e) => setEditing({ ...editing, responsavel: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Endereço / Setor</label>
                <input
                  value={editing.endereco_setor || ''}
                  onChange={(e) => setEditing({ ...editing, endereco_setor: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Observações</label>
                <input
                  value={editing.observacoes || ''}
                  onChange={(e) => setEditing({ ...editing, observacoes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={editing.ativo}
                  onChange={(e) => setEditing({ ...editing, ativo: e.target.checked })}
                />
                Posto ativo
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={Boolean(editCheck.exactDuplicate)}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Salvar Alterações
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal Importação XLSX em Stream (≤ 60 MB, exibição gradual + Pausar/Retomar/Cancelar) */}
      {impOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Importar Postos de Serviço (Stream ≤ 60 MB) — {impFileName}
                </h3>
                <p className="text-xs text-slate-500">
                  {impStreaming
                    ? impPaused
                      ? 'Leitura pausada — clique em Retomar para continuar recebendo os postos.'
                      : 'Lendo postos gradualmente em stream para manter o sistema leve...'
                    : impConfirming
                      ? `Gravando postos no banco em lotes graduais (${impSaveProgress?.processed ?? 0}/${impSaveProgress?.total ?? 0})...`
                      : 'Conferência concluída. Revise as ações (ATUALIZAR por ID vs NOVO) antes de confirmar.'}
                </p>
              </div>
              {(impStreaming || impConfirming) && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={togglePauseStream}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                  >
                    {impPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    {impPaused ? 'Retomar' : 'Pausar'}
                  </button>
                  <button
                    type="button"
                    onClick={cancelStream}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancelar
                  </button>
                </div>
              )}
            </div>

            {impError && (
              <div role="alert" className="mb-3 rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                {impError}
              </div>
            )}

            <div className="mb-3 grid grid-cols-2 gap-2 text-center text-xs sm:grid-cols-5">
              <div className="rounded-lg bg-slate-100 p-2">
                <p className="text-slate-500">Lidos</p>
                <p className="text-base font-bold text-slate-900">{impResumo.total}</p>
              </div>
              <div className="rounded-lg bg-blue-50 p-2">
                <p className="text-blue-700">Atualizações (ID)</p>
                <p className="text-base font-bold text-blue-800">{impResumo.atualizar}</p>
              </div>
              <div className="rounded-lg bg-emerald-50 p-2">
                <p className="text-emerald-700">Novos Postos</p>
                <p className="text-base font-bold text-emerald-800">{impResumo.novos}</p>
              </div>
              <div className="rounded-lg bg-amber-50 p-2">
                <p className="text-amber-700">Nomes Parecidos</p>
                <p className="text-base font-bold text-amber-800">{impResumo.similares}</p>
              </div>
              <div className="rounded-lg bg-red-50 p-2">
                <p className="text-red-700">Erros</p>
                <p className="text-base font-bold text-red-800">{impResumo.erros}</p>
              </div>
            </div>

            <div className="flex-1 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase">
                  <tr>
                    <th className="px-2.5 py-2">Ação</th>
                    <th className="px-2.5 py-2">ID</th>
                    <th className="px-2.5 py-2">Nome</th>
                    <th className="px-2.5 py-2">Código</th>
                    <th className="px-2.5 py-2">Responsável</th>
                    <th className="px-2.5 py-2">Observação / Aviso</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {impItems.map((it, idx) => (
                    <tr key={idx}>
                      <td className="px-2.5 py-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            it.acao === 'ATUALIZAR'
                              ? 'bg-blue-100 text-blue-800'
                              : it.acao === 'NOVO'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-red-100 text-red-700'
                          }`}
                        >
                          {it.acao}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono">{it.id ? `#${it.id}` : 'Novo'}</td>
                      <td className="px-2.5 py-1.5 font-medium">{it.nome}</td>
                      <td className="px-2.5 py-1.5 font-mono text-slate-600">{it.codigo || '-'}</td>
                      <td className="px-2.5 py-1.5 text-slate-600">{it.responsavel || '-'}</td>
                      <td className="px-2.5 py-1.5 text-[11px]">
                        {it.erro ? (
                          <span className="font-semibold text-red-600">{it.erro}</span>
                        ) : it.similares?.length > 0 ? (
                          <span className="font-medium text-amber-700">
                            Parecido com: {it.similares.join(', ')}
                          </span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-3 flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                disabled={impStreaming || impConfirming}
                onClick={() => setImpOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"
              >
                Fechar
              </button>
              <button
                type="button"
                disabled={impStreaming || impConfirming || impResumo.atualizar + impResumo.novos === 0}
                onClick={() => void handleConfirmImport()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" /> Confirmar Importação ({impResumo.atualizar + impResumo.novos})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
