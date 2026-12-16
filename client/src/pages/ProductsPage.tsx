import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  Grid3x3,
  Layers,
  LayoutGrid,
  List,
  Package,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { findDuplicateOrSimilar } from '../lib/nameSimilarity';
import { consumeNdjsonStream, MAX_IMPORT_BYTES } from '../lib/ndjsonStream';
import { useAuth } from '../context/AuthContext';

interface TipoMaterial {
  id: number;
  nome: string;
  estoque_minimo: number;
  unidade_padrao: string;
  ativo: boolean;
  total_produtos: number;
  estoque_total: number;
  abaixo_minimo: boolean;
}

interface Product {
  id: number;
  nome: string;
  tipo_material: string;
  tipo_material_id: number | null;
  tipo_estoque_minimo?: number;
  tipo_unidade_padrao?: string;
  tipo_estoque_total?: number;
  tipo_abaixo_minimo?: boolean;
  categoria: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  foto_path: string;
  ativo: boolean;
  codigos_barras: Array<{ codigo: string; descricao_embalagem: string }>;
}

type ViewMode = 'details' | 'small' | 'medium' | 'large';
const VIEW_MODE_STORAGE_KEY = 'sce_products_view_mode';

interface ImportPreviewItem {
  linha_origem: number;
  id: number | null;
  acao: 'ATUALIZAR' | 'NOVO' | 'ERRO';
  erro: string;
  nome_atual: string;
  estoque_atual_servidor: number | null;
  novo_tipo?: boolean;
  nome: string;
  tipo_material: string;
  categoria: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  codigos_barras: string[];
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

export function ProductsPage() {
  const { user } = useAuth();
  const isAdmin = user?.tier === 'ADMIN';

  const [products, setProducts] = useState<Product[]>([]);
  const [tipos, setTipos] = useState<TipoMaterial[]>([]);
  const [q, setQ] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>(loadSavedViewMode);
  const [pageMsg, setPageMsg] = useState('');
  const [pageErr, setPageErr] = useState('');

  // Modal criar/editar produto
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [nome, setNome] = useState('');
  const [tipoMaterialId, setTipoMaterialId] = useState<string>('');
  const [categoria, setCategoria] = useState('Limpeza');
  const [unidade, setUnidade] = useState('UN');
  const [minimo, setMinimo] = useState('0');
  const [barcodesText, setBarcodesText] = useState('');
  const [fotoFile, setFotoFile] = useState<File | null>(null);
  const [error, setError] = useState('');

  // Modal Configurar Tipos de Material (CRUD Admin)
  const [tiposModalOpen, setTiposModalOpen] = useState(false);
  const [novoTipoNome, setNovoTipoNome] = useState('');
  const [novoTipoMinimo, setNovoTipoMinimo] = useState('0');
  const [novoTipoUnidade, setNovoTipoUnidade] = useState('UN');
  const [editingTipo, setEditingTipo] = useState<TipoMaterial | null>(null);
  const [tipoMsg, setTipoMsg] = useState('');
  const [tipoErr, setTipoErr] = useState('');

  // Modal ajuste manual (Admin)
  const [ajusteProd, setAjusteProd] = useState<Product | null>(null);
  const [novoSaldo, setNovoSaldo] = useState('');
  const [motivoAjuste, setMotivoAjuste] = useState('');

  // Modal Importação XLSX em Stream (≤ 60 MB, gradual + pausável)
  const [impOpen, setImpOpen] = useState(false);
  const [impFileName, setImpFileName] = useState('');
  const [impStreaming, setImpStreaming] = useState(false);
  const [impConfirming, setImpConfirming] = useState(false);
  const [impPaused, setImpPaused] = useState(false);
  const [impItems, setImpItems] = useState<ImportPreviewItem[]>([]);
  const [impResumo, setImpResumo] = useState({ total: 0, atualizar: 0, novos: 0, erros: 0, novos_tipos: 0 });
  const [impAtualizarEstoque, setImpAtualizarEstoque] = useState(false);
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
    const list = await apiFetch<Product[]>(`/api/products?q=${encodeURIComponent(q)}&ativo=all`);
    setProducts(list);
  }

  async function loadTipos() {
    try {
      const list = await apiFetch<TipoMaterial[]>('/api/tipos-material?ativo=all');
      setTipos(Array.isArray(list) ? list : []);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void load();
  }, [q]);

