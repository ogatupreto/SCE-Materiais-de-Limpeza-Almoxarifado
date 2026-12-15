export const MAX_IMPORT_BYTES = 60 * 1024 * 1024;

export interface ConsumeStreamOptions<T> {
  isPausedRef?: { current: boolean };
  signal?: AbortSignal;
  onEvent: (event: T) => void;
}

async function waitWhilePaused(
  isPausedRef?: { current: boolean },
  signal?: AbortSignal
): Promise<void> {
  while (isPausedRef?.current) {
    if (signal?.aborted) {
      throw new DOMException('Importação cancelada pelo usuário.', 'AbortError');
    }
    await new Promise((r) => setTimeout(r, 80));
  }
}

export async function consumeNdjsonStream<T = Record<string, unknown>>(
  url: string,
  fetchOptions: RequestInit,
  callbacks: ConsumeStreamOptions<T>
): Promise<void> {
  const isFormData = fetchOptions.body instanceof FormData;
  const hasBody = fetchOptions.body !== undefined && fetchOptions.body !== null;
  const headers: Record<string, string> = {
    ...(hasBody && !isFormData ? { 'Content-Type': 'application/json' } : {}),
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };

  const res = await fetch(url, {
    cache: 'no-store',
    ...fetchOptions,
    headers,
    credentials: 'include',
    signal: callbacks.signal,
  });

  if (!res.ok) {
    let msg = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  // Fallback para ambientes de teste onde res.body.getReader() não está presente
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    for (const line of text.split('\n')) {
      await waitWhilePaused(callbacks.isPausedRef, callbacks.signal);
      const trimmed = line.trim();
      if (!trimmed) continue;
      callbacks.onEvent(JSON.parse(trimmed) as T);
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      await waitWhilePaused(callbacks.isPausedRef, callbacks.signal);
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        await waitWhilePaused(callbacks.isPausedRef, callbacks.signal);
        const trimmed = line.trim();
        if (!trimmed) continue;
        callbacks.onEvent(JSON.parse(trimmed) as T);
      }
    }

    const tail = buffer.trim();
    if (tail) {
      await waitWhilePaused(callbacks.isPausedRef, callbacks.signal);
      callbacks.onEvent(JSON.parse(tail) as T);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}
