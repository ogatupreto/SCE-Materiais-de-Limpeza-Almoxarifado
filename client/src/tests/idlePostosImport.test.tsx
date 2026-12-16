import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { Layout } from '../components/Layout';
import { LoginPage } from '../pages/LoginPage';
import { PostosPage } from '../pages/PostosPage';
import { ReportsPage } from '../pages/ReportsPage';

describe('Inatividade 15 min, PostosPage (duplicidade/similares) e ReportsPage (Importar XLSX)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exibe aviso de inatividade nos últimos 60s e encerra sessão aos 15 minutos preservando rascunho local', async () => {
    vi.useFakeTimers();
    localStorage.setItem('sce_picking_draft_v1', '{"posto_id":1,"itens":[]}');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            session_idle_minutes: 15,
            user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    function AppHarness() {
      const { user, loading } = useAuth();
      if (loading) return <div>carregando</div>;
      if (!user) return <LoginPage />;
      return (
        <Layout>
          <div>painel-ativo</div>
        </Layout>
      );
    }

    render(
      <MemoryRouter>
        <AuthProvider idleMinutesOverride={15}>
          <AppHarness />
        </AuthProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('painel-ativo')).toBeInTheDocument();

    // Avança 14 minutos + 5 segundos -> modal de aviso deve aparecer
    await act(async () => {
      vi.advanceTimersByTime(14 * 60 * 1000 + 5000);
    });
    expect(screen.getByText(/Sessão prestes a expirar/i)).toBeInTheDocument();

    // Avança o restante para completar 15 minutos -> encerra sessão e exibe aviso na tela de login
    await act(async () => {
      vi.advanceTimersByTime(60 * 1000);
      await Promise.resolve();
    });
    expect(screen.getByRole('status')).toHaveTextContent(/inatividade \(15 minutos\)/i);
    // Rascunho local permanece intacto
    expect(localStorage.getItem('sce_picking_draft_v1')).toContain('posto_id');
  });

  it('PostosPage exibe postos criados, alterna os 4 modos de visualização, bloqueia duplicidade normalizada e exibe aviso amarelo para nomes parecidos', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/postos')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              nome: 'BASE',
              codigo: 'B1',
              responsavel: 'João',
              telefone: '1199999999',
              endereco_setor: 'Galpão 1',
              observacoes: '',
              ativo: true,
              criado_em: '2026-12-15 12:00:00',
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

    render(
      <AuthProvider>
        <PostosPage />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByText('Postos Cadastrados (1)')).toBeInTheDocument());
    expect(screen.getByText('BASE')).toBeInTheDocument();
    expect(screen.getByText(/Exportar XLSX/i)).toBeInTheDocument();
    expect(screen.getByText(/Importar XLSX/i)).toBeInTheDocument();

    // Alterna os 4 modos de visualização e valida localStorage
    fireEvent.click(screen.getByRole('button', { name: /Detalhes/i }));
    expect(screen.getByTestId('postos-view-details')).toBeInTheDocument();
    expect(localStorage.getItem('sce_postos_view_mode')).toBe('details');

    fireEvent.click(screen.getByRole('button', { name: /Ícones Pequenos/i }));
    expect(screen.getByTestId('postos-view-small')).toBeInTheDocument();
    expect(localStorage.getItem('sce_postos_view_mode')).toBe('small');

    fireEvent.click(screen.getByRole('button', { name: /Ícones Grandes/i }));
    expect(screen.getByTestId('postos-view-large')).toBeInTheDocument();
    expect(localStorage.getItem('sce_postos_view_mode')).toBe('large');

    fireEvent.click(screen.getByRole('button', { name: /Ícones Médios/i }));
    expect(screen.getByTestId('postos-view-medium')).toBeInTheDocument();
    expect(localStorage.getItem('sce_postos_view_mode')).toBe('medium');

    const nomeInput = screen.getByPlaceholderText(/Nome do Posto/i);

    // Nome parecido -> aviso amarelo (botão continua habilitado)
    fireEvent.change(nomeInput, { target: { value: 'BASE NORTE' } });
    expect(screen.getByRole('status')).toHaveTextContent(/nome parecido com posto/i);
    expect(screen.getByRole('button', { name: /Adicionar/i })).not.toBeDisabled();

    // Duplicidade normalizada (acento + caixa) -> erro vermelho e botão desabilitado
    fireEvent.change(nomeInput, { target: { value: 'báse' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Duplicidade bloqueada/i);
    expect(screen.getByRole('button', { name: /Adicionar/i })).toBeDisabled();
  });

  it('ReportsPage exibe pendência de importação XLSX para Admin, permite editar item e acionar Salvar Rascunho e Salvar Baixa', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/postos')) {
        return new Response(JSON.stringify([{ id: 1, nome: 'BASE' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/reports/entregas/importacoes/10/confirmar')) {
        return new Response(
          JSON.stringify({
            ok: true,
            entregas_criadas: 1,
            itens_importados: 1,
            postos_criados: 0,
            produtos_criados: 0,
            baixou_estoque: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/reports/entregas/importacoes/10')) {
        const imp = {
          id: 10,
          nome_arquivo: 'entregas-nov.xlsx',
          status: 'PENDENTE',
          baixar_estoque: false,
          observacoes: '',
          itens: [
            {
              id: 1,
              pedido_ref: '101',
              data_entrega: '2026-11-10',
              status_entrega: 'ENTREGUE',
              posto_nome: 'BASE',
              produto_nome: 'Detergente',
              unidade: 'UN',
              quantidade: 5,
              separador_nome: 'Admin',
              recebido_por: 'Maria',
              posto_novo: false,
              produto_novo: false,
            },
          ],
        };
        return new Response(JSON.stringify(init?.method === 'PUT' ? { ok: true, importacao: imp } : imp), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/reports/entregas/importacoes')) {
        return new Response(
          JSON.stringify([
            {
              id: 10,
              nome_arquivo: 'entregas-nov.xlsx',
              status: 'PENDENTE',
              baixar_estoque: false,
              total_itens: 1,
              criado_em: '2026-12-15 13:00:00',
              atualizado_em: '2026-12-15 13:05:00',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ rows: [], label: 'Últimos 3 meses' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(
      <AuthProvider>
        <ReportsPage />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByText(/Importações XLSX Pendentes de Revisão \(1\)/i)).toBeInTheDocument());
    expect(screen.getByText(/Importar XLSX/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continuar Edição/i }));
    await waitFor(() => expect(screen.getByText(/Revisar Importação Pendente #10/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Salvar Rascunho/i }));
    await waitFor(() => expect(screen.getByText(/Rascunho da importação #10 salvo/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Salvar Baixa/i }));
    await waitFor(() => expect(screen.getByText(/Baixa concluída!/i)).toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/reports/entregas/importacoes/10/confirmar',
      expect.objectContaining({ method: 'POST' })
    );
  });
});
