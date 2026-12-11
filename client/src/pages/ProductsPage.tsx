import React, { useEffect, useState } from 'react';
import { Camera, Package, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';

interface Product {
  id: number;
  nome: string;
  descricao: string;
  categoria: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  foto_path: string;
  ativo: boolean;
  codigos_barras: Array<{ codigo: string; descricao_embalagem: string }>;
}

export function ProductsPage() {
  const { user } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [q, setQ] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [nome, setNome] = useState('');
  const [categoria, setCategoria] = useState('Limpeza');
  const [unidade, setUnidade] = useState('UN');
  const [minimo, setMinimo] = useState('0');
  const [barcodesText, setBarcodesText] = useState('');
  const [fotoFile, setFotoFile] = useState<File | null>(null);
  const [error, setError] = useState('');

  // Modal ajuste manual (Admin)
  const [ajusteProd, setAjusteProd] = useState<Product | null>(null);
  const [novoSaldo, setNovoSaldo] = useState('');
  const [motivoAjuste, setMotivoAjuste] = useState('');

  async function load() {
    const list = await apiFetch<Product[]>(`/api/products?q=${encodeURIComponent(q)}&ativo=all`);
    setProducts(list);
  }

  useEffect(() => {
    void load();
  }, [q]);

  function openNew() {
    setEditing(null);
    setNome('');
    setCategoria('Limpeza');
    setUnidade('UN');
    setMinimo('0');
    setBarcodesText('');
    setFotoFile(null);
    setError('');
    setModalOpen(true);
  }

  function openEdit(p: Product) {
    setEditing(p);
    setNome(p.nome);
    setCategoria(p.categoria || 'Limpeza');
    setUnidade(p.unidade_padrao);
    setMinimo(String(p.estoque_minimo));
    setBarcodesText(p.codigos_barras.map((c) => c.codigo).join('\n'));
    setFotoFile(null);
    setError('');
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const codigos = barcodesText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((codigo) => ({ codigo, descricao_embalagem: '' }));

    try {
      let id = editing?.id;
      const body = {
        nome,
        categoria,
        unidade_padrao: unidade,
        estoque_minimo: Number(minimo) || 0,
        codigos_barras: codigos,
      };
      if (editing) {
        await apiFetch(`/api/products/${editing.id}`, { method: 'PUT', body: JSON.stringify(body) });
      } else {
        const res = await apiFetch<{ id: number }>('/api/products', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        id = res.id;
      }

      if (fotoFile && id) {
        const fd = new FormData();
        fd.append('foto', fotoFile);
        await apiFetch(`/api/products/${id}/foto`, { method: 'POST', body: fd });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar produto.');
    }
  }

  async function handleAjuste(e: React.FormEvent) {
    e.preventDefault();
    if (!ajusteProd) return;
    await apiFetch(`/api/products/${ajusteProd.id}/ajuste-estoque`, {
      method: 'POST',
      body: JSON.stringify({ novo_estoque: Number(novoSaldo), motivo: motivoAjuste }),
    });
    setAjusteProd(null);
    setMotivoAjuste('');
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Produtos</h2>
          <p className="text-sm text-slate-500">Catálogo de materiais de limpeza com fotos e códigos de barras.</p>
        </div>
        <button
          onClick={openNew}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          <Plus className="h-4 w-4" /> Novo Produto
        </button>
      </div>

      <div className="relative">
        <Search className="absolute top-3 left-3 h-4 w-4 text-slate-400" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar por nome, categoria ou código de barras..."
          className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm"
        />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {products.map((p) => (
          <div key={p.id} className="flex gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
            {p.foto_path ? (
              <img src={p.foto_path} alt={p.nome} className="h-16 w-16 shrink-0 rounded-lg object-cover" />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                <Package className="h-7 w-7" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-slate-900">{p.nome}</p>
              <p className="text-xs text-slate-500">
                {p.categoria} · Mín: {p.estoque_minimo} {p.unidade_padrao}
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    p.estoque_atual < 0
                      ? 'bg-red-100 text-red-700'
                      : p.estoque_minimo > 0 && p.estoque_atual <= p.estoque_minimo
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  Saldo: {p.estoque_atual} {p.unidade_padrao}
                </span>
                <span className="text-[11px] text-slate-400">
                  {p.codigos_barras.length} cód.
                </span>
              </div>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => openEdit(p)}
                  className="text-xs font-medium text-blue-600 hover:underline"
                >
                  Editar / Foto
                </button>
                {user?.tier === 'ADMIN' && (
                  <button
                    onClick={() => {
                      setAjusteProd(p);
                      setNovoSaldo(String(p.estoque_atual));
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                  >
                    <SlidersHorizontal className="h-3 w-3" /> Ajustar Saldo
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="mb-4 text-lg font-bold">{editing ? 'Editar Produto' : 'Novo Produto'}</h3>
            <form onSubmit={handleSave} className="space-y-3">
              {error && <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">{error}</div>}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Nome do Material</label>
                <input
                  required
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Categoria</label>
                  <input
                    value={categoria}
                    onChange={(e) => setCategoria(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Unidade</label>
                  <input
                    required
                    value={unidade}
                    onChange={(e) => setUnidade(e.target.value)}
                    placeholder="UN, GL, CX..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Est. Mínimo</label>
                  <input
                    type="number"
                    step="any"
                    value={minimo}
                    onChange={(e) => setMinimo(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Códigos de Barras (um por linha)
                </label>
                <textarea
                  rows={3}
                  value={barcodesText}
                  onChange={(e) => setBarcodesText(e.target.value)}
                  placeholder="7891024130001"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <Camera className="h-4 w-4" /> Foto do Produto (Upload ou Câmera do Celular)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => setFotoFile(e.target.files?.[0] || null)}
                  className="w-full rounded-lg border border-slate-300 p-2 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  Salvar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {ajusteProd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="mb-1 text-lg font-bold">Ajuste Manual de Estoque</h3>
            <p className="mb-4 text-xs text-slate-500">
              {ajusteProd.nome} (Saldo atual: {ajusteProd.estoque_atual} {ajusteProd.unidade_padrao})
            </p>
            <form onSubmit={handleAjuste} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Novo Saldo</label>
                <input
                  type="number"
                  step="any"
                  required
                  value={novoSaldo}
                  onChange={(e) => setNovoSaldo(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Motivo (obrigatório)</label>
                <input
                  required
                  minLength={3}
                  value={motivoAjuste}
                  onChange={(e) => setMotivoAjuste(e.target.value)}
                  placeholder="Ex: Inventário físico mensal"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAjusteProd(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white"
                >
                  Confirmar Ajuste
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
