import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCheck, FileText, Pencil, Printer, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface EntregaRow {
  id: number;
  posto_nome: string;
  status: string;
  separador_nome: string;
  total_itens: number;
  total_quantidade: number;
  total_impressoes: number;
  recebido_por: string;
  criado_em: string;
}

export function EntregasPage() {
  const [rows, setRows] = useState<EntregaRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function load() {
    setRows(await apiFetch<EntregaRow[]>(`/api/entregas?status=${statusFilter}`));
  }

  useEffect(() => {
    void load();
  }, [statusFilter]);

  async function handlePrintPc(id: number) {
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ arquivo: string; impressora: string }>(`/api/entregas/${id}/imprimir-pc`, {
        method: 'POST',
      });
      setMsg(`Enviado para "${res.impressora}"! PDF salvo: ${res.arquivo}`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao imprimir no PC.');
    }
  }

  async function handleConfirmSigned(id: number) {
    const recebido_por = prompt('Nome de quem assinou o recebimento no posto (mínimo 2 caracteres):');
    if (recebido_por === null) return;
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/entregas/${id}/confirmar-entrega`, {
        method: 'POST',
        body: JSON.stringify({ recebido_por: recebido_por.trim() }),
      });
      setMsg(`Pedido #${id} marcado como ENTREGUE/ASSINADO.`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao confirmar entrega.');
    }
  }

  async function handleCancel(id: number) {
    if (!confirm(`Cancelar Pedido #${id}? O estoque baixado será estornado automaticamente.`)) return;
    await apiFetch(`/api/entregas/${id}`, { method: 'DELETE' });
    setMsg(`Pedido #${id} cancelado e estoque estornado.`);
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Pedidos de Entrega</h2>
          <p className="text-sm text-slate-500">
            Imprima direto na impressora do PC pelo celular ou visualize o PDF A4 para coletar assinaturas.
          </p>
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="ALL">Todos os status</option>
          <option value="EM_SEPARACAO">Em Separação</option>
          <option value="PRONTO_PARA_ENTREGA">Pronto para Entrega</option>
          <option value="IMPRESSO">Impresso</option>
          <option value="ENTREGUE">Entregue / Assinado</option>
          <option value="CANCELADA">Cancelados</option>
        </select>
      </div>

      {err && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</div>}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      <div className="space-y-3">
        {rows.map((r) => (
          <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-slate-500">#{r.id}</span>
                  <h3 className="text-base font-bold text-slate-900">{r.posto_nome}</h3>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      r.status === 'ENTREGUE'
                        ? 'bg-emerald-100 text-emerald-800'
                        : r.status === 'PRONTO_PARA_ENTREGA'
                          ? 'bg-blue-100 text-blue-800'
                          : r.status === 'IMPRESSO'
                            ? 'bg-purple-100 text-purple-800'
                            : r.status === 'CANCELADA'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {r.total_itens} item(ns) ({r.total_quantidade} un.) · Separador: {r.separador_nome || '-'} · {r.criado_em}
                  {r.total_impressoes > 0 && ` · Impresso ${r.total_impressoes}x`}
                  {r.recebido_por && ` · Recebido por: ${r.recebido_por}`}
                </p>
              </div>

              {r.status !== 'CANCELADA' && (
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => void handlePrintPc(r.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Printer className="h-3.5 w-3.5" /> Imprimir no PC
                  </button>
                  <a
                    href={`/api/entregas/${r.id}/pdf`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileText className="h-3.5 w-3.5" /> Abrir PDF
                  </a>
                  <Link
                    to={`/separacao?edit=${r.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Editar
                  </Link>
                  {r.status !== 'ENTREGUE' && (
                    <button
                      onClick={() => void handleConfirmSigned(r.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <CheckCheck className="h-3.5 w-3.5" /> Assinado
                    </button>
                  )}
                  <button
                    onClick={() => void handleCancel(r.id)}
                    className="rounded-lg p-2 text-red-500 hover:bg-red-50"
                    title="Cancelar e estornar estoque"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
