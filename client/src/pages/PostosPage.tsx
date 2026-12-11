import React, { useEffect, useState } from 'react';
import { Building2, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface Posto {
  id: number;
  nome: string;
  codigo: string;
  endereco_setor: string;
  responsavel: string;
  telefone: string;
  ativo: boolean;
}

export function PostosPage() {
  const [postos, setPostos] = useState<Posto[]>([]);
  const [nome, setNome] = useState('');
  const [codigo, setCodigo] = useState('');
  const [endereco, setEndereco] = useState('');
  const [responsavel, setResponsavel] = useState('');
  const [error, setError] = useState('');

  async function load() {
    setPostos(await apiFetch<Posto[]>('/api/postos?ativo=all'));
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/postos', {
        method: 'POST',
        body: JSON.stringify({ nome, codigo, endereco_setor: endereco, responsavel }),
      });
      setNome('');
      setCodigo('');
      setEndereco('');
      setResponsavel('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar posto.');
    }
  }

  async function handleDelete(id: number) {
    if (!confirm('Deseja excluir/inativar este posto de serviço?')) return;
    await apiFetch(`/api/postos/${id}`, { method: 'DELETE' });
    await load();
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Postos de Serviço</h2>
        <p className="text-sm text-slate-500">Destinos disponíveis para separação e entrega de materiais.</p>
      </div>

      <form onSubmit={handleAdd} className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-5">
        {error && <div className="col-span-full rounded-lg bg-red-50 p-2 text-xs text-red-700">{error}</div>}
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
        <button
          type="submit"
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          <Plus className="h-4 w-4" /> Adicionar
        </button>
        <input
          value={endereco}
          onChange={(e) => setEndereco(e.target.value)}
          placeholder="Endereço / Setor (opcional)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-5"
        />
      </form>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {postos.map((p) => (
          <div key={p.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <p className="font-semibold text-slate-900">
                  {p.nome} {!p.ativo && <span className="text-xs text-red-600">(Inativo)</span>}
                </p>
                <p className="text-xs text-slate-500">
                  {p.codigo && `${p.codigo} · `}
                  {p.responsavel || 'Sem responsável'} {p.endereco_setor && `· ${p.endereco_setor}`}
                </p>
              </div>
            </div>
            <button
              onClick={() => void handleDelete(p.id)}
              className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
              title="Excluir/Inativar"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
