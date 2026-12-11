import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const startMock = vi.fn();
const stopMock = vi.fn();
const clearMock = vi.fn();
const getStateMock = vi.fn();
const getCamerasMock = vi.fn();

vi.mock('html5-qrcode', () => {
  class MockHtml5Qrcode {
    isScanning = false;
    constructor(elementId: string) {
      if (!document.getElementById(elementId)) {
        throw new Error(`HTML Element with id=${elementId} not found`);
      }
    }
    getState() {
      return getStateMock();
    }
    start(...args: unknown[]) {
      return startMock(...args);
    }
    stop() {
      return stopMock();
    }
    clear() {
      return clearMock();
    }
    static getCameras() {
      return getCamerasMock();
    }
  }
  return {
    Html5Qrcode: MockHtml5Qrcode,
    Html5QrcodeSupportedFormats: {
      CODE_128: 0,
      EAN_13: 1,
      EAN_8: 2,
      UPC_A: 3,
      UPC_E: 4,
      ITF: 5,
      QR_CODE: 6,
    },
  };
});

import { BarcodeScanner, sanitizeContainerId } from '../components/BarcodeScanner';
import { PickingPage } from '../pages/PickingPage';

describe('BarcodeScanner & PickingPage — regressão de tela branca e câmera', () => {
  beforeEach(() => {
    localStorage.clear();
    startMock.mockReset();
    stopMock.mockReset();
    clearMock.mockReset();
    getStateMock.mockReset().mockReturnValue(1); // NOT_STARTED inicialmente
    getCamerasMock.mockReset().mockResolvedValue([]);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sanitizeContainerId remove caracteres especiais do React 19 useId («r1» / :r1:)', () => {
    expect(sanitizeContainerId('«r1»')).toBe('scanner-r1');
    expect(sanitizeContainerId(':r2a:')).toBe('scanner-r2a');
    expect(sanitizeContainerId('')).toBe('scanner-cam');
  });

  it('não gera tela branca em StrictMode mesmo quando stop() lança exceção síncrona durante o start', async () => {
    startMock.mockResolvedValue(undefined);
    stopMock.mockImplementation(() => {
      throw 'Cannot stop, scanner is not running or paused.';
    });

    const onScan = vi.fn();
    const { rerender, unmount } = render(
      <StrictMode>
        <BarcodeScanner active={true} onScan={onScan} label="Scanner Ativo" />
      </StrictMode>
    );

    await waitFor(() => expect(startMock).toHaveBeenCalled());
    expect(screen.getByText('Scanner Ativo')).toBeInTheDocument();

    // Re-render com nova função onScan NÃO deve reiniciar nem quebrar a câmera
    const callsBefore = startMock.mock.calls.length;
    rerender(
      <StrictMode>
        <BarcodeScanner active={true} onScan={() => {}} label="Scanner Ativo" />
      </StrictMode>
    );
    expect(startMock.mock.calls.length).toBe(callsBefore);

    expect(() => unmount()).not.toThrow();
  });

  it('faz fallback para Html5Qrcode.getCameras() quando facingMode: environment falha (ex: webcam de PC)', async () => {
    startMock
      .mockRejectedValueOnce(new Error('OverconstrainedError'))
      .mockResolvedValueOnce(undefined);
    getCamerasMock.mockResolvedValue([{ id: 'cam-usb-1', label: 'Webcam USB' }]);

    render(<BarcodeScanner active={true} onScan={vi.fn()} />);

    await waitFor(() => expect(getCamerasMock).toHaveBeenCalled());
    await waitFor(() => expect(startMock).toHaveBeenCalledWith('cam-usb-1', expect.any(Object), expect.any(Function), expect.any(Function)));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('exibe alerta amigável sem tela branca quando mediaDevices está indisponível', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });

    render(<BarcodeScanner active={true} onScan={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/API de câmera indisponível/i));
  });

  it('na PickingPage, clicar em "Bipar Código de Barras" abre scanner sem tela branca e lê produto exibindo foto', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/postos')) {
        return new Response(JSON.stringify([{ id: 1, nome: 'Posto Central' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/products')) {
        return new Response(
          JSON.stringify([
            {
              id: 10,
              nome: 'Sabão em Pó 1kg',
              unidade_padrao: 'UN',
              estoque_atual: 20,
              estoque_minimo: 5,
              foto_path: '/uploads/produtos/sabao.webp',
              codigos_barras: [{ codigo: '7895555555555', descricao_embalagem: 'UN' }],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    let decodedCallback: ((text: string) => void) | null = null;
    startMock.mockImplementation(async (_cam: unknown, _cfg: unknown, onDecoded: (t: string) => void) => {
      decodedCallback = onDecoded;
    });

    render(
      <StrictMode>
        <MemoryRouter>
          <PickingPage />
        </MemoryRouter>
      </StrictMode>
    );

    const btn = await screen.findByRole('button', { name: /Bipar Código de Barras/i });
    fireEvent.click(btn);

    await waitFor(() => expect(screen.getByText(/Desligar Câmera/i)).toBeInTheDocument());
    await waitFor(() => expect(decodedCallback).not.toBeNull());

    // Simula leitura do código de barras pela câmera
    decodedCallback!('7895555555555');

    await waitFor(() => expect(screen.getByText('Confirme o Material Selecionado')).toBeInTheDocument());
    expect(screen.getByText('Sabão em Pó 1kg')).toBeInTheDocument();
    expect(screen.getByAltText('Sabão em Pó 1kg')).toHaveAttribute('src', '/uploads/produtos/sabao.webp');
  });
});
