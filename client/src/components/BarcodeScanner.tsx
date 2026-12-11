import { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { Camera, CameraOff, RefreshCw } from 'lucide-react';

interface BarcodeScannerProps {
  onScan: (code: string) => void;
  active: boolean;
  label?: string;
}

export function sanitizeContainerId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `scanner-${cleaned || 'cam'}`;
}

// Fila global para serializar abertura/fechamento da câmera e evitar disputa de hardware em StrictMode
let cameraLifecycleQueue: Promise<void> = Promise.resolve();

function enqueueCameraOp(op: () => Promise<void>): Promise<void> {
  cameraLifecycleQueue = cameraLifecycleQueue.then(op, op);
  return cameraLifecycleQueue;
}

async function safeStopAndClear(scanner: Html5Qrcode | null, shouldClearDom = true): Promise<void> {
  if (!scanner) return;
  try {
    const state = typeof scanner.getState === 'function' ? scanner.getState() : 0;
    // 2 = SCANNING, 3 = PAUSED
    if (scanner.isScanning || state === 2 || state === 3) {
      await scanner.stop();
    }
  } catch {
    // Ignora erro caso o scanner não estivesse ativo ainda
  }
  if (shouldClearDom) {
    try {
      scanner.clear();
    } catch {
      // Ignora erro caso o container já tenha sido desmontado
    }
  }
}

export function BarcodeScanner({
  onScan,
  active,
  label = 'Aponte a câmera para o código de barras',
}: BarcodeScannerProps) {
  const containerId = sanitizeContainerId(useId());
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const onScanRef = useRef(onScan);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!active) {
      setError('');
      setStarting(false);
      return;
    }

    let cancelled = false;
    let instance: Html5Qrcode | null = null;
    setError('');
    setStarting(true);

    // Pequeno atraso (30ms) evita abrir a câmera na 1ª passagem efêmera do React StrictMode
    const startTimer = setTimeout(() => {
      if (cancelled) return;

      void enqueueCameraOp(async () => {
        if (cancelled) return;

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
          if (!cancelled) {
            setStarting(false);
            setError(
              'API de câmera indisponível neste navegador. Acesse por HTTPS com certificado válido para o IP deste servidor.'
            );
          }
          return;
        }

        const containerEl = document.getElementById(containerId);
        if (!containerEl) {
          if (!cancelled) {
            setStarting(false);
            setError('Elemento de vídeo da câmera não encontrado.');
          }
          return;
        }

        try {
          instance = new Html5Qrcode(containerId, {
            verbose: false,
            formatsToSupport: [
              Html5QrcodeSupportedFormats.CODE_128,
              Html5QrcodeSupportedFormats.EAN_13,
              Html5QrcodeSupportedFormats.EAN_8,
              Html5QrcodeSupportedFormats.UPC_A,
              Html5QrcodeSupportedFormats.UPC_E,
              Html5QrcodeSupportedFormats.ITF,
              Html5QrcodeSupportedFormats.QR_CODE,
            ],
          });
          scannerRef.current = instance;

          const scanConfig = {
            fps: 10,
            qrbox: (viewfinderWidth: number, viewfinderHeight: number) => ({
              width: Math.max(120, Math.min(280, Math.floor(viewfinderWidth * 0.85))),
              height: Math.max(80, Math.min(160, Math.floor(viewfinderHeight * 0.55))),
            }),
          };

          const onDecoded = (decodedText: string) => {
            const now = Date.now();
            if (decodedText === lastCodeRef.current.code && now - lastCodeRef.current.at < 1800) {
              return;
            }
            lastCodeRef.current = { code: decodedText, at: now };
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              try {
                navigator.vibrate(80);
              } catch {
                // ignore vibrate error
              }
            }
            onScanRef.current(decodedText.trim());
          };

          try {
            await instance.start({ facingMode: 'environment' }, scanConfig, onDecoded, () => {});
          } catch (envErr) {
            if (cancelled) return;
            // Fallback: busca lista de câmeras (webcams de PC ou celulares com restrição de facingMode)
            const cameras = await Html5Qrcode.getCameras().catch(() => []);
            if (!cameras.length) {
              throw envErr;
            }
            const preferred =
              cameras.find((c) => /back|rear|traseira|environment/i.test(c.label)) || cameras[0];
            await instance.start(preferred.id, scanConfig, onDecoded, () => {});
          }

          if (cancelled) {
            await safeStopAndClear(instance, scannerRef.current === instance);
            return;
          }
          setStarting(false);
        } catch (err) {
          await safeStopAndClear(instance, scannerRef.current === instance);
          if (!cancelled) {
            setStarting(false);
            const detail = err instanceof Error ? err.message : String(err || '');
            setError(
              detail
                ? `Câmera indisponível (${detail}). Verifique permissão de câmera no navegador e se o certificado HTTPS inclui o IP do servidor.`
                : 'Não foi possível iniciar a câmera.'
            );
          }
        }
      });
    }, 30);

    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      const toStop = instance || scannerRef.current;
      if (scannerRef.current === toStop) {
        scannerRef.current = null;
      }
      if (toStop) {
        void enqueueCameraOp(() => safeStopAndClear(toStop, true));
      }
    };
  }, [active, containerId, retryTick]);

  if (!active) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-900 p-3 text-white">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs text-slate-300">
        <div className="flex items-center gap-2">
          <Camera className="h-4 w-4 text-emerald-400" />
          <span>{starting ? 'Iniciando câmera...' : label}</span>
        </div>
        {error && (
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] font-semibold text-white hover:bg-slate-700"
          >
            <RefreshCw className="h-3 w-3" /> Tentar novamente
          </button>
        )}
      </div>
      {error && (
        <div
          role="alert"
          className="mb-2 flex items-start gap-2 rounded-lg bg-red-950/70 p-3 text-xs text-red-200"
        >
          <CameraOff className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div
        id={containerId}
        className={`overflow-hidden rounded-lg bg-black ${error ? 'hidden' : 'min-h-[240px]'}`}
      />
    </div>
  );
}
