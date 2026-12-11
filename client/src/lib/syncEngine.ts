import { apiFetch } from './api';
import { queueDelete, queueGetAll, queuePut, type SyncQueueRecord } from './idb';
import { dataUrlToBlob } from './imageCompress';

export function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cli-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface SyncResult {
  synced: number;
  failed: number;
  lastError: string;
}

export async function enqueueInventarioBatch(
  payload: Record<string, unknown>,
  photos: Record<string, string>,
  label: string
): Promise<SyncQueueRecord> {
  const client_uuid = String(payload.client_uuid || generateClientUuid());
  const record: SyncQueueRecord = {
    client_uuid,
    kind: 'INVENTARIO_LOTE',
    createdAt: new Date().toISOString(),
    label,
    payload: { ...payload, client_uuid },
    photos,
    attempts: 0,
  };
  await queuePut(record);
  return record;
}

export async function enqueueEntregaOrder(
  payload: Record<string, unknown>,
  label: string
): Promise<SyncQueueRecord> {
  const client_uuid = String(payload.client_uuid || generateClientUuid());
  const record: SyncQueueRecord = {
    client_uuid,
    kind: 'ENTREGA',
    createdAt: new Date().toISOString(),
    label,
    payload: { ...payload, client_uuid },
    attempts: 0,
  };
  await queuePut(record);
  return record;
}

export async function processSyncQueue(): Promise<SyncResult> {
  const items = await queueGetAll();
  let synced = 0;
  let failed = 0;
  let lastError = '';

  for (const item of items) {
    try {
      if (item.kind === 'INVENTARIO_LOTE') {
        const res = await apiFetch<{
          ok: boolean;
          id: number;
          product_map?: Record<string, number>;
        }>('/api/entradas/inventario-lote', {
          method: 'POST',
          body: JSON.stringify(item.payload),
        });

        // Envia fotos capturadas offline vinculando ao product_id real criado/atualizado
        if (item.photos && res.product_map) {
          for (const [tempKey, dataUrl] of Object.entries(item.photos)) {
            const prodId = res.product_map[tempKey];
            if (!prodId || !dataUrl) continue;
            try {
              const fd = new FormData();
              fd.append('foto', dataUrlToBlob(dataUrl), `offline-${prodId}.jpg`);
              await apiFetch(`/api/products/${prodId}/foto`, { method: 'POST', body: fd });
            } catch {
              // Não bloqueia conclusão do lote se apenas o upload da foto falhar
            }
          }
        }
      } else if (item.kind === 'ENTREGA') {
        await apiFetch('/api/entregas', {
          method: 'POST',
          body: JSON.stringify(item.payload),
        });
      }

      await queueDelete(item.client_uuid);
      synced += 1;
    } catch (err) {
      failed += 1;
      lastError = err instanceof Error ? err.message : 'Erro ao sincronizar item offline.';
      await queuePut({
        ...item,
        attempts: item.attempts + 1,
        lastError,
      });
    }
  }

  return { synced, failed, lastError };
}
