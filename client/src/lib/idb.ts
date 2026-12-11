const DB_NAME = 'sce_almoxarifado_offline_v1';
const DB_VERSION = 1;
const STORE_KV = 'kv_store';
const STORE_QUEUE = 'sync_queue';

export interface SyncQueueRecord {
  client_uuid: string;
  kind: 'INVENTARIO_LOTE' | 'ENTREGA';
  createdAt: string;
  label: string;
  payload: Record<string, unknown>;
  /** Mapa temp_key -> dataUrl base64 comprimido de fotos capturadas offline */
  photos?: Record<string, string>;
  attempts: number;
  lastError?: string;
}

// Fallback em memória para ambientes sem IndexedDB (ex: testes jsdom)
const memoryKv = new Map<string, unknown>();
const memoryQueue = new Map<string, SyncQueueRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        db.createObjectStore(STORE_QUEUE, { keyPath: 'client_uuid' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbSet<T>(key: string, value: T): Promise<void> {
  if (!hasIndexedDb()) {
    memoryKv.set(key, value);
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbGet<T>(key: string): Promise<T | null> {
  if (!hasIndexedDb()) {
    return (memoryKv.has(key) ? (memoryKv.get(key) as T) : null);
  }
  const db = await openDb();
  return new Promise<T | null>((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readonly');
    const req = tx.objectStore(STORE_KV).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function idbDelete(key: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryKv.delete(key);
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_KV, 'readwrite');
    tx.objectStore(STORE_KV).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function queuePut(record: SyncQueueRecord): Promise<void> {
  if (!hasIndexedDb()) {
    memoryQueue.set(record.client_uuid, record);
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function queueGetAll(): Promise<SyncQueueRecord[]> {
  if (!hasIndexedDb()) {
    return Array.from(memoryQueue.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  const db = await openDb();
  return new Promise<SyncQueueRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readonly');
    const req = tx.objectStore(STORE_QUEUE).getAll();
    req.onsuccess = () => {
      const list = (req.result as SyncQueueRecord[]) || [];
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function queueDelete(clientUuid: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryQueue.delete(clientUuid);
    return;
  }
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, 'readwrite');
    tx.objectStore(STORE_QUEUE).delete(clientUuid);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function __clearMemoryStoresForTests(): Promise<void> {
  memoryKv.clear();
  memoryQueue.clear();
}
