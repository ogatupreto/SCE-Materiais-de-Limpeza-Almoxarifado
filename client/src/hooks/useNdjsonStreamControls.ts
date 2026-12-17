import { useRef, useState } from 'react';

export function useNdjsonStreamControls() {
  const [paused, setPaused] = useState(false);
  const isPausedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  function startController(): AbortController {
    isPausedRef.current = false;
    setPaused(false);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    return ctrl;
  }

  function togglePause() {
    const next = !isPausedRef.current;
    isPausedRef.current = next;
    setPaused(next);
  }

  function cancel() {
    isPausedRef.current = false;
    setPaused(false);
    abortRef.current?.abort();
  }

  return {
    paused,
    isPausedRef,
    startController,
    togglePause,
    cancel,
  };
}