  useEffect(() => {
    void loadTipos();
  }, []);

  const createTipoCheck = useMemo(() => findDuplicateOrSimilar(novoTipoNome, tipos), [novoTipoNome, tipos]);
  const editTipoCheck = useMemo(
    () => (editingTipo ? findDuplicateOrSimilar(editingTipo.nome, tipos, editingTipo.id) : { exactDuplicate: null, similar: [] }),
    [editingTipo, tipos]
  );

  const selectedTipoObj = useMemo(
    () => (tipoMaterialId ? tipos.find((t) => String(t.id) === tipoMaterialId) || null : null),
    [tipoMaterialId, tipos]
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
      await Promise.all([loadTipos(), load()]);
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
      await Promise.all([loadTipos(), load()]);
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
    await Promise.all([loadTipos(), load()]);
  }

  async function handleDeleteTipo(t: TipoMaterial) {
    if (!confirm(`Deseja excluir/inativar o tipo "${t.nome}"?`)) return;
    setTipoErr('');
    setTipoMsg('');
    const res = await apiFetch<{ message?: string }>(`/api/tipos-material/${t.id}`, { method: 'DELETE' });
    setTipoMsg(res.message || 'Tipo removido com sucesso.');
    if (editingTipo?.id === t.id) setEditingTipo(null);
    await Promise.all([loadTipos(), load()]);
  }

