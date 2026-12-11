import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../lib/api';

describe('apiFetch — testes unitários', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('envia credentials: include, cache: no-store e NÃO envia Content-Type em POST sem body (logout)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const res = await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.credentials).toBe('include');
    expect(init?.cache).toBe('no-store');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('envia Content-Type: application/json quando há body JSON e omite quando é FormData', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ nick: 'a', senha: 'b' }) });
    expect((fetchSpy.mock.calls[0][1]?.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json'
    );

    const fd = new FormData();
    fd.append('foto', new Blob(['x']), 'x.png');
    await apiFetch('/api/products/1/foto', { method: 'POST', body: fd });
    expect((fetchSpy.mock.calls[1][1]?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('propaga mensagem de erro do backend em respostas não-OK', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Sessão expirada.' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    );

    await expect(apiFetch('/api/auth/me')).rejects.toThrow('Sessão expirada.');
  });
});
