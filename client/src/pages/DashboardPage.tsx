import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ClipboardCheck, ClipboardList, Package, ScanBarcode, Truck } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface DashboardData {
  totalProdutos: number;
  abaixoMinimo: number;
  saldoNegativo: number;
  nfsPendentes: number;
  entregasProntas: number;
  alertasProdutos: Array<{
    id: number;
    tipo_alerta?: 'TIPO' | 'PRODUTO';
    nome: string;
    unidade_padrao: string;
    estoque_atual: number;
    estoque_minimo: number;
    total_produtos?: number;
    foto_path: string;
  }>;
}

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);

  useEffect(() => {
    void apiFetch<DashboardData>('/api/reports/dashboard').then(setData).catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Painel do Almoxarifado</h2>
        <p className="text-sm text-slate-500">Acesso rápido às operações de entrada, separação e alertas de estoque.</p>
      </div>

      {/* Atalhos rápidos Mobile/Desktop */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          to="/inventario"
          className="flex items-center gap-3 rounded-xl bg-teal-600 p-4 text-white shadow-sm hover:bg-teal-700"
        >
          <ClipboardList className="h-8 w-8 shrink-0" />
          <div>
            <p className="font-bold">Inventário / Entrada</p>
            <p className="text-xs text-teal-100">Bipar estoque presencial (offline)</p>
          </div>
        </Link>
        <Link
          to="/separacao"
          className="flex items-center gap-3 rounded-xl bg-emerald-600 p-4 text-white shadow-sm hover:bg-emerald-700"
        >
          <ScanBarcode className="h-8 w-8 shrink-0" />
          <div>
            <p className="font-bold">Nova Separação</p>
            <p className="text-xs text-emerald-100">Bipar materiais pela câmera ou buscar</p>
          </div>
        </Link>
        <Link
          to="/conferir-nfe"
          className="flex items-center gap-3 rounded-xl bg-blue-600 p-4 text-white shadow-sm hover:bg-blue-700"
        >
          <ClipboardCheck className="h-8 w-8 shrink-0" />
          <div>
            <p className="font-bold">Conferir NF-e (Câmera)</p>
            <p className="text-xs text-blue-100">Ler código da DANFE e dar entrada</p>
          </div>
        </Link>
        <Link
          to="/entregas"
          className="flex items-center gap-3 rounded-xl bg-slate-800 p-4 text-white shadow-sm hover:bg-slate-900"
        >
          <Truck className="h-8 w-8 shrink-0" />
          <div>
            <p className="font-bold">Pedidos & Impressão PC</p>
            <p className="text-xs text-slate-300">Imprimir guias e acompanhar entregas</p>
          </div>
        </Link>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Produtos Ativos</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{data?.totalProdutos ?? '-'}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">NFs Pendentes</p>
          <p className="mt-1 text-2xl font-bold text-blue-600">{data?.nfsPendentes ?? '-'}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Prontos p/ Entrega</p>
          <p className="mt-1 text-2xl font-bold text-emerald-600">{data?.entregasProntas ?? '-'}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Abaixo do Mínimo</p>
          <p className="mt-1 text-2xl font-bold text-amber-600">{data?.abaixoMinimo ?? '-'}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Saldo Negativo</p>
          <p className="mt-1 text-2xl font-bold text-red-600">{data?.saldoNegativo ?? '-'}</p>
        </div>
      </div>

      {/* Alertas */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-amber-500" />
          <h3 className="font-bold text-slate-900">Alertas de Estoque (Negativo ou Abaixo do Mínimo)</h3>
        </div>
        {!data?.alertasProdutos?.length ? (
          <p className="text-sm text-slate-500">Nenhum alerta de estoque no momento.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.alertasProdutos.map((p) => {
              const isTipo = p.tipo_alerta === 'TIPO';
              return (
                <div key={`${p.tipo_alerta || 'PRODUTO'}-${p.id}`} className="flex items-center justify-between py-2.5">
                  <div className="flex items-center gap-3">
                    {p.foto_path ? (
                      <img src={p.foto_path} alt={p.nome} className="h-10 w-10 rounded-lg object-cover" />
                    ) : (
                      <div
                        className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                          isTipo ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        <Package className="h-5 w-5" />
                      </div>
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-semibold text-slate-900">{p.nome}</p>
                        {isTipo && (
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-800">
                            Tipo ({p.total_produtos ?? 0} prod.)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        {isTipo ? 'Mínimo do Tipo:' : 'Mínimo:'} {p.estoque_minimo} {p.unidade_padrao}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                      p.estoque_atual < 0
                        ? 'bg-red-100 text-red-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {p.estoque_atual} {p.unidade_padrao}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
