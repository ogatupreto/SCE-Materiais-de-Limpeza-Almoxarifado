import React, { useEffect, useState } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface UserRow {
  id: number;
  nome: string;
  tier: 'ADMIN' | 'USUARIO';
  nick: string;
  cpf_mascarado: string;
  data_nascimento: string;
  ativo: boolean;
}

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [nome, setNome] = useState('');
  const [tier, setTier] = useState<'ADMIN' | 'USUARIO'>('USUARIO');
  const [nick, setNick] = useState('');
  const [cpf, setCpf] = useState('');
  const [nasc, setNasc] = useState('');
  const [senha, setSenha] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function load() {
    setUsers(await apiFetch<UserRow[]>('/api/users'));
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ nome, tier, nick, cpf, data_nascimento: nasc, senha }),
      });
      setNome('');
      setNick('');
      setCpf('');
      setNasc('');
      setSenha('');
      setMsg('Usuário cadastrado com sucesso!');
      await load();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Erro ao criar usuário.');
    }
  }

  async function handleReset(u: UserRow) {
    const nova = prompt(`Digite a nova senha para ${u.nome} (@${u.nick}):`);
    if (!nova || nova.length < 4) return;
    await apiFetch(`/api/users/${u.id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ nova_senha: nova }),
    });
    setMsg(`Senha de @${u.nick} redefinida com sucesso.`);
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Usuários e Permissões</h2>
        <p className="text-sm text-slate-500">
          Cadastro de colaboradores (Admin / Usuário) e reset de senhas.
        </p>
      </div>

      {err && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</div>}
      {msg && <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{msg}</div>}

      <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-3">
        <input required value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Nome do Colaborador *" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <select value={tier} onChange={(e) => setTier(e.target.value as 'ADMIN' | 'USUARIO')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
          <option value="USUARIO">Tier: Usuário</option>
          <option value="ADMIN">Tier: Admin</option>
        </select>
        <input required value={nick} onChange={(e) => setNick(e.target.value)} placeholder="Nick *" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <input required value={cpf} onChange={(e) => setCpf(e.target.value)} placeholder="CPF (11 dígitos) *" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <input type="date" required value={nasc} onChange={(e) => setNasc(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <input type="password" required minLength={4} value={senha} onChange={(e) => setSenha(e.target.value)} placeholder="Senha inicial *" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 md:col-span-3">
          <Plus className="h-4 w-4" /> Cadastrar Colaborador
        </button>
      </form>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Colaborador</th>
              <th className="px-4 py-3">Nick</th>
              <th className="px-4 py-3">Tier</th>
              <th className="px-4 py-3">CPF</th>
              <th className="px-4 py-3">Nascimento</th>
              <th className="px-4 py-3 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-medium">{u.nome}</td>
                <td className="px-4 py-3 font-mono text-xs">@{u.nick}</td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${u.tier === 'ADMIN' ? 'bg-purple-100 text-purple-800' : 'bg-slate-100 text-slate-700'}`}>
                    {u.tier}
                  </span>
                </td>
                <td className="px-4 py-3 font-mono text-xs">{u.cpf_mascarado}</td>
                <td className="px-4 py-3 text-xs">{u.data_nascimento}</td>
                <td className="px-4 py-3 text-right">
                  <button
                    onClick={() => void handleReset(u)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" /> Resetar Senha
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
