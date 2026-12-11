import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNetwork } from './NetworkContext';
import { useAuth } from './AuthContext';
import { queueDelete, queueGetAll, type SyncQueueRecord } from '../lib/idb';
import {
  enqueueEntregaOrder,
  enqueueInventarioBatch,
  processSyncQueue,
  type SyncResult,
} from '../lib/syncEngine';

interface SyncContextValue {
  pendingItems: SyncQueueRecord[];
  pendingCount: number;
  syncing: boolean;
  lastSyncError: string;
  lastSyncNotice: string;
  syncNow: () => Promise<SyncResult>;
  enqueueInventario: (
    payload: Record<string, unknown>,
    photos: Record<string, string>,
    label: string
  ) => Promise<SyncQueueRecord>;
  enqueueEntrega: (payload: Record<string, unknown>, label: string) => Promise<SyncQueueRecord>;
  discardPending: (clientUuid: string) => Promise<void>;
  reloadQueue: () => Promise<void>;
}

const SyncContext = createContext<SyncContextValue>({
  pendingItems: [],
  pendingCount: 0,
  syncing: false,
  lastSyncError: '',
  lastSyncNotice: '',
  syncNow: async () => ({ synced: 0, failed: 0, lastError: '' }),
  enqueueInventario: async () => {
    throw new Error('SyncProvider não inicializado.');
  },
  enqueueEntrega: async () => {
    throw new Error('SyncProvider não inicializado.');
  },
  discardPending: async () => {},
  reloadQueue: async () => {},
});

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { status: netStatus } = useNetwork();
  const { user } = useAuth();
  const [pendingItems, setPendingItems] = useState<SyncQueueRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState('');
  const [lastSyncNotice, setLastSyncNotice] = useState('');
  const syncingRef = useRef(false);

  const reloadQueue = useCallback(async () => {
    const list = await queueGetAll();
    setPendingItems(list);
  }, []);

  useEffect(() => {
    void reloadQueue();
  }, [reloadQueue]);

  const syncNow = useCallback(async (): Promise<SyncResult> => {
    if (syncingRef.current) return { synced: 0, failed: 0, lastError: '' };
    syncingRef.current = true;
    setSyncing(true);
    setLastSyncError('');
    try {
      const res = await processSyncQueue();
      await reloadQueue();
      if (res.synced > 0) {
        setLastSyncNotice(`${res.synced} lote(s) offline sincronizado(s) com o servidor!`);
      }
      if (res.failed > 0) {
        setLastSyncError(res.lastError || 'Alguns itens aguardam reconexão.');
      }
      return res;
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [reloadQueue]);

  // Dispara sincronização automática sempre que rede volta a ficar Online e usuário está logado
  useEffect(() => {
    if (netStatus === 'online' && user && pendingItems.length > 0 && !syncingRef.current) {
      void syncNow();
    }
  }, [netStatus, user, pendingItems.length, syncNow]);

  const enqueueInventario = useCallback(
    async (payload: Record<string, unknown>, photos: Record<string, string>, label: string) => {
      const rec = await enqueueInventarioBatch(payload, photos, label);
      await reloadQueue();
      return rec;
    },
    [reloadQueue]
  );

  const enqueueEntrega = useCallback(
    async (payload: Record<string, unknown>, label: string) => {
      const rec = await enqueueEntregaOrder(payload, label);
      await reloadQueue();
      return rec;
    },
    [reloadQueue]
  );

  const discardPending = useCallback(
    async (clientUuid: string) => {
      await queueDelete(clientUuid);
      await reloadQueue();
    },
    [reloadQueue]
  );

  return (
    <SyncContext.Provider
      value={{
        pendingItems,
        pendingCount: pendingItems.length,
        syncing,
        lastSyncError,
        lastSyncNotice,
        syncNow,
        enqueueInventario,
        enqueueEntrega,
        discardPending,
        reloadQueue,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
}

export function useSync() {
  return useContext(SyncContext);
}
