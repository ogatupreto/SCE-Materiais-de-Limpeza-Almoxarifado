import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  CloudOff,
  Edit3,
  Package,
  PackagePlus,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { useNetwork } from '../context/NetworkContext';
import { useSync } from '../context/SyncContext';
import { apiFetch } from '../lib/api';
import { compressImageToDataUrl, dataUrlToBlob } from '../lib/imageCompress';
import { generateClientUuid } from '../lib/syncEngine';
import {
  clearInventarioDraft,
  loadInventarioDraft,
  loadProductsCache,
  loadProductsCacheAsync,
  saveInventarioDraft,
  saveProductsCache,
  type CachedProduct,
  type InventarioDraftItem,
} from '../lib/offlineStore';

interface TipoMaterialOption {
  id: number;
  nome: string;
  estoque_minimo: number;
  unidade_padrao: string;
  ativo: boolean;
}

interface ActiveModalState {
  mode: 'existing' | 'new';
  produto?: CachedProduct;
  scannedBarcode?: string;
  nome: string;
  tipo_material: string;
  tipo_material_id: number | null;
  categoria: string;
  unidade_padrao: string;
  estoque_minimo: string;
  codigos_text: string;
  foto_preview: string;
  foto_data_url?: string;
  editingDetails: boolean;
  quantidade: string;
  unidade_informada: string;
  fator_conversao: string;
  duplicateStrategy: 'sum' | 'replace';
  alreadyInSessionQty: number;
}

