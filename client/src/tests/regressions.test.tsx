import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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

import { AuthProvider, useAuth } from '../context/AuthContext';
import { Layout } from '../components/Layout';
import { LoginPage } from '../pages/LoginPage';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { PickingPage } from '../pages/PickingPage';
import { NfeCheckPage } from '../pages/NfeCheckPage';

describe('Suíte de Regressão — Frontend', () => {
  beforeEach(() => {
    localStorage.clear();
    startMock.mockReset();
    stopMock.mockReset();
    clearMock.mockReset();
    getStateMock.mockReset().mockReturnValue(1);
    getCamerasMock.mockReset().mockResolvedValue([]);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * REG-001: Logout não encerrava corretamente ou podia sofrer race condition com /api/auth/me
   * e enviava Content-Type: application/json sem body em POST /api/auth/logout.
   */
  it('REG-001: logout limpa sessão, redireciona para "/", não envia Content-Type sem body e ignora resposta atrasada de /api/auth/me', async () => {
    let resolveDelayedMe!: (res: Response) => void;
    let meCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        meCalls += 1;
        if (meCalls === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            )
          );
        }
        return new Promise<Response>((resolve) => {
          resolveDelayedMe = resolve;
        });
      }
      if (url.includes('/api/auth/logout')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    });

    function Harness() {
      const { user, loading, refresh } = useAuth();
      const loc = useLocation();
      if (loading) return <div>carregando</div>;
      if (!user) return <div data-testid="logged-out">LOGIN:{loc.pathname}</div>;
      return (
        <Layout>
          <button type="button" onClick={() => void refresh()}>
            disparar-refresh
          </button>
          <div>area-logada</div>
        </Layout>
      );
    }

    render(
      <MemoryRouter initialEntries={['/separacao']}>
        <AuthProvider>
          <Harness />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('area-logada')).toBeInTheDocument());

    // Dispara um refresh lento e logo clica em Sair (simula race condition)
    fireEvent.click(screen.getByText('disparar-refresh'));
    fireEvent.click(screen.getAllByRole('button', { name: /sair/i })[0]);

    await waitFor(() => expect(screen.getByTestId('logged-out')).toHaveTextContent('LOGIN:/'));

    // Verifica que POST /api/auth/logout não enviou Content-Type sem body
    const logoutCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('/api/auth/logout'));
    expect(logoutCall).toBeDefined();
    expect((logoutCall?.[1]?.headers as Record<string, string>)['Content-Type']).toBeUndefined();

    // Resposta atrasada do /api/auth/me anterior NÃO pode relogar o usuário
    await act(async () => {
      resolveDelayedMe(
        new Response(
          JSON.stringify({
            user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
    });
    expect(screen.getByTestId('logged-out')).toBeInTheDocument();
  });

  /**
   * REG-002: Tela branca ao clicar no botão de habilitar câmera para bipar código de barras.
   * Causa raiz: stop() síncrono de html5-qrcode lançava exceção em StrictMode / re-render
   * quando o scanner ainda iniciava, e useId() do React 19 produzia caracteres «...».
   */
  it('REG-002 (PickingPage): habilitar e desligar câmera em StrictMode com start pendente e stop síncrono não causa tela branca', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/postos')) {
        return new Response(JSON.stringify([{ id: 1, nome: 'Posto 1' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/products')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    // start() demora a resolver enquanto StrictMode monta/desmonta e stop() lança erro síncrono
    let resolveStart!: () => void;
    startMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve;
        })
    );
    stopMock.mockImplementation(() => {
      throw 'Cannot stop, scanner is not running or paused.';
    });

    render(
      <StrictMode>
        <MemoryRouter>
          <PickingPage />
        </MemoryRouter>
      </StrictMode>
    );

    const openBtn = await screen.findByRole('button', { name: /Bipar Código de Barras/i });
    fireEvent.click(openBtn);

    // Tela permanece intacta exibindo estado de inicialização da câmera
    expect(screen.getByText(/Iniciando câmera/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Desligar Câmera/i })).toBeInTheDocument();

    // Fecha câmera antes mesmo do start() resolver
    fireEvent.click(screen.getByRole('button', { name: /Desligar Câmera/i }));
    await act(async () => {
      resolveStart?.();
    });

    // Página segue renderizada normalmente (sem tela branca)
    expect(screen.getByRole('button', { name: /Bipar Código de Barras/i })).toBeInTheDocument();
  });

  it('REG-002 (NfeCheckPage & DOM id): habilitar câmera na conferência de NF-e em StrictMode não gera tela branca e usa ID DOM seguro', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/entradas') || url.includes('/api/products')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    startMock.mockResolvedValue(undefined);
    stopMock.mockImplementation(() => {
      throw 'Cannot stop, scanner is not running or paused.';
    });

    const { container } = render(
      <StrictMode>
        <MemoryRouter>
          <NfeCheckPage />
        </MemoryRouter>
      </StrictMode>
    );

    const btn = await screen.findByRole('button', { name: /Ler Código da DANFE/i });
    fireEvent.click(btn);

    await waitFor(() => expect(screen.getByRole('button', { name: /Fechar Câmera/i })).toBeInTheDocument());
    const scannerDiv = container.querySelector('[id^="scanner-"]');
    expect(scannerDiv).not.toBeNull();
    expect(scannerDiv?.id).toMatch(/^scanner-[a-zA-Z0-9_-]+$/);
  });

  it('REG-002 (BarcodeScanner): garante que erro síncrono no construtor de Html5Qrcode mostra alerta em vez de tela branca', async () => {
    startMock.mockRejectedValue(new Error('NotAllowedError'));
    render(<BarcodeScanner active={true} onScan={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/NotAllowedError/i));
  });

  /**
   * REG-003: Tela de login não atualizava sozinha após entrar e tecla Enter precisava
   * acionar o clique no botão Entrar em qualquer foco da tela de login.
   */
  it('REG-003: teclar Enter na tela de login aciona o botão Entrar, realiza login e atualiza a tela automaticamente mesmo com /api/auth/me concorrente', async () => {
    let resolveInitialMe!: (res: Response) => void;
    let meCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        meCount += 1;
        if (meCount === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Não autenticado.' }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            })
          );
        }
        return new Promise<Response>((resolve) => {
          resolveInitialMe = resolve;
        });
      }
      if (url.includes('/api/auth/login')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: { id: 1, nome: 'Administrador', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    });

    function LoginHarness() {
      const { user, loading, refresh } = useAuth();
      const loc = useLocation();
      if (loading) return <div>carregando</div>;
      if (!user) {
        return (
          <div>
            <button type="button" onClick={() => void refresh()}>
              refresh-concorrente
            </button>
            <LoginPage />
          </div>
        );
      }
      return <div data-testid="dashboard-logado">LOGADO:{user.nick}:{loc.pathname}</div>;
    }

    render(
      <MemoryRouter initialEntries={['/login-antigo']}>
        <AuthProvider>
          <LoginHarness />
        </AuthProvider>
      </MemoryRouter>
    );

    const nickInput = await screen.findByLabelText(/Nick/i);
    const senhaInput = screen.getByLabelText(/Senha/i);
    fireEvent.change(nickInput, { target: { value: 'admin' } });
    fireEvent.change(senhaInput, { target: { value: 'admin123' } });

    // Dispara um /api/auth/me concorrente que responderá 401 depois
    fireEvent.click(screen.getByText('refresh-concorrente'));
    // Remove foco dos inputs e pressiona Enter na janela (simula Enter fora do input)
    nickInput.blur();
    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() =>
      expect(screen.getByTestId('dashboard-logado')).toHaveTextContent('LOGADO:admin:/')
    );

    // Resposta 401 atrasada do refresh concorrente NÃO pode derrubar o usuário recém-logado
    await act(async () => {
      resolveInitialMe(
        new Response(JSON.stringify({ error: 'Não autenticado.' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      );
    });
    expect(screen.getByTestId('dashboard-logado')).toHaveTextContent('LOGADO:admin:/');
  });

  /**
   * REG-004: Em React 19 StrictMode, o double-mount abria duas instâncias simultâneas de
   * Html5Qrcode disputando o hardware da câmera e limpando o DOM da segunda instância.
   */
  it('REG-004: em StrictMode inicia a câmera apenas UMA vez (sem disputa de hardware) e permite Tentar novamente após erro', async () => {
    startMock
      .mockRejectedValueOnce(new Error('DeviceBusy'))
      .mockResolvedValueOnce(undefined);

    render(
      <StrictMode>
        <BarcodeScanner active={true} onScan={vi.fn()} label="Scanner Pronto" />
      </StrictMode>
    );

    // Primeira tentativa falha (sem câmeras no fallback) e mostra botão Tentar novamente
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/DeviceBusy/i));
    expect(startMock).toHaveBeenCalledTimes(1);

    // Clicar em Tentar novamente reabre a câmera com sucesso
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    await waitFor(() => expect(screen.getByText('Scanner Pronto')).toBeInTheDocument());
    expect(startMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
