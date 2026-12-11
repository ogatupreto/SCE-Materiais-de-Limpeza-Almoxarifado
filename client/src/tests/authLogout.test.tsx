import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { Layout } from '../components/Layout';

function AuthProbe() {
  const { user, loading } = useAuth();
  if (loading) return <div>carregando</div>;
  if (!user) return <div>tela-login</div>;
  return (
    <Layout>
      <div>conteudo-protegido</div>
    </Layout>
  );
}

describe('Fluxo de Logout (AuthContext + Layout)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clica em Sair, chama POST /api/auth/logout e retorna imediatamente para tela de login', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(
      <MemoryRouter initialEntries={['/separacao']}>
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('conteudo-protegido')).toBeInTheDocument());

    const logoutButtons = screen.getAllByRole('button', { name: /sair/i });
    fireEvent.click(logoutButtons[0]);

    await waitFor(() => expect(screen.getByText('tela-login')).toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include', cache: 'no-store' })
    );
  });

  it('encerra sessão localmente mesmo se /api/auth/logout falhar por queda de rede', async () => {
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
      throw new Error('Network error');
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('conteudo-protegido')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: /sair/i })[0]);
    await waitFor(() => expect(screen.getByText('tela-login')).toBeInTheDocument());
  });
});
