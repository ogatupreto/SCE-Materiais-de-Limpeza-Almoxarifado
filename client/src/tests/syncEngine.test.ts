import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __clearMemoryStoresForTests, queueGetAll } from '../lib/idb';
import {
  enqueueEntregaOrder,
  enqueueInventarioBatch,
  processSyncQueue,
} from '../lib/syncEngine';

describe('syncEngine — fila offline e sincronização automática', () => {
  beforeEach(async () => {
    await __clearMemoryStoresForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enfileira lote de inventário com foto offline, sincroniza lote + upload de foto e remove da fila', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/entradas/inventario-lote')) {
        return new Response(
          JSON.stringify({ ok: true, id: 77, product_map: { k1: 501 } }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/products/501/foto')) {
        return new Response(JSON.stringify({ ok: true, foto_path: '/uploads/produtos/501.webp' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    await enqueueInventarioBatch(
      { modo: 'SOMA', itens: [{ temp_key: 'k1', quantidade_informada: 5 }] },
      { k1: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      'Lote Offline 1'
    );

    expect(await queueGetAll()).toHaveLength(1);

    const res = await processSyncQueue();
    expect(res.synced).toBe(1);
    expect(res.failed).toBe(0);
    expect(await queueGetAll()).toHaveLength(0);
    expect(calls).toContain('/api/entradas/inventario-lote');
    expect(calls).toContain('/api/products/501/foto');
  });

  it('mantém item na fila e incrementa tentativas quando a rede falha durante a sincronização', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Failed to fetch'));

    await enqueueEntregaOrder({ posto_id: 1, itens: [{ produto_id: 2, quantidade: 3 }] }, 'Entrega Offline');
    const res = await processSyncQueue();
    expect(res.synced).toBe(0);
    expect(res.failed).toBe(1);

    const pending = await queueGetAll();
    expect(pending).toHaveLength(1);
    expect(pending[0].attempts).toBe(1);
    expect(pending[0].lastError).toContain('Failed to fetch');
  });
});
