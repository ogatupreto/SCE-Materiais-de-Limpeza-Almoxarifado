import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, Lock, PackageCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';

export function LoginPage({
  forcePasswordChange = false,
  initialNick = '',
}: {
  forcePasswordChange?: boolean;
  initialNick?: string;
} = {}) {
  const { login, logout, logoutNotice } = useAuth();
  const navigate = useNavigate();
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);
  const [nick, setNick] = useState(initialNick);
  const [senha, setSenha] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Modal alteração de senha própria
  const [showChange, setShowChange] = useState(forcePasswordChange);
  const [cpNick, setCpNick] = useState(initialNick);
  const [cpCpf, setCpCpf] = useState('');
  const [cpNasc, setCpNasc] = useState('');
  const [cpNovaSenha, setCpNovaSenha] = useState('');
  const [cpMsg, setCpMsg] = useState('');
  const [cpErr, setCpErr] = useState('');

  // Ao teclar Enter em qualquer ponto da tela de login (fora do modal), aciona o clique no botão Entrar
  useEffect(() => {
    if (showChange) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      // Evita duplicar se o foco já está em um botão diferente ou no próprio botão submit
      if (target?.tagName === 'BUTTON' || target?.tagName === 'TEXTAREA') return;
      e.preventDefault();
      if (!busy) {
        submitBtnRef.current?.click();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showChange, busy]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await login(nick.trim(), senha);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha no login.');
    } finally {
      setBusy(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setCpErr('');
    setCpMsg('');
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          nick: cpNick,
          cpf: cpCpf,
          data_nascimento: cpNasc,
          nova_senha: cpNovaSenha,
        }),
      });
      setCpMsg(res.message || 'Senha alterada com sucesso!');
      setCpNovaSenha('');
      if (forcePasswordChange) {
        await logout();
        setShowChange(false);
      }
    } catch (err) {
      setCpErr(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl md:p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-600 text-white">
            <PackageCheck className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">SCE — Almoxarifado</h1>
          <p className="text-sm text-slate-500">Controle de Estoque de Materiais de Limpeza</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          {logoutNotice && !error && (
            <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              {logoutNotice}
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}
          <div>
            <label htmlFor="login-nick" className="mb-1 block text-sm font-medium text-slate-700">
              Nick
            </label>
            <input
              id="login-nick"
              type="text"
              required
              autoFocus
              autoComplete="username"
              value={nick}
              onChange={(e) => setNick(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none"
              placeholder="Seu nick de acesso"
            />
          </div>
          <div>
            <label htmlFor="login-senha" className="mb-1 block text-sm font-medium text-slate-700">
              Senha
            </label>
            <input
              id="login-senha"
              type="password"
              required
              autoComplete="current-password"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none"
              placeholder="••••••••"
            />
          </div>
          <button
            ref={submitBtnRef}
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {busy ? 'Entrando...' : 'Entrar'}
          </button>
        </form>

        <div className="mt-5 text-center">
          <button
            type="button"
            onClick={() => {
              setShowChange(true);
              setCpMsg('');
              setCpErr('');
            }}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 hover:underline"
          >
            <KeyRound className="h-4 w-4" /> Alterar minha senha
          </button>
        </div>
      </div>

      {showChange && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="mb-1 text-lg font-bold text-slate-900">Alterar Senha</h2>
            <p className="mb-4 text-xs text-slate-500">
              Confirme os dados cadastrados para o seu nick (CPF e Data de Nascimento).
            </p>
            <form onSubmit={handleChangePassword} className="space-y-3">
              {cpErr && <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">{cpErr}</div>}
              {cpMsg && <div className="rounded-lg bg-emerald-50 p-2.5 text-xs text-emerald-700">{cpMsg}</div>}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Nick</label>
                <input
                  required
                  value={cpNick}
                  onChange={(e) => setCpNick(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">CPF (somente números ou formatado)</label>
                <input
                  required
                  value={cpCpf}
                  onChange={(e) => setCpCpf(e.target.value)}
                  placeholder="000.000.000-00"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Data de Nascimento</label>
                <input
                  type="date"
                  required
                  value={cpNasc}
                  onChange={(e) => setCpNasc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Nova Senha</label>
                <input
                  type="password"
                  required
                  minLength={4}
                  value={cpNovaSenha}
                  onChange={(e) => setCpNovaSenha(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowChange(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                >
                  Confirmar Nova Senha
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
