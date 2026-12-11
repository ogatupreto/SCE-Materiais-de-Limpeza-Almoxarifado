import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';

export interface UserSession {
  id: number;
  nome: string;
  tier: 'ADMIN' | 'USUARIO';
  nick: string;
  precisa_trocar_senha: number;
}

interface AuthContextValue {
  user: UserSession | null;
  loading: boolean;
  login: (nick: string, senha: string) => Promise<UserSession>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  login: async () => {
    throw new Error('AuthProvider não inicializado.');
  },
  logout: async () => {},
  refresh: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserSession | null>(null);
  const [loading, setLoading] = useState(true);
  const seqRef = useRef(0);
  const logoutSeqRef = useRef(0);

  async function refresh() {
    const seq = ++seqRef.current;
    try {
      const data = await apiFetch<{ user: UserSession }>('/api/auth/me');
      if (seq === seqRef.current) {
        setUser(data.user);
      }
    } catch {
      if (seq === seqRef.current) {
        setUser(null);
      }
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function login(nick: string, senha: string): Promise<UserSession> {
    const logoutBefore = logoutSeqRef.current;
    seqRef.current += 1;
    const data = await apiFetch<{ user: UserSession }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ nick, senha }),
    });
    if (!data?.user) {
      throw new Error('Resposta de login inválida do servidor.');
    }
    // Só ignora se o usuário clicou explicitamente em logout durante a chamada
    if (logoutSeqRef.current === logoutBefore) {
      seqRef.current += 1; // Invalida qualquer refresh() antigo ainda em voo
      setUser(data.user);
      setLoading(false);
    }
    return data.user;
  }

  async function logout() {
    logoutSeqRef.current += 1;
    seqRef.current += 1;
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Mesmo em falha de rede, encerra a sessão localmente
    } finally {
      setUser(null);
      setLoading(false);
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
