import { useEffect, useState } from 'react';
import { Camera, CheckCircle2, Package, Search } from 'lucide-react';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { apiFetch } from '../lib/api';

interface ProductOpt {
  id: number;
  nome: string;
  unidade_padrao: string;
  foto_path: string;
}

interface EntradaItem {
  id: number;
  produto_id: number | null;
  codigo_xml: string;
  descricao_xml: string;
  unidade_xml: string;
  qtd_xml: number;
  fator_conversao: number;
  qtd_conferida_xml: number;
  observacao_divergencia: string;
  produto_foto?: string;
}

interface EntradaDetail {
  id: number;
  numero_nf: string;
  nome_fornecedor: string;
  chave_acesso: string;
  status: string;
  itens: EntradaItem[];
}

export function NfeCheckPage() {
  const [scannerOn, setScannerOn] = useState(false);
  const [chaveInput, setChaveInput] = useState('');
  const [pendentes, setPendentes] = useState<Array<{ id: number; numero_nf: string; nome_fornecedor: string; chave_acesso: string }>>([]);
  const [products, setProducts] = useState<ProductOpt[]>([]);
  const [entrada, setEntrada] = useState<EntradaDetail | null>(null);
  const [obs, setObs] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function loadBase() {
    const [pends, prods] = await Promise.all([
      apiFetch<typeof pendentes>('/api/entradas?status=PENDENTE_CONFERENCIA'),
      apiFetch<ProductOpt[]>('/api/products'),
    ]);
    setPendentes(pends);
    setProducts(prods);
  }

  useEffect(() => {
    void loadBase();
  }, []);

  async function fetchByChave(raw: string) {
    setErr('');
    setMsg('');
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 44) {
      setErr('A chave de acesso da DANFE deve conter 44 dígitos.');
      return;
    }
    try {
      const data = await apiFetch<EntradaDetail>(`/api/entradas/chave/${digits}`);
      setEntrada(data);
      setScannerOn(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'NF-e não encontrada.');
    }
  }

  async function fetchById(id: number) {
    setErr('');
    setMsg('');
    const data = await apiFetch<EntradaDetail>(`/api/entradas/${id}`);
    setEntrada(data);
    setScannerOn(false);
  }

  function updateItem(idx: number, patch: Partial<EntradaItem>) {
    if (!entrada) return;
    const next = [...entrada.itens];
    next[idx] = { ...next[idx], ...patch };
    setEntrada({ ...entrada, itens: next });
  }

  async function handleConfirm() {
    if (!entrada) return;
    setErr('');
    const missing = entrada.itens.find((i) => !i.produto_id);
    if (missing) {
      setErr(`Vincule o item "${missing.descricao_xml}" a um produto do estoque antes de confirmar.`);
      return;
    }
    try {
      await apiFetch(`/api/entradas/${entrada.id}/confirmar`, {
        method: 'POST',
        body: JSON.stringify({
          observacoes: obs,
          itens: entrada.itens.map((i) => ({
            id: i.id,
            produto_id: i.produto_id,
            fator_conversao: Number(i.fator_conversao) || 1,
            qtd_conferida_xml: Number(i.qtd_conferida_xml) || 0,
            observacao_divergencia: i.observacao_divergencia || '',
            salvar_mapeamento: true,
          })),
        }),
      });
      setMsg(`NF-e ${entrada.numero_nf} confirmada e lançada no estoque!`);
      setEntrada(null);
      setObs('');
      await loadBase();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao confirmar entrada.');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Conferir NF-e (Recebimento)</h2>
          <p className="text-sm text-slate-500">
            Leia o código de barras da DANFE pelo celular ou selecione uma NF pendente para conferir e dar entrada.
          </p>
        </div>
        <button
          onClick={() => setScannerOn((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
        >
          <Camera className="h-4 w-4" /> {scannerOn ? 'Fechar Câmera' : 'Ler Código da DANFE'}
        </button>
      </div>

      {err && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</div>}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      <BarcodeScanner
        active={scannerOn}
        label="Aponte a câmera para o código de barras de 44 dígitos da DANFE"
        onScan={(code) => {
          setChaveInput(code);
          void fetchByChave(code);
        }}
      />

      {!entrada ? (
        <div className="space-y-4">
          <div className="flex gap-2">
            <input
              value={chaveInput}
              onChange={(e) => setChaveInput(e.target.value)}
              placeholder="Ou cole/digite a chave de acesso de 44 dígitos..."
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
            />
            <button
              onClick={() => void fetchByChave(chaveInput)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white"
            >
              <Search className="h-4 w-4" /> Buscar
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="mb-3 font-bold text-slate-900">NFs Pendentes de Conferência ({pendentes.length})</h3>
            {pendentes.length === 0 ? (
              <p className="text-sm text-slate-500">Nenhuma NF-e pendente. Suba o XML na aba Entradas ou salve na pasta monitorada.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendentes.map((nf) => (
                  <button
                    key={nf.id}
                    onClick={() => void fetchById(nf.id)}
                    className="flex w-full items-center justify-between py-3 text-left hover:bg-slate-50"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">
                        NF {nf.numero_nf || `#${nf.id}`} — {nf.nome_fornecedor}
                      </p>
                      <p className="font-mono text-xs text-slate-400">{nf.chave_acesso}</p>
                    </div>
                    <span className="rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700">
                      Conferir
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 p-4">
            <div>
              <p className="text-xs font-semibold text-blue-700 uppercase">Conferência em andamento</p>
              <h3 className="text-lg font-bold text-slate-900">
                NF {entrada.numero_nf} — {entrada.nome_fornecedor}
              </h3>
            </div>
            <button
              onClick={() => setEntrada(null)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium"
            >
              Voltar
            </button>
          </div>

          <div className="space-y-3">
            {entrada.itens.map((item, idx) => {
              const prod = products.find((p) => p.id === item.produto_id);
              const totalEstoque = Number(((Number(item.qtd_conferida_xml) || 0) * (Number(item.fator_conversao) || 1)).toFixed(4));
              return (
                <div key={item.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
                  <div className="flex items-start gap-3">
                    {prod?.foto_path ? (
                      <img src={prod.foto_path} alt={prod.nome} className="h-14 w-14 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                        <Package className="h-6 w-6" />
                      </div>
                    )}
                    <div className="flex-1 space-y-2">
                      <p className="text-sm font-bold text-slate-900">{item.descricao_xml}</p>
                      <p className="text-xs text-slate-500">
                        XML: <strong>{item.qtd_xml} {item.unidade_xml}</strong> (Cód: {item.codigo_xml || '-'})
                      </p>

                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700">Produto no Estoque</label>
                        <select
                          value={item.produto_id || ''}
                          onChange={(e) => updateItem(idx, { produto_id: Number(e.target.value) || null })}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                        >
                          <option value="">-- Selecione o produto --</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.nome} ({p.unidade_padrao})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-600">
                            Qtd Conferida ({item.unidade_xml})
                          </label>
                          <input
                            type="number"
                            step="any"
                            value={item.qtd_conferida_xml}
                            onChange={(e) => updateItem(idx, { qtd_conferida_xml: Number(e.target.value) })}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-600">
                            Fator Conv. (ex: 4, 10, 12)
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.001"
                            value={item.fator_conversao}
                            onChange={(e) => updateItem(idx, { fator_conversao: Number(e.target.value) })}
                            className="w-full rounded-lg border border-blue-400 bg-blue-50/40 px-2.5 py-1.5 text-sm font-semibold"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-emerald-700">
                            Entrará no Estoque
                          </label>
                          <div className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm font-bold text-emerald-800">
                            {totalEstoque} {prod?.unidade_padrao || 'UN'}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <textarea
            value={obs}
            onChange={(e) => setObs(e.target.value)}
            placeholder="Observações da conferência (opcional)..."
            rows={2}
            className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm"
          />

          <button
            onClick={() => void handleConfirm()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-base font-bold text-white shadow hover:bg-emerald-700"
          >
            <CheckCircle2 className="h-5 w-5" /> Confirmar Entrada no Estoque
          </button>
        </div>
      )}
    </div>
  );
}