  function openNew() {
    setEditing(null);
    setNome('');
    setTipoMaterialId('');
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
    setTipoMaterialId(p.tipo_material_id ? String(p.tipo_material_id) : '');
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
      const chosenTipo = tipoMaterialId ? tipos.find((t) => String(t.id) === tipoMaterialId) : null;
      const body = {
        nome,
        tipo_material_id: chosenTipo ? chosenTipo.id : null,
        tipo_material: chosenTipo ? chosenTipo.nome : '',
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
      await Promise.all([load(), loadTipos()]);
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
    await Promise.all([load(), loadTipos()]);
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

    setPageErr('');
    setPageMsg('');
    if (file.size > MAX_IMPORT_BYTES) {
      setPageErr('Arquivo excede o limite máximo de 60 MB por importação em stream.');
      return;
    }

    setImpFileName(file.name);
    setImpItems([]);
    setImpResumo({ total: 0, atualizar: 0, novos: 0, erros: 0, novos_tipos: 0 });
    setImpAtualizarEstoque(false);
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
        resumo?: { total: number; atualizar: number; novos: number; erros: number; novos_tipos?: number };
        itens?: ImportPreviewItem[];
        error?: string;
      }>(
        '/api/products/import/preview-stream',
        { method: 'POST', body: fd },
        {
          isPausedRef,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'batch' && ev.itens) {
              setImpItems((prev) => [...prev, ...ev.itens!]);
              if (ev.resumo) setImpResumo({ ...ev.resumo, novos_tipos: ev.resumo.novos_tipos || 0 });
            } else if (ev.type === 'done' && ev.resumo) {
              setImpResumo({ ...ev.resumo, novos_tipos: ev.resumo.novos_tipos || 0 });
            } else if (ev.type === 'error') {
              setImpError(ev.error || 'Erro ao processar planilha.');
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
        ajustes_estoque?: number;
        error?: string;
      }>(
        '/api/products/import/confirm-stream',
        {
          method: 'POST',
          body: JSON.stringify({
            atualizar_estoque: impAtualizarEstoque,
            itens: validItems.map((i) => ({
              id: i.id,
              acao: i.acao,
              nome: i.nome,
              tipo_material: i.tipo_material,
              categoria: i.categoria,
              unidade_padrao: i.unidade_padrao,
              estoque_atual: i.estoque_atual,
              estoque_minimo: i.estoque_minimo,
              codigos_barras: i.codigos_barras,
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
              summaryMsg = `Importação concluída: ${ev.atualizados || 0} atualizado(s), ${ev.criados || 0} novo(s)${
                ev.ajustes_estoque ? `, ${ev.ajustes_estoque} ajuste(s) de estoque no Kardex` : ''
              }.`;
            } else if (ev.type === 'error') {
              setImpError(ev.error || 'Erro ao confirmar importação.');
            }
          },
        }
      );

      if (summaryMsg) {
        setImpOpen(false);
        setPageMsg(summaryMsg);
        await Promise.all([load(), loadTipos()]);
      }
    } catch (ex) {
      if (!(ex instanceof DOMException && ex.name === 'AbortError')) {
        setImpError(ex instanceof Error ? ex.message : 'Erro ao gravar importação.');
      }
    } finally {
      setImpConfirming(false);
    }
  }

  function stockBadgeClass(p: Product) {
    if (p.estoque_atual < 0) return 'bg-red-100 text-red-700';
    if (p.tipo_material_id && (p.tipo_estoque_minimo || 0) > 0) {
      return p.tipo_abaixo_minimo ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700';
    }
    if (p.estoque_minimo > 0 && p.estoque_atual < p.estoque_minimo) return 'bg-amber-100 text-amber-800';
    return 'bg-emerald-100 text-emerald-700';
  }

  const exportUrl = `/api/products/export/xlsx?q=${encodeURIComponent(q)}&ativo=all`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Produtos ({products.length})</h2>
          <p className="text-sm text-slate-500">
            Catálogo de materiais de limpeza com identificador único (#ID), fotos, códigos e exportação/importação XLSX.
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
            <button
              type="button"
              onClick={() => {
                setTipoErr('');
                setTipoMsg('');
                setEditingTipo(null);
                setTiposModalOpen(true);
                void loadTipos();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100"
            >
              <Layers className="h-4 w-4" /> Configurar Tipos
            </button>
          )}
          {isAdmin && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              <FileUp className="h-4 w-4" /> Importar XLSX
              <input type="file" accept=".xlsx" onChange={handleImportFileSelected} className="hidden" />
            </label>
          )}
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" /> Novo Produto
          </button>
        </div>
      </div>

      {pageErr && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {pageErr}
        </div>
      )}
      {pageMsg && <div className="rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{pageMsg}</div>}

      {/* Barra de Busca + Seletor de 4 Modos de Visualização (estilo Windows) */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute top-3 left-3 h-4 w-4 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por nome, tipo de material, categoria ou código de barras..."
            className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-3 pl-9 text-sm"
          />
        </div>

        <div
          role="group"
          aria-label="Modo de visualização"
          className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-xs font-semibold shadow-2xs"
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
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition ${
                viewMode === mode ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
              title={label}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* MODO 1: DETALHES (Tabela) */}
      {viewMode === 'details' && (
        <div data-testid="products-view-details" className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 uppercase">
              <tr>
                <th className="px-3 py-2.5">ID</th>
                <th className="px-3 py-2.5">Material</th>
                <th className="px-3 py-2.5">Categoria</th>
                <th className="px-3 py-2.5">UN</th>
                <th className="px-3 py-2.5 text-right">Saldo</th>
                <th className="px-3 py-2.5 text-right">Mín.</th>
                <th className="px-3 py-2.5">Códigos</th>
                <th className="px-3 py-2.5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-mono font-bold text-slate-500">#{p.id}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2.5">
                      {p.foto_path ? (
                        <img src={p.foto_path} alt={p.nome} className="h-8 w-8 rounded object-cover" />
                      ) : (
                        <div className="flex h-8 w-8 items-center justify-center rounded bg-slate-100 text-slate-400">
                          <Package className="h-4 w-4" />
                        </div>
                      )}
                      <div>
                        <p className="font-semibold text-slate-900">{p.nome}</p>
                        {p.tipo_material && (
                          <p className="text-[11px] font-medium text-indigo-700">
                            Tipo: {p.tipo_material}
                            {(p.tipo_estoque_minimo || 0) > 0
                              ? ` (Grupo: ${p.tipo_estoque_total ?? 0}/${p.tipo_estoque_minimo} ${p.tipo_unidade_padrao || p.unidade_padrao})`
                              : ''}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{p.categoria}</td>
                  <td className="px-3 py-2">{p.unidade_padrao}</td>
                  <td className="px-3 py-2 text-right">
                    <span className={`rounded-full px-2 py-0.5 font-bold ${stockBadgeClass(p)}`}>
                      {p.estoque_atual}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right text-slate-500">{p.estoque_minimo}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                    {p.codigos_barras.map((c) => c.codigo).join(', ') || '-'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      <button type="button" onClick={() => openEdit(p)} className="font-medium text-blue-600 hover:underline">
                        Editar
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setAjusteProd(p);
                            setNovoSaldo(String(p.estoque_atual));
                          }}
                          className="font-medium text-amber-700 hover:underline"
                        >
                          Saldo
                        </button>
                      )}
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
          data-testid="products-view-small"
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
        >
          {products.map((p) => (
            <div
              key={p.id}
              onClick={() => openEdit(p)}
              className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 hover:border-emerald-400"
            >
              {p.foto_path ? (
                <img src={p.foto_path} alt={p.nome} className="h-9 w-9 shrink-0 rounded object-cover" />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-400">
                  <Package className="h-4 w-4" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-slate-900">
                  <span className="mr-1 font-mono text-[10px] text-slate-400">#{p.id}</span>
                  {p.nome}
                </p>
                <span className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${stockBadgeClass(p)}`}>
                  {p.estoque_atual} {p.unidade_padrao}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MODO 3: ÍCONES MÉDIOS */}
      {viewMode === 'medium' && (
        <div
          data-testid="products-view-medium"
          className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3"
        >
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
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600">
                    #{p.id}
                  </span>
                  <p className="truncate font-semibold text-slate-900">{p.nome}</p>
                </div>
                <p className="text-xs text-slate-500">
                  {p.tipo_material ? `${p.tipo_material} · ` : ''}
                  {p.categoria} ·{' '}
                  {p.tipo_material_id && (p.tipo_estoque_minimo || 0) > 0
                    ? `Mín. Tipo: ${p.tipo_estoque_total ?? 0}/${p.tipo_estoque_minimo} ${p.tipo_unidade_padrao || p.unidade_padrao}`
                    : `Mín: ${p.estoque_minimo} ${p.unidade_padrao}`}
                </p>
                <div className="mt-1.5 flex items-center gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${stockBadgeClass(p)}`}>
                    Saldo: {p.estoque_atual} {p.unidade_padrao}
                  </span>
                  <span className="text-[11px] text-slate-400">{p.codigos_barras.length} cód.</span>
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(p)}
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    Editar / Foto
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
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
      )}

      {/* MODO 4: ÍCONES GRANDES */}
      {viewMode === 'large' && (
        <div
          data-testid="products-view-large"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
        >
          {products.map((p) => (
            <div key={p.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
              <div className="relative h-44 w-full bg-slate-100">
                {p.foto_path ? (
                  <img src={p.foto_path} alt={p.nome} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-slate-300">
                    <Package className="h-16 w-16" />
                  </div>
                )}
                <span className="absolute top-2 left-2 rounded-md bg-slate-900/80 px-2 py-0.5 font-mono text-xs font-bold text-white">
                  #{p.id}
                </span>
                <span
                  className={`absolute top-2 right-2 rounded-full px-2.5 py-0.5 text-xs font-bold shadow-xs ${stockBadgeClass(p)}`}
                >
                  {p.estoque_atual} {p.unidade_padrao}
                </span>
              </div>
              <div className="p-3.5">
                <h3 className="truncate text-sm font-bold text-slate-900">{p.nome}</h3>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  {p.tipo_material || p.categoria} ·{' '}
                  {p.tipo_material_id && (p.tipo_estoque_minimo || 0) > 0
                    ? `Mín. Tipo: ${p.tipo_estoque_total ?? 0}/${p.tipo_estoque_minimo} ${p.tipo_unidade_padrao || p.unidade_padrao}`
                    : `Mín: ${p.estoque_minimo} ${p.unidade_padrao}`}
                </p>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs">
                  <button type="button" onClick={() => openEdit(p)} className="font-semibold text-blue-600 hover:underline">
                    Editar / Foto
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setAjusteProd(p);
                        setNovoSaldo(String(p.estoque_atual));
                      }}
                      className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:underline"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" /> Ajustar Saldo
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal Criar / Editar Produto */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="mb-4 text-lg font-bold">
              {editing ? `Editar Produto #${editing.id}` : 'Novo Produto'}
            </h3>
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
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Tipo de Material</label>
                <select
                  aria-label="Tipo de Material"
                  value={tipoMaterialId}
                  onChange={(e) => setTipoMaterialId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Sem tipo (controle individual)</option>
                  {tipos
                    .filter((t) => t.ativo || String(t.id) === tipoMaterialId)
                    .map((t) => (
                      <option key={t.id} value={String(t.id)}>
                        {t.nome}
                        {t.estoque_minimo > 0 ? ` — Mín. Grupo: ${t.estoque_minimo} ${t.unidade_padrao}` : ''}
                        {!t.ativo ? ' (Inativo)' : ''}
                      </option>
                    ))}
                </select>
                {selectedTipoObj && selectedTipoObj.estoque_minimo > 0 && (
                  <p className="mt-1 rounded-md bg-indigo-50 px-2.5 py-1.5 text-[11px] font-medium text-indigo-800">
                    Estoque mínimo controlado coletivamente pelo tipo <strong>{selectedTipoObj.nome}</strong> (Mínimo do
                    grupo: {selectedTipoObj.estoque_minimo} {selectedTipoObj.unidade_padrao}; Atual no grupo:{' '}
                    {selectedTipoObj.estoque_total}).
                  </p>
                )}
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
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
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

      {/* Modal Ajuste Manual */}
      {ajusteProd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="mb-1 text-lg font-bold">Ajuste Manual de Estoque</h3>
            <p className="mb-4 text-xs text-slate-500">
              #{ajusteProd.id} — {ajusteProd.nome} (Saldo atual: {ajusteProd.estoque_atual} {ajusteProd.unidade_padrao})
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

      {/* Modal Importação XLSX em Stream (≤ 60 MB, exibição gradual + Pausar/Retomar/Cancelar) */}
      {impOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Importar Produtos (Stream ≤ 60 MB) — {impFileName}
                </h3>
                <p className="text-xs text-slate-500">
                  {impStreaming
                    ? impPaused
                      ? 'Leitura pausada — clique em Retomar para continuar recebendo os itens.'
                      : 'Lendo itens gradualmente em stream para manter o sistema leve...'
                    : impConfirming
                      ? `Gravando no banco em lotes graduais (${impSaveProgress?.processed ?? 0}/${impSaveProgress?.total ?? 0})...`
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

            {/* Resumo ao vivo */}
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
                <p className="text-emerald-700">Novos Produtos</p>
                <p className="text-base font-bold text-emerald-800">{impResumo.novos}</p>
              </div>
              <div className="rounded-lg bg-indigo-50 p-2">
                <p className="text-indigo-700">Novos Tipos</p>
                <p className="text-base font-bold text-indigo-800">{impResumo.novos_tipos}</p>
              </div>
              <div className="rounded-lg bg-red-50 p-2">
                <p className="text-red-700">Erros</p>
                <p className="text-base font-bold text-red-800">{impResumo.erros}</p>
              </div>
            </div>

            {/* Tabela gradual */}
            <div className="flex-1 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase">
                  <tr>
                    <th className="px-2.5 py-2">Ação</th>
                    <th className="px-2.5 py-2">ID</th>
                    <th className="px-2.5 py-2">Nome</th>
                    <th className="px-2.5 py-2">Tipo de Material</th>
                    <th className="px-2.5 py-2">UN</th>
                    <th className="px-2.5 py-2 text-right">Est. Planilha</th>
                    <th className="px-2.5 py-2">Observação</th>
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
                      <td className="px-2.5 py-1.5 text-slate-600">
                        <div className="flex flex-wrap items-center gap-1">
                          <span>{it.tipo_material || '-'}</span>
                          {it.novo_tipo && (
                            <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                              Novo Tipo
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2.5 py-1.5">{it.unidade_padrao}</td>
                      <td className="px-2.5 py-1.5 text-right">{it.estoque_atual}</td>
                      <td className="px-2.5 py-1.5 text-[11px] text-red-600">{it.erro || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={impAtualizarEstoque}
                  disabled={impStreaming || impConfirming}
                  onChange={(e) => setImpAtualizarEstoque(e.target.checked)}
                />
                Também atualizar Estoque Atual (gera ajuste no Kardex)
              </label>

              <div className="flex gap-2">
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
        </div>
      )}
      {/* Modal Configurar Tipos de Material (CRUD Admin) */}
      {tiposModalOpen && (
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
                onClick={() => {
                  setTiposModalOpen(false);
                  setEditingTipo(null);
                }}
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
                onClick={() => {
                  setTiposModalOpen(false);
                  setEditingTipo(null);
                }}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
