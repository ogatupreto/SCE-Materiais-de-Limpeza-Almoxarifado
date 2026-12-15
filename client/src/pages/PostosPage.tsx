import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { findDuplicateOrSimilar } from '../lib/nameSimilarity';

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

export function PostosPage() {
  const [postos, setPostos] = useState<Posto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Filtros
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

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

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Postos de Serviço</h2>
        <p className="text-sm text-slate-500">
          Cadastre, visualize e gerencie todos os destinos disponíveis para separação e entrega de materiais.
        </p>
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
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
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
    </div>
  );
}
