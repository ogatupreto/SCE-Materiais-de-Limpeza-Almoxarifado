import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Camera, CheckCircle2, Package, Plus, Search, Trash2 } from 'lucide-react';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { useNetwork } from '../context/NetworkContext';
import { useSync } from '../context/SyncContext';
import { apiFetch } from '../lib/api';
import { generateClientUuid } from '../lib/syncEngine';
import {
  clearPickingDraft,
  loadPickingDraft,
  loadProductsCache,
  savePickingDraft,
  saveProductsCache,
  type CachedProduct,
} from '../lib/offlineStore';

interface PostoOpt {
  id: number;
  nome: string;
}

interface PickingItem {
  produto_id: number;
  nome: string;
  unidade: string;
  foto_path: string;
  estoque_atual: number;
  quantidade: number;
}

export function PickingPage() {
  const { status: netStatus } = useNetwork();
  const { enqueueEntrega } = useSync();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const editIdParam = searchParams.get('edit');
  const editingId = editIdParam ? Number(editIdParam) : null;

  const [postos, setPostos] = useState<PostoOpt[]>([]);
  const [products, setProducts] = useState<CachedProduct[]>(() => loadProductsCache());
  const [postoId, setPostoId] = useState<number>(0);
  const [observacoes, setObservacoes] = useState('');
  const [itens, setItens] = useState<PickingItem[]>([]);

  const [scannerOn, setScannerOn] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [selectedProd, setSelectedProd] = useState<CachedProduct | null>(null);
  const [qtyInput, setQtyInput] = useState('1');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    async function init() {
      try {
        const [pList, prodList] = await Promise.all([
          apiFetch<PostoOpt[]>('/api/postos'),
          apiFetch<CachedProduct[]>('/api/products'),
        ]);
        setPostos(pList);
        setProducts(prodList);
        saveProductsCache(prodList);
      } catch {
        // Offline: mantém cache local
      }

      if (editingId) {
        const full = await apiFetch<{
          posto_id: number;
          observacoes: string;
          itens: Array<{
            produto_id: number;
            produto_nome: string;
            produto_unidade: string;
            produto_foto: string;
            produto_estoque: number;
            quantidade: number;
          }>;
        }>(`/api/entregas/${editingId}`);
        setPostoId(full.posto_id);
        setObservacoes(full.observacoes || '');
        setItens(
          full.itens.map((i) => ({
            produto_id: i.produto_id,
            nome: i.produto_nome,
            unidade: i.produto_unidade,
            foto_path: i.produto_foto || '',
            estoque_atual: i.produto_estoque,
            quantidade: i.quantidade,
          }))
        );
      } else {
        const draft = loadPickingDraft();
        if (draft && !draft.editingId) {
          setPostoId(draft.posto_id);
          setObservacoes(draft.observacoes);
          setItens(draft.itens);
        }
      }
    }
    void init();
  }, [editingId]);

  // Salva rascunho localmente a cada alteração (resiliência offline)
  useEffect(() => {
    if (!editingId) {
      savePickingDraft({
        editingId: null,
        posto_id: postoId,
        observacoes,
        itens,
        updatedAt: new Date().toISOString(),
      });
    }
  }, [postoId, observacoes, itens, editingId]);

  const filteredProducts = useMemo(() => {
    const q = manualQuery.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(
        (p) =>
          p.nome.toLowerCase().includes(q) ||
          p.codigos_barras.some((cb) => cb.codigo.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [manualQuery, products]);

  function handleBarcodeScan(code: string) {
    setErr('');
    const found = products.find((p) => p.codigos_barras.some((cb) => cb.codigo === code));
    if (!found) {
      setErr(`Código "${code}" não encontrado no catálogo de produtos.`);
      return;
    }
    setSelectedProd(found);
    setQtyInput('1');
  }

  function confirmAddSelected() {
    if (!selectedProd) return;
    const qty = Number(qtyInput);
    if (!qty || qty <= 0) return;

    setItens((prev) => {
      const idx = prev.findIndex((i) => i.produto_id === selectedProd.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantidade: Number((copy[idx].quantidade + qty).toFixed(4)) };
        return copy;
      }
      return [
        ...prev,
        {
          produto_id: selectedProd.id,
          nome: selectedProd.nome,
          unidade: selectedProd.unidade_padrao,
          foto_path: selectedProd.foto_path,
          estoque_atual: selectedProd.estoque_atual,
          quantidade: qty,
        },
      ];
    });
    setSelectedProd(null);
    setManualQuery('');
    setQtyInput('1');
  }

  async function submitOrder(targetStatus: 'EM_SEPARACAO' | 'PRONTO_PARA_ENTREGA') {
    setErr('');
    setMsg('');
    if (!postoId) {
      setErr('Selecione o Posto de Serviço de destino.');
      return;
    }
    if (itens.length === 0) {
      setErr('Adicione ao menos um material à separação.');
      return;
    }
    const payload = {
      client_uuid: editingId ? undefined : generateClientUuid(),
      posto_id: postoId,
      status: targetStatus,
      observacoes,
      itens: itens.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade })),
    };

    if (netStatus === 'offline') {
      if (editingId) {
        setErr('Edição de pedido já existente requer conexão. Seu rascunho continua salvo.');
        return;
      }
      const postoNome = postos.find((p) => p.id === postoId)?.nome || `Posto #${postoId}`;
      await enqueueEntrega(payload, `Separação ${postoNome} (${itens.length} itens)`);
      clearPickingDraft();
      setItens([]);
      setObservacoes('');
      setMsg('Sem conexão: pedido salvo na fila offline e será enviado automaticamente ao reconectar!');
      return;
    }

    try {
      if (editingId) {
        await apiFetch(`/api/entregas/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
        setMsg('Pedido atualizado com sucesso!');
      } else {
        await apiFetch('/api/entregas', { method: 'POST', body: JSON.stringify(payload) });
        clearPickingDraft();
        setItens([]);
        setObservacoes('');
        setMsg(
          targetStatus === 'PRONTO_PARA_ENTREGA'
            ? 'Pedido marcado como PRONTO PARA ENTREGA e baixado do estoque!'
            : 'Rascunho salvo no servidor!'
        );
      }
      setTimeout(() => navigate('/entregas'), 900);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao salvar pedido.');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">
            {editingId ? `Editar Pedido #${editingId}` : 'Separação de Materiais'}
          </h2>
          <p className="text-sm text-slate-500">
            Bipe os produtos pela câmera (estilo mercado) ou digite o nome para inserir manualmente.
          </p>
        </div>
        <button
          onClick={() => setScannerOn((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          <Camera className="h-4 w-4" /> {scannerOn ? 'Desligar Câmera' : 'Bipar Código de Barras'}
        </button>
      </div>

      {err && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</div>}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      {/* Posto de serviço */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <label className="mb-1 block text-xs font-bold text-slate-700 uppercase">
          Destino (Posto de Serviço) *
        </label>
        <select
          value={postoId}
          onChange={(e) => setPostoId(Number(e.target.value))}
          className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-medium"
        >
          <option value={0}>-- Selecione o Posto de Serviço --</option>
          {postos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nome}
            </option>
          ))}
        </select>
      </div>

      {/* Scanner */}
      <BarcodeScanner
        active={scannerOn}
        label="Aponte para o código de barras do produto"
        onScan={handleBarcodeScan}
      />

      {/* Busca Manual */}
      <div className="relative rounded-xl border border-slate-200 bg-white p-4">
        <label className="mb-1 block text-xs font-bold text-slate-700 uppercase">
          Inserção Manual (digite o nome do item)
        </label>
        <div className="relative">
          <Search className="absolute top-3 left-3 h-4 w-4 text-slate-400" />
          <input
            value={manualQuery}
            onChange={(e) => setManualQuery(e.target.value)}
            placeholder="Comece a digitar o nome do material..."
            className="w-full rounded-lg border border-slate-300 py-2.5 pr-3 pl-9 text-sm"
          />
        </div>
        {filteredProducts.length > 0 && (
          <div className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white shadow-sm">
            {filteredProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedProd(p);
                  setQtyInput('1');
                }}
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
                  </p>
                </div>
                <Plus className="h-4 w-4 text-emerald-600" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Lista separada */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 font-bold text-slate-900">Itens Separados ({itens.length})</h3>
        {itens.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum item bipado ou adicionado ainda.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {itens.map((item, idx) => {
              const saldoPrevisto = item.estoque_atual - item.quantidade;
              return (
                <div key={item.produto_id} className="flex items-center justify-between gap-3 py-3">
                  <div className="flex items-center gap-3">
                    {item.foto_path ? (
                      <img src={item.foto_path} alt={item.nome} className="h-12 w-12 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                        <Package className="h-6 w-6" />
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{item.nome}</p>
                      {saldoPrevisto < 0 && (
                        <p className="inline-flex items-center gap-1 text-xs font-semibold text-red-600">
                          <AlertTriangle className="h-3.5 w-3.5" /> Saldo ficará negativo ({saldoPrevisto} {item.unidade})
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="any"
                      min="0.1"
                      value={item.quantidade}
                      onChange={(e) => {
                        const next = [...itens];
                        next[idx] = { ...next[idx], quantidade: Number(e.target.value) || 0 };
                        setItens(next);
                      }}
                      className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-center text-sm font-bold"
                    />
                    <span className="text-xs font-medium text-slate-500">{item.unidade}</span>
                    <button
                      onClick={() => setItens((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <textarea
        value={observacoes}
        onChange={(e) => setObservacoes(e.target.value)}
        rows={2}
        placeholder="Observações da entrega (opcional)..."
        className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm"
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          onClick={() => void submitOrder('EM_SEPARACAO')}
          className="rounded-xl border border-slate-300 bg-white py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
        >
          Salvar Rascunho (Em Separação)
        </button>
        <button
          onClick={() => void submitOrder('PRONTO_PARA_ENTREGA')}
          className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white shadow hover:bg-emerald-700"
        >
          <CheckCircle2 className="h-5 w-5" /> Marcar Pronto para Entrega (Baixar Estoque)
        </button>
      </div>

      {/* Modal Confirmação Visual com Foto do Produto */}
      {selectedProd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
            <p className="mb-2 text-center text-xs font-bold text-emerald-700 uppercase">
              Confirme o Material Selecionado
            </p>
            <div className="mb-3 flex justify-center">
              {selectedProd.foto_path ? (
                <img
                  src={selectedProd.foto_path}
                  alt={selectedProd.nome}
                  className="h-44 w-44 rounded-xl border border-slate-200 object-cover"
                />
              ) : (
                <div className="flex h-36 w-36 flex-col items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                  <Package className="h-12 w-12" />
                  <span className="mt-1 text-xs">Sem foto</span>
                </div>
              )}
            </div>
            <h3 className="text-center text-lg font-bold text-slate-900">{selectedProd.nome}</h3>
            <p className="mb-3 text-center text-xs text-slate-500">
              Saldo atual: <strong>{selectedProd.estoque_atual} {selectedProd.unidade_padrao}</strong>
            </p>

            {selectedProd.estoque_atual - (Number(qtyInput) || 0) < 0 && (
              <div className="mb-3 flex items-center gap-2 rounded-lg bg-red-50 p-2.5 text-xs font-semibold text-red-700">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  Atenção: saldo ficará negativo ({selectedProd.estoque_atual - (Number(qtyInput) || 0)} {selectedProd.unidade_padrao})!
                </span>
              </div>
            )}

            <label className="mb-1 block text-xs font-medium text-slate-700">
              Quantidade ({selectedProd.unidade_padrao})
            </label>
            <input
              type="number"
              step="any"
              min="0.1"
              autoFocus
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              className="mb-4 w-full rounded-xl border-2 border-emerald-500 px-3 py-2.5 text-center text-xl font-bold"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSelectedProd(null)}
                className="rounded-xl border border-slate-300 py-2.5 text-sm font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmAddSelected}
                className="rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white hover:bg-emerald-700"
              >
                Confirmar Item
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
