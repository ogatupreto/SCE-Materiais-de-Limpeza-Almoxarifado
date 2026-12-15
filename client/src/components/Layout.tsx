import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Building2,
  ClipboardCheck,
  ClipboardList,
  CloudUpload,
  FileInput,
  LayoutDashboard,
  LogOut,
  Package,
  RefreshCw,
  ScanBarcode,
  Settings,
  Truck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNetwork } from '../context/NetworkContext';
import { useSync } from '../context/SyncContext';

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, logout, idleWarningSeconds, continueSession } = useAuth();
  const { status } = useNetwork();
  const { pendingCount, syncing, lastSyncNotice, syncNow } = useSync();
  const location = useLocation();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate('/', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }

  const navItems = [
    { to: '/', label: 'Início', icon: LayoutDashboard, adminOnly: false },
    { to: '/inventario', label: 'Inventário', icon: ClipboardList, adminOnly: false },
    { to: '/separacao', label: 'Separação', icon: ScanBarcode, adminOnly: false },
    { to: '/entregas', label: 'Entregas', icon: Truck, adminOnly: false },
    { to: '/conferir-nfe', label: 'Conferir NF-e', icon: ClipboardCheck, adminOnly: false },
    { to: '/entradas', label: 'Entradas', icon: FileInput, adminOnly: false },
    { to: '/produtos', label: 'Produtos', icon: Package, adminOnly: false },
    { to: '/relatorios', label: 'Relatórios', icon: BarChart3, adminOnly: false },
    { to: '/postos', label: 'Postos', icon: Building2, adminOnly: true },
    { to: '/usuarios', label: 'Usuários', icon: Users, adminOnly: true },
    { to: '/configuracoes', label: 'Config.', icon: Settings, adminOnly: true },
  ].filter((item) => !item.adminOnly || user?.tier === 'ADMIN');

  const mobileNav = navItems.slice(0, 5);

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 md:flex-row">
      {/* Sidebar Desktop */}
      <aside className="no-print hidden w-64 shrink-0 flex-col bg-slate-900 text-slate-100 md:flex">
        <div className="border-b border-slate-800 px-5 py-4">
          <h1 className="text-lg font-bold tracking-tight text-white">SCE Almoxarifado</h1>
          <p className="text-xs text-slate-400">Materiais de Limpeza</p>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = location.pathname === item.to;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-4">
          <div className="mb-3 flex items-center justify-between text-xs">
            <div>
              <p className="font-semibold text-white">{user?.nome}</p>
              <p className="text-slate-400">
                @{user?.nick} · {user?.tier}
              </p>
            </div>
            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              title="Sair"
              aria-label="Sair"
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50"
            >
              <LogOut className="h-4 w-4" />
              <span>{loggingOut ? 'Saindo...' : 'Sair'}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main */}
      <div className="flex flex-1 flex-col pb-20 md:pb-0">
        {/* Top Connection Bar */}
        <header className="no-print sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5 shadow-xs">
          <div className="flex items-center gap-2 md:hidden">
            <span className="font-bold text-slate-900">SCE Almoxarifado</span>
          </div>
          <div className="hidden text-sm font-medium text-slate-600 md:block">
            Controle de Estoque — Materiais de Limpeza
          </div>

          <div className="flex items-center gap-2">
            {pendingCount > 0 && (
              <button
                type="button"
                disabled={syncing || status === 'offline'}
                onClick={() => void syncNow()}
                title="Sincronizar lotes salvos offline"
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-200 disabled:opacity-70"
              >
                {syncing ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                <span>
                  {syncing ? 'Sincronizando...' : `${pendingCount} pend.`}
                </span>
              </button>
            )}
            {status === 'online' && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
                <Wifi className="h-3.5 w-3.5" /> Online
              </span>
            )}
            {status === 'unstable' && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                <Wifi className="h-3.5 w-3.5 animate-pulse" /> Rede instável...
              </span>
            )}
            {status === 'offline' && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-700">
                <WifiOff className="h-3.5 w-3.5" /> Sem conexão
              </span>
            )}

            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 md:hidden"
              title="Sair"
              aria-label="Sair"
            >
              <LogOut className="h-4 w-4" />
              <span>Sair</span>
            </button>
          </div>
        </header>

        {status !== 'online' && (
          <div
            className={`no-print px-4 py-2 text-center text-xs font-medium ${
              status === 'offline'
                ? 'bg-red-600 text-white'
                : 'bg-amber-500 text-slate-950'
            }`}
          >
            {status === 'offline'
              ? 'Sem conexão com o servidor. Inventário e Separação continuam funcionando offline e sincronizarão automaticamente ao reconectar.'
              : 'Conexão instável com o servidor. Seus lançamentos estão protegidos no cache local.'}
          </div>
        )}
        {lastSyncNotice && pendingCount === 0 && (
          <div className="no-print bg-emerald-600 px-4 py-1.5 text-center text-xs font-medium text-white">
            {lastSyncNotice}
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-6">{children}</main>
      </div>

      {/* Modal Aviso de Inatividade (últimos 60 segundos antes de encerrar aos 15 min) */}
      {idleWarningSeconds !== null && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl"
          >
            <h3 className="text-lg font-bold text-slate-900">Sessão prestes a expirar</h3>
            <p className="mt-2 text-sm text-slate-600">
              Por inatividade, sua sessão será encerrada em{' '}
              <strong className="text-red-600">{idleWarningSeconds}s</strong>.
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Seus rascunhos locais de separação/inventário permanecerão salvos no aparelho.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-lg border border-slate-300 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Sair agora
              </button>
              <button
                type="button"
                onClick={() => void continueSession()}
                className="rounded-lg bg-emerald-600 py-2 text-sm font-bold text-white hover:bg-emerald-700"
              >
                Continuar conectado
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Nav Mobile */}
      <nav className="no-print fixed right-0 bottom-0 left-0 z-40 grid grid-cols-5 border-t border-slate-200 bg-white md:hidden">
        {mobileNav.map((item) => {
          const Icon = item.icon;
          const active = location.pathname === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              className={`flex flex-col items-center justify-center py-2 text-[11px] font-medium ${
                active ? 'text-emerald-600' : 'text-slate-500'
              }`}
            >
              <Icon className="mb-0.5 h-5 w-5" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
