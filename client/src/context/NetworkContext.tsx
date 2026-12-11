import React, { createContext, useContext, useEffect, useState } from 'react';

export type NetworkStatus = 'online' | 'unstable' | 'offline';

interface NetworkContextValue {
  status: NetworkStatus;
  lastChecked: Date | null;
}

const NetworkContext = createContext<NetworkContextValue>({
  status: 'online',
  lastChecked: null,
});

export function NetworkProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<NetworkStatus>(navigator.onLine ? 'online' : 'offline');
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  useEffect(() => {
    let failures = 0;
    let active = true;

    async function ping() {
      if (!navigator.onLine) {
        if (active) setStatus('offline');
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      try {
        const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (!active) return;
        if (res.ok) {
          failures = 0;
          setStatus('online');
          setLastChecked(new Date());
        } else {
          failures += 1;
          setStatus(failures >= 2 ? 'offline' : 'unstable');
        }
      } catch {
        clearTimeout(timer);
        if (!active) return;
        failures += 1;
        setStatus(failures >= 2 ? 'offline' : 'unstable');
      }
    }

    const onOnline = () => {
      void ping();
    };
    const onOffline = () => {
      setStatus('offline');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    void ping();
    const interval = setInterval(() => void ping(), 6000);

    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return <NetworkContext.Provider value={{ status, lastChecked }}>{children}</NetworkContext.Provider>;
}

export function useNetwork() {
  return useContext(NetworkContext);
}
