import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileUp, Pause, Pencil, Play, Trash2, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { consumeNdjsonStream, MAX_IMPORT_BYTES } from '../lib/ndjsonStream';
import { useAuth } from '../context/AuthContext';

interface EntradaRow {
  id: number;
  tipo: string;
  modo_atualizacao?: string;
  status: string;
  numero_nf: string;
  nome_fornecedor: string;
  data_emissao: string;
  total_itens: number;
  criado_em: string;
}

interface EntradaItemEdit {
  id?: number;
  produto_id: number;
  descricao_xml: string;
  unidade_xml: string;
  qtd_conferida_xml: number;
  fator_conversao: number;
}

export function EntradasPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<EntradaRow[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Modal revisão crítica (Admin)
  const [revModal, setRevModal] = useState<{
    id: number;
    nome_fornecedor: string;
    numero_nf: string;
    itens: EntradaItemEdit[];
  } | null>(null);
  const [motivoRev, setMotivoRev] = useState('');

  // Modal exclusão crítica (Admin)
  const [delModal, setDelModal] = useState<EntradaRow | null>(null);
  const [motivoDel, setMotivoDel] = useState('');

  // Modal progresso gradual em Stream (XMLs NF-e ≤ 60 MB)
  const [xmlStreamOpen, setXmlStreamOpen] = useState(false);
  const [xmlStreaming, setXmlStreaming] = useState(false);
  const [xmlPaused, setXmlPaused] = useState(false);
  const [xmlTotal, setXmlTotal] = useState(0);
  const [xmlItems, setXmlItems] = useState<
    Array<{ arquivo: string; ok: boolean; id?: number; duplicated?: boolean; error?: string }>
  >([]);
  const xmlPausedRef = useRef(false);
  const xmlAbortRef = useRef<AbortController | null>(null);

  async function load() {
    setRows(await apiFetch<EntradaRow[]>('/api/entradas'));
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleXmlUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    e.target.value = '';
    if (!files?.length) return;
    setErr('');
    setMsg('');

    const fileArr = Array.from(files);
    const totalSize = fileArr.reduce((acc, f) => acc + f.size, 0);
    if (totalSize > MAX_IMPORT_BYTES) {
      setErr('Soma dos XMLs excede o limite máximo de 60 MB por importação em stream.');
      return;
    }

    const fd = new FormData();
    for (const f of fileArr) fd.append('xmls', f);

    setXmlItems([]);
    setXmlTotal(fileArr.length);
    setXmlPaused(false);
    xmlPausedRef.current = false;
    setXmlStreamOpen(true);
    setXmlStreaming(true);

    const ctrl = new AbortController();
    xmlAbortRef.current = ctrl;

    try {
      const collected: Array<{ arquivo: string; ok: boolean; duplicated?: boolean; error?: string }> = [];
      await consumeNdjsonStream<{
        type: string;
        total?: number;
        item?: { arquivo: string; ok: boolean; id?: number; duplicated?: boolean; error?: string };
      }>(
        '/api/entradas/upload-xml-stream',
        { method: 'POST', body: fd },
        {
          isPausedRef: xmlPausedRef,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'item' && ev.item) {
              collected.push(ev.item);
              setXmlItems((prev) => [...prev, ev.item!]);
            }
          },
        }
      );
      const okCount = collected.filter((r) => r.ok && !r.duplicated).length;
      const dupCount = collected.filter((r) => r.duplicated).length;
      setMsg(`Upload em stream concluído: ${okCount} nova(s) NF-e(s) importada(s), ${dupCount} duplicada(s).`);
      await load();
    } catch (ex) {
      if (!(ex instanceof DOMException && ex.name === 'AbortError')) {
        setErr(ex instanceof Error ? ex.message : 'Erro ao importar XML.');
      }
    } finally {
      setXmlStreaming(false);
      xmlPausedRef.current = false;
      setXmlPaused(false);
    }
  }

  async function openCriticalEdit(id: number) {
    const full = await apiFetch<{
      id: number;
      nome_fornecedor: string;
      numero_nf: string;
      itens: EntradaItemEdit[];
    }>(`/api/entradas/${id}`);
    setRevModal(full);
    setMotivoRev('');
  }

  async function submitCriticalEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!revModal) return;
    setErr('');
    try {
      await apiFetch(`/api/entradas/${revModal.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          motivo_revisao: motivoRev,
          nome_fornecedor: revModal.nome_fornecedor,
          numero_nf: revModal.numero_nf,
          itens: revModal.itens.map((i) => ({
            ...i,
            qtd_conferida_xml: Number(i.qtd_conferida_xml),
            fator_conversao: Number(i.fator_conversao),
          })),
        }),
      });
      setRevModal(null);
      setMsg('Revisão crítica aplicada e saldo de estoque recalculado.');
      await load();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Erro na revisão.');
    }
  }

  async function submitCriticalDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!delModal) return;
    setErr('');
    try {
      await apiFetch(`/api/entradas/${delModal.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ motivo_revisao: motivoDel }),
      });
      setDelModal(null);
      setMotivoDel('');
      setMsg('Entrada excluída e saldo estornado com sucesso.');
      await load();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Erro ao excluir.');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Entradas de Estoque (NF-e e Revisão)</h2>
          <p className="text-sm text-slate-500">
            Importe XMLs de NF-e e acompanhe o histórico completo de entradas realizadas.
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
          <FileUp className="h-4 w-4" /> Importar XML NF-e
          <input type="file" accept=".xml" multiple onChange={handleXmlUpload} className="hidden" />
        </label>
      </div>

      {err && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</div>}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-4 py-3">#</th>
              <th className="px-4 py-3">NF / Tipo</th>
              <th className="px-4 py-3">Fornecedor</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Itens</th>
              <th className="px-4 py-3">Data</th>
              {user?.tier === 'ADMIN' && <th className="px-4 py-3 text-right">Revisão Crítica</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="px-4 py-3 font-mono text-xs">{r.id}</td>
                <td className="px-4 py-3 font-medium">
                  {r.numero_nf || '-'}{' '}
                  <span className="text-xs text-slate-500">
                    (
                    {r.tipo === 'NFE'
                      ? 'NF-e'
                      : r.modo_atualizacao === 'INVENTARIO'
                        ? 'INVENTÁRIO'
                        : 'ENTRADA'}
                    )
                  </span>
                </td>
                <td className="px-4 py-3">{r.nome_fornecedor}</td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      r.status === 'CONFIRMADA'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {r.status}
                  </span>
                </td>
                <td className="px-4 py-3">{r.total_itens}</td>
                <td className="px-4 py-3 text-xs text-slate-500">{r.criado_em}</td>
                {user?.tier === 'ADMIN' && (
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex gap-2">
                      <button
                        onClick={() => void openCriticalEdit(r.id)}
                        className="rounded-lg p-1.5 text-amber-700 hover:bg-amber-50"
                        title="Revisão Crítica (Editar)"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => {
                          setDelModal(r);
                          setMotivoDel('');
                        }}
                        className="rounded-lg p-1.5 text-red-600 hover:bg-red-50"
                        title="Excluir / Estornar Entrada"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Modal Revisão Crítica */}
      {revModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start gap-3 rounded-xl border-2 border-red-300 bg-red-50 p-3 text-red-900">
              <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-red-600" />
              <div className="text-xs">
                <p className="text-sm font-bold">ATENÇÃO — EDIÇÃO CRÍTICA DE ENTRADA</p>
                <p>
                  Alterar itens, quantidades ou fatores de conversão nesta etapa recalcula diretamente o saldo atual de estoque e grava registro de auditoria. Faça com extremo cuidado.
                </p>
              </div>
            </div>

            <form onSubmit={submitCriticalEdit} className="space-y-3">
              {revModal.itens.map((it, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2 rounded-lg border border-slate-200 p-2.5 text-xs">
                  <div className="col-span-6 font-medium">{it.descricao_xml}</div>
                  <div className="col-span-3">
                    <label className="text-[10px] text-slate-500">Qtd ({it.unidade_xml})</label>
                    <input
                      type="number"
                      step="any"
                      value={it.qtd_conferida_xml}
                      onChange={(e) => {
                        const next = [...revModal.itens];
                        next[idx] = { ...next[idx], qtd_conferida_xml: Number(e.target.value) };
                        setRevModal({ ...revModal, itens: next });
                      }}
                      className="w-full rounded border border-slate-300 px-2 py-1"
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="text-[10px] text-slate-500">Fator Conv.</label>
                    <input
                      type="number"
                      step="any"
                      value={it.fator_conversao}
                      onChange={(e) => {
                        const next = [...revModal.itens];
                        next[idx] = { ...next[idx], fator_conversao: Number(e.target.value) };
                        setRevModal({ ...revModal, itens: next });
                      }}
                      className="w-full rounded border border-slate-300 px-2 py-1"
                    />
                  </div>
                </div>
              ))}

              <div>
                <label className="mb-1 block text-xs font-bold text-red-700">
                  Motivo da Revisão Crítica (obrigatório)
                </label>
                <input
                  required
                  minLength={5}
                  value={motivoRev}
                  onChange={(e) => setMotivoRev(e.target.value)}
                  placeholder="Descreva o motivo da correção..."
                  className="w-full rounded-lg border border-red-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRevModal(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700"
                >
                  Confirmar Revisão Crítica
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Stream Gradual de XMLs NF-e */}
      {xmlStreamOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">Importação de XMLs NF-e (Stream ≤ 60 MB)</h3>
                <p className="text-xs text-slate-500">
                  Processados: {xmlItems.length} de {xmlTotal}
                  {xmlPaused ? ' (Pausado)' : ''}
                </p>
              </div>
              {xmlStreaming && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !xmlPaused;
                      xmlPausedRef.current = next;
                      setXmlPaused(next);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950"
                  >
                    {xmlPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    {xmlPaused ? 'Retomar' : 'Pausar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      xmlPausedRef.current = false;
                      setXmlPaused(false);
                      xmlAbortRef.current?.abort();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancelar
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 space-y-1.5 overflow-auto text-xs">
              {xmlItems.map((it, idx) => (
                <div key={idx} className="flex items-center justify-between rounded-lg border border-slate-200 p-2">
                  <span className="truncate font-medium text-slate-800">{it.arquivo}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      !it.ok
                        ? 'bg-red-100 text-red-700'
                        : it.duplicated
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {!it.ok ? it.error || 'Erro' : it.duplicated ? 'Duplicada' : `Importada #${it.id}`}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-3 flex justify-end border-t border-slate-200 pt-2">
              <button
                type="button"
                disabled={xmlStreaming}
                onClick={() => setXmlStreamOpen(false)}
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Exclusão Crítica */}
      {delModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start gap-3 rounded-xl border-2 border-red-300 bg-red-50 p-3 text-red-900">
              <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-red-600" />
              <div className="text-xs">
                <p className="text-sm font-bold">EXCLUSÃO CRÍTICA DE ENTRADA #{delModal.id}</p>
                <p>
                  Se a entrada já estiver confirmada, todo o saldo adicionado por ela será estornado automaticamente do estoque.
                </p>
              </div>
            </div>
            <form onSubmit={submitCriticalDelete} className="space-y-3">
              <input
                required={delModal.status === 'CONFIRMADA'}
                minLength={delModal.status === 'CONFIRMADA' ? 5 : 0}
                value={motivoDel}
                onChange={(e) => setMotivoDel(e.target.value)}
                placeholder="Motivo da exclusão/estorno..."
                className="w-full rounded-lg border border-red-300 px-3 py-2 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDelModal(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white"
                >
                  Excluir Entrada
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
