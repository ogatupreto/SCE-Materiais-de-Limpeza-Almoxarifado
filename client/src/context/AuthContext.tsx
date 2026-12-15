import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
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
  idleWarningSeconds: number | null;
  logoutNotice: string;
  login: (nick: string, senha: string) => Promise<UserSession>;
  logout: (motivo?: 'MANUAL' | 'INATIVIDADE') => Promise<void>;
  refresh: () => Promise<void>;
  continueSession: () => Promise<void>;
  clearLogoutNotice: () => void;
}

const DEFAULT_IDLE_MINUTES = 15;
const WARNING_BEFORE_SECONDS = 60;

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  idleWarningSeconds: null,
  logoutNotice: '',
  login: async () => {
    throw new Error('AuthProvider não inicializado.');
  },
  logout: async () => {},
  refresh: async () => {},
  continueSession: async () => {},
  clearLogoutNotice: () => {},
});

export function AuthProvider({
  children,
  idleMinutesOverride,
}: {
  children: React.ReactNode;
  idleMinutesOverride?: number;
}) {
  const [user, setUser] = useState<UserSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [idleMinutes, setIdleMinutes] = useState<number>(idleMinutesOverride ?? DEFAULT_IDLE_MINUTES);
  const [idleWarningSeconds, setIdleWarningSeconds] = useState<number | null>(null);
  const [logoutNotice, setLogoutNotice] = useState('');

  const seqRef = useRef(0);
  const logoutSeqRef = useRef(0);
  const lastActivityRef = useRef<number>(Date.now());
  const warningActiveRef = useRef(false);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const data = await apiFetch<{ user: UserSession; session_idle_minutes?: number }>('/api/auth/me');
      if (seq === seqRef.current) {
        setUser(data.user);
        if (!idleMinutesOverride && data.session_idle_minutes) {
          setIdleMinutes(data.session_idle_minutes);
        }
        lastActivityRef.current = Date.now();
        warningActiveRef.current = false;
        setIdleWarningSeconds(null);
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
  }, [idleMinutesOverride]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (nick: string, senha: string): Promise<UserSession> => {
      const logoutBefore = logoutSeqRef.current;
      seqRef.current += 1;
      const data = await apiFetch<{ user: UserSession; session_idle_minutes?: number }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ nick, senha }),
      });
      if (!data?.user) {
        throw new Error('Resposta de login inválida do servidor.');
      }
      if (logoutSeqRef.current === logoutBefore) {
        seqRef.current += 1;
        setUser(data.user);
        setLoading(false);
        setLogoutNotice('');
        setIdleWarningSeconds(null);
        warningActiveRef.current = false;
        lastActivityRef.current = Date.now();
        if (!idleMinutesOverride && data.session_idle_minutes) {
          setIdleMinutes(data.session_idle_minutes);
        }
      }
      return data.user;
    },
    [idleMinutesOverride]
  );

  const logout = useCallback(async (motivo: 'MANUAL' | 'INATIVIDADE' = 'MANUAL') => {
    logoutSeqRef.current += 1;
    seqRef.current += 1;
    warningActiveRef.current = false;
    setIdleWarningSeconds(null);
    if (motivo === 'INATIVIDADE') {
      setLogoutNotice('Sessão encerrada automaticamente por inatividade (15 minutos).');
    } else {
      setLogoutNotice('');
    }
    try {
      await apiFetch('/api/auth/logout', {
        method: 'POST',
        ...(motivo === 'INATIVIDADE' ? { body: JSON.stringify({ motivo }) } : {}),
      });
    } catch {
      // Mesmo em falha de rede, encerra a sessão localmente preservando rascunhos no IndexedDB
    } finally {
      setUser(null);
      setLoading(false);
    }
  }, []);

  const continueSession = useCallback(async () => {
    lastActivityRef.current = Date.now();
    warningActiveRef.current = false;
    setIdleWarningSeconds(null);
    await refresh();
  }, [refresh]);

  // Monitor de inatividade (15 minutos com aviso nos últimos 60 segundos)
  useEffect(() => {
    if (!user) {
      setIdleWarningSeconds(null);
      warningActiveRef.current = false;
      return;
    }

    const totalIdleMs = idleMinutes * 60 * 1000;
    const warnThresholdMs = Math.max(0, totalIdleMs - WARNING_BEFORE_SECONDS * 1000);
    lastActivityRef.current = Date.now();

    const onActivity = () => {
      // Quando o modal de aviso já está aberto, exige clique explícito em "Continuar conectado"
      if (warningActiveRef.current) return;
      lastActivityRef.current = Date.now();
    };

    const events: Array<keyof WindowEventMap> = [
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
      'click',
    ];
    for (const ev of events) {
      window.addEventListener(ev, onActivity, { passive: true });
    }

    const tick = setInterval(() => {
      const elapsed = Date.now() - lastActivityRef.current;
      if (elapsed >= totalIdleMs) {
        clearInterval(tick);
        void logout('INATIVIDADE');
        return;
      }
      if (elapsed >= warnThresholdMs) {
        warningActiveRef.current = true;
        const remaining = Math.max(1, Math.ceil((totalIdleMs - elapsed) / 1000));
        setIdleWarningSeconds(remaining);
      }
    }, 1000);

    return () => {
      clearInterval(tick);
      for (const ev of events) {
        window.removeEventListener(ev, onActivity);
      }
    };
  }, [user, idleMinutes, logout]);

  const clearLogoutNotice = useCallback(() => setLogoutNotice(''), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        idleWarningSeconds,
        logoutNotice,
        login,
        logout,
        refresh,
        continueSession,
        clearLogoutNotice,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
