import React, { useMemo, useState } from 'react';
import { AlertTriangle, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { findDuplicateOrSimilar } from '../lib/nameSimilarity';

export interface TipoMaterial {
  id: number;
  nome: string;
  estoque_minimo: number;
  unidade_padrao: string;
  ativo: boolean;
  total_produtos: number;
  estoque_total: number;
  abaixo_minimo: boolean;
}

interface TiposMaterialModalProps {
  tipos: TipoMaterial[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}

export function TiposMaterialModal({ tipos, onClose, onChanged }: TiposMaterialModalProps) {
  const [novoTipoNome, setNovoTipoNome] = useState('');
  const [novoTipoMinimo, setNovoTipoMinimo] = useState('0');
  const [novoTipoUnidade, setNovoTipoUnidade] = useState('UN');
  const [editingTipo, setEditingTipo] = useState<TipoMaterial | null>(null);
  const [tipoMsg, setTipoMsg] = useState('');
  const [tipoErr, setTipoErr] = useState('');

  const createTipoCheck = useMemo(() => findDuplicateOrSimilar(novoTipoNome, tipos), [novoTipoNome, tipos]);
  const editTipoCheck = useMemo(
    () => (editingTipo ? findDuplicateOrSimilar(editingTipo.nome, tipos, editingTipo.id) : { exactDuplicate: null, similar: [] }),
    [editingTipo, tipos]
  );

  async function handleCreateTipo(e: React.FormEvent) {
    e.preventDefault();
    setTipoErr('');
    setTipoMsg('');
    if (createTipoCheck.exactDuplicate) {
      setTipoErr(`Já existe um tipo cadastrado com este nome ("${createTipoCheck.exactDuplicate.nome}").`);
      return;
    }
    try {
      await apiFetch('/api/tipos-material', {
        method: 'POST',
        body: JSON.stringify({
          nome: novoTipoNome,
          estoque_minimo: Number(novoTipoMinimo) || 0,
          unidade_padrao: novoTipoUnidade || 'UN',
        }),
      });
      setNovoTipoNome('');
      setNovoTipoMinimo('0');
      setNovoTipoUnidade('UN');
      setTipoMsg('Tipo de Material cadastrado com sucesso!');
      await onChanged();
    } catch (err) {
      setTipoErr(err instanceof Error ? err.message : 'Erro ao cadastrar tipo de material.');
    }
  }

  async function handleUpdateTipo(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTipo) return;
    setTipoErr('');
    setTipoMsg('');
    if (editTipoCheck.exactDuplicate) {
      setTipoErr(`Já existe outro tipo com este nome ("${editTipoCheck.exactDuplicate.nome}").`);
      return;
    }
    try {
      await apiFetch(`/api/tipos-material/${editingTipo.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          nome: editingTipo.nome,
          estoque_minimo: Number(editingTipo.estoque_minimo) || 0,
          unidade_padrao: editingTipo.unidade_padrao || 'UN',
          ativo: editingTipo.ativo,
        }),
      });
      setEditingTipo(null);
      setTipoMsg('Tipo de Material atualizado com sucesso!');
      await onChanged();
    } catch (err) {
      setTipoErr(err instanceof Error ? err.message : 'Erro ao atualizar tipo de material.');
    }
  }

  async function handleReactivateTipo(t: TipoMaterial) {
    setTipoErr('');
    setTipoMsg('');
    await apiFetch(`/api/tipos-material/${t.id}`, {
      method: 'PUT',
      body: JSON.stringify({ ativo: true }),
    });
    setTipoMsg(`Tipo "${t.nome}" reativado!`);
    await onChanged();
  }

  async function handleDeleteTipo(t: TipoMaterial) {
    if (!confirm(`Deseja excluir/inativar o tipo "${t.nome}"?`)) return;
    setTipoErr('');
    setTipoMsg('');
    const res = await apiFetch<{ message?: string }>(`/api/tipos-material/${t.id}`, { method: 'DELETE' });
    setTipoMsg(res.message || 'Tipo removido com sucesso.');
    if (editingTipo?.id === t.id) setEditingTipo(null);
    await onChanged();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Configurar Tipos de Material</h3>
            <p className="text-xs text-slate-500">
              Agrupe produtos equivalentes sob o mesmo tipo para controlar o estoque mínimo consolidado do grupo.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Fechar modal de tipos"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {tipoMsg && <div className="mb-3 rounded-lg bg-emerald-50 p-2.5 text-xs font-medium text-emerald-800">{tipoMsg}</div>}
        {tipoErr && (
          <div role="alert" className="mb-3 rounded-lg bg-red-50 p-2.5 text-xs font-medium text-red-700">
            {tipoErr}
          </div>
        )}

        {/* Formulário de Novo Tipo */}
        <form
          onSubmit={handleCreateTipo}
          className="mb-4 grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-6"
        >
          <div className="col-span-full text-[11px] font-bold text-slate-600 uppercase">Novo Tipo de Material</div>

          {createTipoCheck.exactDuplicate && (
            <div className="col-span-full flex items-center gap-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Já existe um tipo com o nome &quot;{createTipoCheck.exactDuplicate.nome}&quot;.
            </div>
          )}
          {!createTipoCheck.exactDuplicate && createTipoCheck.similar.length > 0 && (
            <div className="col-span-full flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Nome parecido com: <strong>{createTipoCheck.similar.map((s) => s.nome).join(', ')}</strong>.
            </div>
          )}

          <input
            required
            value={novoTipoNome}
            onChange={(e) => setNovoTipoNome(e.target.value)}
            placeholder="Nome do Tipo * (ex: Desinfetante 5L)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-3"
          />
          <input
            type="number"
            min={0}
            step="any"
            value={novoTipoMinimo}
            onChange={(e) => setNovoTipoMinimo(e.target.value)}
            placeholder="Est. Mínimo"
            title="Estoque mínimo consolidado do tipo"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            value={novoTipoUnidade}
            onChange={(e) => setNovoTipoUnidade(e.target.value.toUpperCase())}
            placeholder="UN / GL"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs uppercase"
          />
          <button
            type="submit"
            disabled={Boolean(createTipoCheck.exactDuplicate)}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Adicionar
          </button>
        </form>

        {/* Edição Inline de Tipo */}
        {editingTipo && (
          <form
            onSubmit={handleUpdateTipo}
            className="mb-4 grid grid-cols-1 gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 sm:grid-cols-6"
          >
            <div className="col-span-full flex items-center justify-between text-[11px] font-bold text-indigo-800 uppercase">
              <span>Editando Tipo #{editingTipo.id}</span>
              <button
                type="button"
                onClick={() => setEditingTipo(null)}
                className="text-xs font-semibold text-slate-600 hover:underline"
              >
                Cancelar edição
              </button>
            </div>
            {editTipoCheck.exactDuplicate && (
              <div className="col-span-full flex items-center gap-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Já existe outro tipo com o nome &quot;{editTipoCheck.exactDuplicate.nome}&quot;.
              </div>
            )}
            <input
              required
              value={editingTipo.nome}
              onChange={(e) => setEditingTipo({ ...editingTipo, nome: e.target.value })}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs sm:col-span-3"
            />
            <input
              type="number"
              min={0}
              step="any"
              value={editingTipo.estoque_minimo}
              onChange={(e) => setEditingTipo({ ...editingTipo, estoque_minimo: Number(e.target.value) || 0 })}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs"
            />
            <input
              value={editingTipo.unidade_padrao}
              onChange={(e) => setEditingTipo({ ...editingTipo, unidade_padrao: e.target.value.toUpperCase() })}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs uppercase"
            />
            <button
              type="submit"
              disabled={Boolean(editTipoCheck.exactDuplicate)}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Salvar
            </button>
          </form>
        )}

        {/* Listagem de Tipos Cadastrados */}
        <div className="flex-1 overflow-auto rounded-xl border border-slate-200">
          {tipos.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">
              Nenhum Tipo de Material cadastrado ainda. Adicione o primeiro acima.
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase">
                <tr>
                  <th className="px-3 py-2">Tipo de Material</th>
                  <th className="px-3 py-2 text-right">Mín. Grupo</th>
                  <th className="px-3 py-2 text-right">Total Grupo</th>
                  <th className="px-3 py-2 text-center">Produtos</th>
                  <th className="px-3 py-2 text-center">Status</th>
                  <th className="px-3 py-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tipos.map((t) => (
                  <tr key={t.id} className={t.ativo ? 'hover:bg-slate-50' : 'bg-slate-50 opacity-75'}>
                    <td className="px-3 py-2 font-semibold text-slate-900">{t.nome}</td>
                    <td className="px-3 py-2 text-right font-mono">
                      {t.estoque_minimo} {t.unidade_padrao}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span
                        className={`rounded-full px-2 py-0.5 font-bold ${
                          t.abaixo_minimo ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {t.estoque_total} {t.unidade_padrao}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-center font-mono text-slate-600">{t.total_produtos}</td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          t.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {t.ativo ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingTipo({ ...t })}
                          className="rounded p-1.5 text-blue-600 hover:bg-blue-50"
                          title="Editar tipo"
                          aria-label={`Editar tipo ${t.nome}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {!t.ativo && (
                          <button
                            type="button"
                            onClick={() => void handleReactivateTipo(t)}
                            className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50"
                            title="Reativar tipo"
                            aria-label={`Reativar tipo ${t.nome}`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteTipo(t)}
                          className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Excluir/Inativar tipo"
                          aria-label={`Excluir tipo ${t.nome}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="mt-3 flex justify-end border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