export function InventarioPage() {
  const { status: netStatus } = useNetwork();
  const { enqueueInventario, pendingCount } = useSync();

  const [modo, setModo] = useState<'SOMA' | 'INVENTARIO'>('SOMA');
  const [tituloLote, setTituloLote] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [products, setProducts] = useState<CachedProduct[]>(() => loadProductsCache());
  const [tiposMaterial, setTiposMaterial] = useState<TipoMaterialOption[]>([]);
  const [itens, setItens] = useState<InventarioDraftItem[]>([]);
  const [draftLoaded, setDraftLoaded] = useState(false);

  const [scannerOn, setScannerOn] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [modal, setModal] = useState<ActiveModalState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let active = true;
    async function init() {
      const [cachedProds, savedDraft] = await Promise.all([
        loadProductsCacheAsync(),
        loadInventarioDraft(),
      ]);
      if (!active) return;
      if (cachedProds.length > 0) setProducts(cachedProds);
      if (savedDraft) {
        setModo(savedDraft.modo);
        setTituloLote(savedDraft.titulo_lote);
        setObservacoes(savedDraft.observacoes);
        setItens(savedDraft.itens);
      }
      setDraftLoaded(true);

      try {
        const fresh = await apiFetch<CachedProduct[]>('/api/products');
        if (!active) return;
        setProducts(fresh);
        saveProductsCache(fresh);
      } catch {
        // Offline: segue operando normalmente sobre o catálogo em IndexedDB
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  // Salva rascunho no IndexedDB em tempo real
  useEffect(() => {
    if (!draftLoaded) return;
    void saveInventarioDraft({
      modo,
      titulo_lote: tituloLote,
      observacoes,
      itens,
      updatedAt: new Date().toISOString(),
    });
  }, [modo, tituloLote, observacoes, itens, draftLoaded]);

  useEffect(() => {
    void apiFetch<TipoMaterialOption[]>('/api/tipos-material')
      .then((list) => setTiposMaterial(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, []);

  const filteredProducts = useMemo(() => {
    const q = manualQuery.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(
        (p) =>
          p.nome.toLowerCase().includes(q) ||
          (p.tipo_material || '').toLowerCase().includes(q) ||
          (p.categoria || '').toLowerCase().includes(q) ||
          p.codigos_barras.some((cb) => cb.codigo.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [manualQuery, products]);

  function openExistingModal(prod: CachedProduct, scannedBarcode?: string) {
    const existingInSession = itens.find((i) => i.produto_id === prod.id);
    setModal({
      mode: 'existing',
      produto: prod,
      scannedBarcode,
      nome: prod.nome,
      tipo_material: prod.tipo_material || '',
      tipo_material_id: prod.tipo_material_id ?? null,
      categoria: prod.categoria || 'Limpeza',
      unidade_padrao: prod.unidade_padrao || 'UN',
      estoque_minimo: String(prod.estoque_minimo ?? 0),
      codigos_text: prod.codigos_barras.map((c) => c.codigo).join('\n'),
      foto_preview: existingInSession?.foto_preview || prod.foto_path || '',
      foto_data_url: existingInSession?.foto_data_url,
      editingDetails: false,
      quantidade: '1',
      unidade_informada: prod.unidade_padrao || 'UN',
      fator_conversao: '1',
      duplicateStrategy: 'sum',
      alreadyInSessionQty: existingInSession ? existingInSession.quantidade_informada : 0,
    });
  }

  function openNewModal(scannedBarcode = '', prefillName = '') {
    setModal({
      mode: 'new',
      scannedBarcode,
      nome: prefillName,
      tipo_material: '',
      tipo_material_id: null,
      categoria: 'Limpeza',
      unidade_padrao: 'UN',
      estoque_minimo: '0',
      codigos_text: scannedBarcode,
      foto_preview: '',
      editingDetails: true,
      quantidade: '1',
      unidade_informada: 'UN',
      fator_conversao: '1',
      duplicateStrategy: 'sum',
      alreadyInSessionQty: 0,
    });
  }

  function handleBarcodeScan(code: string) {
    setErr('');
    const found = products.find((p) => p.codigos_barras.some((cb) => cb.codigo === code));
    if (found) {
      openExistingModal(found, code);
      return;
    }
    // Também verifica se o código já foi criado nesta mesma sessão (novo produto offline)
    const foundInSession = itens.find((i) => i.codigos_barras.includes(code));
    if (foundInSession) {
      setModal({
        mode: foundInSession.is_new ? 'new' : 'existing',
        scannedBarcode: code,
        nome: foundInSession.nome,
        tipo_material: foundInSession.tipo_material,
        tipo_material_id: foundInSession.tipo_material_id ?? null,
        categoria: foundInSession.categoria,
        unidade_padrao: foundInSession.unidade_padrao,
        estoque_minimo: String(foundInSession.estoque_minimo),
        codigos_text: foundInSession.codigos_barras.join('\n'),
        foto_preview: foundInSession.foto_preview,
        foto_data_url: foundInSession.foto_data_url,
        editingDetails: false,
        quantidade: '1',
        unidade_informada: foundInSession.unidade_informada,
        fator_conversao: String(foundInSession.fator_conversao),
        duplicateStrategy: 'sum',
        alreadyInSessionQty: foundInSession.quantidade_informada,
      });
      return;
    }
    openNewModal(code);
  }

  async function handleModalPhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !modal) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setModal((prev) =>
        prev ? { ...prev, foto_preview: dataUrl, foto_data_url: dataUrl, editingDetails: true } : null
      );
    } catch {
      setErr('Não foi possível processar a foto selecionada.');
    }
  }

  function confirmModalItem(e: React.FormEvent) {
    e.preventDefault();
    if (!modal) return;
    const qty = Number(modal.quantidade);
    const fator = Number(modal.fator_conversao) || 1;
    if (Number.isNaN(qty) || qty < 0 || fator <= 0) {
      setErr('Informe uma quantidade e fator de conversão válidos.');
      return;
    }
    if (!modal.nome.trim()) {
      setErr('Informe o nome do produto.');
      return;
    }

    const codigos = modal.codigos_text
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setItens((prev) => {
      const idx =
        modal.produto?.id
          ? prev.findIndex((i) => i.produto_id === modal.produto!.id)
          : modal.scannedBarcode
            ? prev.findIndex((i) => i.codigos_barras.includes(modal.scannedBarcode!))
            : -1;

      if (idx >= 0) {
        const current = prev[idx];
        const nextQty =
          modal.duplicateStrategy === 'replace'
            ? qty
            : Number((current.quantidade_informada + qty).toFixed(4));
        const copy = [...prev];
        copy[idx] = {
          ...current,
          nome: modal.nome.trim(),
          tipo_material: modal.tipo_material.trim(),
          tipo_material_id: modal.tipo_material_id,
          categoria: modal.categoria.trim() || 'Limpeza',
          unidade_padrao: modal.unidade_padrao.trim().toUpperCase() || 'UN',
          estoque_minimo: Number(modal.estoque_minimo) || 0,
          codigos_barras: codigos,
          is_edited: current.is_edited || modal.editingDetails,
          foto_preview: modal.foto_preview || current.foto_preview,
          foto_data_url: modal.foto_data_url || current.foto_data_url,
          quantidade_informada: nextQty,
          unidade_informada: modal.unidade_informada.trim().toUpperCase() || modal.unidade_padrao.toUpperCase(),
          fator_conversao: fator,
        };
        return copy;
      }

      const newItem: InventarioDraftItem = {
        temp_key: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        produto_id: modal.mode === 'existing' ? modal.produto?.id : undefined,
        is_new: modal.mode === 'new',
        is_edited: modal.mode === 'existing' && modal.editingDetails,
        nome: modal.nome.trim(),
        tipo_material: modal.tipo_material.trim(),
        tipo_material_id: modal.tipo_material_id,
        categoria: modal.categoria.trim() || 'Limpeza',
        unidade_padrao: modal.unidade_padrao.trim().toUpperCase() || 'UN',
        estoque_minimo: Number(modal.estoque_minimo) || 0,
        codigos_barras: codigos,
        foto_preview: modal.foto_preview,
        foto_data_url: modal.foto_data_url,
        saldo_snapshot: modal.produto?.estoque_atual ?? 0,
        quantidade_informada: qty,
        unidade_informada: modal.unidade_informada.trim().toUpperCase() || modal.unidade_padrao.toUpperCase(),
        fator_conversao: fator,
      };
      return [...prev, newItem];
    });

    setModal(null);
    setManualQuery('');
    setErr('');
  }

  async function handleFinalize() {
    setErr('');
    setMsg('');
    if (itens.length === 0) {
      setErr('Bipe ou adicione pelo menos um item antes de confirmar.');
      return;
    }

    const clientUuid = generateClientUuid();
    const label =
      tituloLote.trim() ||
      (modo === 'INVENTARIO'
        ? `Inventário Presencial (${itens.length} itens)`
        : `Entrada Presencial (${itens.length} itens)`);

    const photos: Record<string, string> = {};
    const payload = {
      client_uuid: clientUuid,
      modo,
      titulo_lote: tituloLote.trim(),
      observacoes: observacoes.trim(),
      itens: itens.map((it) => {
        if (it.foto_data_url) {
          photos[it.temp_key] = it.foto_data_url;
        }
        return {
          temp_key: it.temp_key,
          produto_id: it.produto_id,
          novo_produto: it.is_new
            ? {
                nome: it.nome,
                tipo_material: it.tipo_material,
                tipo_material_id: it.tipo_material_id ?? null,
                categoria: it.categoria,
                unidade_padrao: it.unidade_padrao,
                estoque_minimo: it.estoque_minimo,
                codigos_barras: it.codigos_barras.map((codigo) => ({
                  codigo,
                  descricao_embalagem: '',
                })),
              }
            : undefined,
          atualizar_produto:
            !it.is_new && it.is_edited
              ? {
                  nome: it.nome,
                  tipo_material: it.tipo_material,
                  tipo_material_id: it.tipo_material_id ?? null,
                  categoria: it.categoria,
                  unidade_padrao: it.unidade_padrao,
                  estoque_minimo: it.estoque_minimo,
                  novo_codigo_barras: it.novo_codigo_barras,
                }
              : undefined,
          quantidade_informada: it.quantidade_informada,
          unidade_informada: it.unidade_informada,
          fator_conversao: it.fator_conversao,
          saldo_snapshot_cliente: it.saldo_snapshot,
        };
      }),
    };

    setSubmitting(true);
    try {
      if (netStatus === 'offline') {
        await enqueueInventario(payload, photos, label);
        await clearInventarioDraft();
        setItens([]);
        setTituloLote('');
        setObservacoes('');
        setMsg('Salvo na fila offline! Assim que a rede voltar, o lote e as fotos serão sincronizados automaticamente.');
        return;
      }

      try {
        const res = await apiFetch<{
          ok: boolean;
          id: number;
          product_map?: Record<string, number>;
          conflitos?: Array<{ nome: string }>;
        }>('/api/entradas/inventario-lote', {
          method: 'POST',
          body: JSON.stringify(payload),
        });

        if (res.product_map) {
          for (const [tempKey, dataUrl] of Object.entries(photos)) {
            const prodId = res.product_map[tempKey];
            if (!prodId) continue;
            try {
              const fd = new FormData();
              fd.append('foto', dataUrlToBlob(dataUrl), `prod-${prodId}.jpg`);
              await apiFetch(`/api/products/${prodId}/foto`, { method: 'POST', body: fd });
            } catch {
              // foto opcional não bloqueia lote já salvo
            }
          }
        }

        await clearInventarioDraft();
        setItens([]);
        setTituloLote('');
        setObservacoes('');
        const fresh = await apiFetch<CachedProduct[]>('/api/products').catch(() => null);
        if (fresh) {
          setProducts(fresh);
          saveProductsCache(fresh);
        }
        const conflictNote =
          res.conflitos && res.conflitos.length > 0
            ? ` (${res.conflitos.length} item(ns) tiveram saldo alterado no servidor durante a contagem e foram registrados na auditoria.)`
            : '';
        setMsg(`Lote #${res.id} confirmado e estoque atualizado com sucesso!${conflictNote}`);
      } catch (netErr) {
        // Queda súbita de rede durante o envio: protege o trabalho jogando na fila offline
        await enqueueInventario(payload, photos, label);
        await clearInventarioDraft();
        setItens([]);
        setTituloLote('');
        setObservacoes('');
        setMsg(
          `Conexão oscilou durante o envio (${netErr instanceof Error ? netErr.message : 'sem sinal'}). Lote salvo com segurança na fila offline para envio automático!`
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Inventário / Entrada Presencial</h2>
          <p className="text-sm text-slate-500">
            Bipe códigos de barras com o celular nos corredores, cadastre itens novos com foto e atualize o estoque (funciona mesmo offline).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => openNewModal('', manualQuery.trim())}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <PackagePlus className="h-4 w-4" /> Novo Produto
          </button>
          <button
            type="button"
            onClick={() => setScannerOn((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <Camera className="h-4 w-4" /> {scannerOn ? 'Desligar Câmera' : 'Bipar Código de Barras'}
          </button>
        </div>
      </div>

      {/* Seletor de Modo */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-2">
        <button
          type="button"
          onClick={() => setModo('SOMA')}
          className={`rounded-lg px-3 py-2.5 text-center text-sm font-bold transition ${
            modo === 'SOMA'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
          }`}
        >
          + Entrada (Somar ao saldo)
        </button>
        <button
          type="button"
          onClick={() => setModo('INVENTARIO')}
          className={`rounded-lg px-3 py-2.5 text-center text-sm font-bold transition ${
            modo === 'INVENTARIO'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
          }`}
        >
          = Inventário (Definir saldo real)
        </button>
      </div>

      {err && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {err}
        </div>
      )}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">{msg}</div>}
      {pendingCount > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
          <CloudOff className="h-4 w-4 shrink-0" />
          <span>
            Existem {pendingCount} lote(s) na fila offline aguardando sincronização automática com o servidor.
          </span>
        </div>
      )}

      {/* Scanner */}
      <BarcodeScanner
        active={scannerOn}
        label="Aponte a câmera para o código de barras do material"
        onScan={handleBarcodeScan}
      />

      {/* Busca Manual (funciona 100% offline sobre cache IndexedDB) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <label className="mb-1 block text-xs font-bold text-slate-700 uppercase">
          Busca Manual (nome, tipo de material ou código)
        </label>
        <div className="relative">
          <Search className="absolute top-3 left-3 h-4 w-4 text-slate-400" />
          <input
            value={manualQuery}
            onChange={(e) => setManualQuery(e.target.value)}
            placeholder="Digite o nome, tipo de material ou código do produto..."
            className="w-full rounded-lg border border-slate-300 py-2.5 pr-3 pl-9 text-sm"
          />
        </div>
        {manualQuery.trim() && (
          <div className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white shadow-sm">
            {filteredProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openExistingModal(p)}
                className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-emerald-50"
              >
                {p.foto_path ? (
                  <img src={p.foto_path} alt={p.nome} className="h-11 w-11 rounded-lg object-cover" />
                ) : (
                  <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                    <Package className="h-5 w-5" />
                  </div>
                )}
                <div className="flex-1">
                  <p className="text-sm font-semibold text-slate-900">{p.nome}</p>
                  <p className="text-xs text-slate-500">
                    Saldo: {p.estoque_atual} {p.unidade_padrao}
                    {p.tipo_material ? ` · ${p.tipo_material}` : ''}
                  </p>
                </div>
                <Plus className="h-4 w-4 text-emerald-600" />
              </button>
            ))}
            <button
              type="button"
              onClick={() => openNewModal('', manualQuery.trim())}
              className="flex w-full items-center gap-2 bg-slate-50 p-2.5 text-left text-xs font-bold text-emerald-700 hover:bg-emerald-50"
            >
              <PackagePlus className="h-4 w-4" />
              Cadastrar novo produto "{manualQuery.trim()}"
            </button>
          </div>
        )}
      </div>

      {/* Lista da Sessão */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-bold text-slate-900">Itens na Sessão ({itens.length})</h3>
          <span className="text-xs text-slate-500">Salvo automaticamente no aparelho</span>
        </div>

        {itens.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum item bipado ou adicionado nesta sessão ainda.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {itens.map((item, idx) => {
              const totalFinal = Number((item.quantidade_informada * item.fator_conversao).toFixed(4));
              const saldoResultante =
                modo === 'INVENTARIO'
                  ? totalFinal
                  : Number((item.saldo_snapshot + totalFinal).toFixed(4));
              return (
                <div key={item.temp_key} className="flex items-center justify-between gap-3 py-3">
                  <div className="flex items-center gap-3">
                    {item.foto_preview ? (
                      <img src={item.foto_preview} alt={item.nome} className="h-12 w-12 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                        <Package className="h-6 w-6" />
                      </div>
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-semibold text-slate-900">{item.nome}</p>
                        {item.is_new && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            NOVO
                          </span>
                        )}
                        {item.is_edited && !item.is_new && (
                          <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800">
                            EDITADO
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        {modo === 'SOMA' ? `+${totalFinal}` : `= ${totalFinal}`} {item.unidade_padrao}
                        {item.fator_conversao !== 1 && ` (${item.quantidade_informada} × ${item.fator_conversao})`}
                        {' · '}Saldo previsto: <strong>{saldoResultante} {item.unidade_padrao}</strong>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setItens((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                    title="Remover item"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Identificação do Lote */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <input
          value={tituloLote}
          onChange={(e) => setTituloLote(e.target.value)}
          placeholder={
            modo === 'INVENTARIO'
              ? 'Título do lote (ex: Inventário Prateleira A)'
              : 'Origem / Título (ex: Entrada Avulsa Almoxarifado)'
          }
          className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm"
        />
        <input
          value={observacoes}
          onChange={(e) => setObservacoes(e.target.value)}
          placeholder="Observações (opcional)..."
          className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm"
        />
      </div>

      <button
        type="button"
        disabled={submitting || itens.length === 0}
        onClick={() => void handleFinalize()}
        className={`flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-base font-bold text-white shadow disabled:opacity-50 ${
          netStatus === 'offline'
            ? 'bg-amber-600 hover:bg-amber-700'
            : modo === 'INVENTARIO'
              ? 'bg-blue-600 hover:bg-blue-700'
              : 'bg-emerald-600 hover:bg-emerald-700'
        }`}
      >
        {netStatus === 'offline' ? (
          <>
            <CloudOff className="h-5 w-5" /> Salvar Lote Offline (Sincroniza ao Reconectar)
          </>
        ) : (
          <>
            <CheckCircle2 className="h-5 w-5" />
            {submitting
              ? 'Salvando...'
              : modo === 'INVENTARIO'
                ? 'Confirmar Inventário e Atualizar Saldos'
                : 'Confirmar Entrada e Somar ao Estoque'}
          </>
        )}
      </button>

      {/* Modal de Item Existente ou Cadastro Rápido Inline */}
      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-xs font-bold text-emerald-700 uppercase">
                {modal.mode === 'new' ? 'Novo Produto (Cadastro Rápido)' : 'Confirmar Material'}
              </p>
              {modal.mode === 'existing' && (
                <button
                  type="button"
                  onClick={() => setModal({ ...modal, editingDetails: !modal.editingDetails })}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200"
                >
                  <Edit3 className="h-3.5 w-3.5" /> {modal.editingDetails ? 'Ocultar Ficha' : 'Editar Detalhes / Foto'}
                </button>
              )}
            </div>

            <form onSubmit={confirmModalItem} className="space-y-3">
              {/* Preview da Foto */}
              <div className="flex flex-col items-center gap-2">
                {modal.foto_preview ? (
                  <img
                    src={modal.foto_preview}
                    alt={modal.nome || 'Preview'}
                    className="h-36 w-36 rounded-xl border border-slate-200 object-cover"
                  />
                ) : (
                  <div className="flex h-28 w-28 flex-col items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                    <Package className="h-10 w-10" />
                    <span className="mt-1 text-[11px]">Sem foto</span>
                  </div>
                )}
                {modal.editingDetails && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                    <Camera className="h-3.5 w-3.5" /> Tirar / Escolher Foto
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handleModalPhotoChange}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {!modal.editingDetails && modal.mode === 'existing' ? (
                <div className="text-center">
                  <h3 className="text-lg font-bold text-slate-900">{modal.nome}</h3>
                  <p className="text-xs text-slate-500">
                    Saldo atual: <strong>{modal.produto?.estoque_atual ?? 0} {modal.unidade_padrao}</strong>
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Nome do Material *</label>
                    <input
                      required
                      value={modal.nome}
                      onChange={(e) => setModal({ ...modal, nome: e.target.value })}
                      placeholder="Ex: Desinfetante Pinho 5L"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Tipo de Material</label>
                    <select
                      value={modal.tipo_material_id ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!raw) {
                          setModal({ ...modal, tipo_material_id: null, tipo_material: '' });
                        } else {
                          const tid = Number(raw);
                          const found = tiposMaterial.find((t) => t.id === tid);
                          setModal({
                            ...modal,
                            tipo_material_id: tid,
                            tipo_material: found?.nome || '',
                          });
                        }
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">Sem tipo (mínimo individual)</option>
                      {tiposMaterial.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.nome}
                          {t.estoque_minimo > 0 ? ` (Mín: ${t.estoque_minimo} ${t.unidade_padrao})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">Categoria</label>
                      <input
                        value={modal.categoria}
                        onChange={(e) => setModal({ ...modal, categoria: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">Unidade *</label>
                      <input
                        required
                        value={modal.unidade_padrao}
                        onChange={(e) => setModal({ ...modal, unidade_padrao: e.target.value.toUpperCase() })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs uppercase"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">Est. Mínimo</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={modal.estoque_minimo}
                        onChange={(e) => setModal({ ...modal, estoque_minimo: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                      Códigos de Barras (um por linha)
                    </label>
                    <textarea
                      rows={2}
                      value={modal.codigos_text}
                      onChange={(e) => setModal({ ...modal, codigos_text: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
              )}

              {/* Se já estava na sessão: escolher Somar ou Substituir */}
              {modal.alreadyInSessionQty > 0 && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-2.5 text-xs">
                  <p className="mb-1.5 font-semibold text-blue-900">
                    Este item já está na sessão com {modal.alreadyInSessionQty} {modal.unidade_informada}:
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setModal({ ...modal, duplicateStrategy: 'sum' })}
                      className={`rounded-md py-1.5 font-bold ${
                        modal.duplicateStrategy === 'sum'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-blue-800'
                      }`}
                    >
                      Somar (+{modal.quantidade || 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setModal({ ...modal, duplicateStrategy: 'replace' })}
                      className={`rounded-md py-1.5 font-bold ${
                        modal.duplicateStrategy === 'replace'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-blue-800'
                      }`}
                    >
                      Substituir (= {modal.quantidade || 0})
                    </button>
                  </div>
                </div>
              )}

              {/* Quantidade e Fator de Conversão */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    {modo === 'INVENTARIO' ? 'Qtd. Contada' : 'Qtd. Entrada'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    autoFocus
                    value={modal.quantidade}
                    onChange={(e) => setModal({ ...modal, quantidade: e.target.value })}
                    className="w-full rounded-xl border-2 border-emerald-500 px-3 py-2 text-center text-lg font-bold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Fator Conv. (ex: 1, 4, 12)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    required
                    value={modal.fator_conversao}
                    onChange={(e) => setModal({ ...modal, fator_conversao: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-center text-lg font-bold"
                  />
                </div>
              </div>

              <div className="rounded-lg bg-slate-100 px-3 py-2 text-center text-xs font-semibold text-slate-700">
                Total aplicado:{' '}
                <strong className="text-emerald-700">
                  {Number(((Number(modal.quantidade) || 0) * (Number(modal.fator_conversao) || 1)).toFixed(4))}{' '}
                  {modal.unidade_padrao}
                </strong>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="rounded-xl border border-slate-300 py-2.5 text-sm font-semibold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white hover:bg-emerald-700"
                >
                  Confirmar Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
