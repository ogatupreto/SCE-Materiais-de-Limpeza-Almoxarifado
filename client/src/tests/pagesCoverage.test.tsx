import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { DashboardPage } from '../pages/DashboardPage';
import { UsersPage } from '../pages/UsersPage';
import { SettingsPage } from '../pages/SettingsPage';
import { EntregasPage } from '../pages/EntregasPage';
import { EntradasPage } from '../pages/EntradasPage';

describe('Cobertura Ampla — Páginas Administrativas, Operacionais e ErrorBoundary', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('DashboardPage exibe KPIs e alertas consolidados por Tipo de Material + alertas individuais', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          totalProdutos: 24,
          abaixoMinimo: 2,
          saldoNegativo: 1,
          nfsPendentes: 3,
          entregasProntas: 4,
          alertasProdutos: [
            {
              id: 5,
              tipo_alerta: 'TIPO',
              nome: 'Desinfetante 5L',
              unidade_padrao: 'GL',
              estoque_atual: 4,
              estoque_minimo: 10,
              total_produtos: 3,
              foto_path: '',
            },
            {
              id: 12,
              tipo_alerta: 'PRODUTO',
              nome: 'Vassoura Nylon',
              unidade_padrao: 'UN',
              estoque_atual: -2,
              estoque_minimo: 5,
              foto_path: '',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Desinfetante 5L')).toBeInTheDocument());
    expect(screen.getByText(/Tipo \(3 prod\.\)/i)).toBeInTheDocument();
    expect(screen.getByText('Vassoura Nylon')).toBeInTheDocument();
    expect(screen.getByText('24')).toBeInTheDocument();
  });

  it('UsersPage lista colaboradores, cadastra novo usuário e reseta senha', async () => {
    const users = [
      {
        id: 1,
        nome: 'Administrador',
        tier: 'ADMIN',
        nick: 'admin',
        cpf_mascarado: '000.***.***-00',
        data_nascimento: '1990-01-01',
        ativo: true,
      },
    ];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/users' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify(users), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === '/api/users' && init?.method === 'POST') {
        users.push({
          id: 2,
          nome: 'João Operador',
          tier: 'USUARIO',
          nick: 'joao',
          cpf_mascarado: '111.***.***-11',
          data_nascimento: '1995-05-05',
          ativo: true,
        });
        return new Response(JSON.stringify({ id: 2, ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/reset-password')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    vi.spyOn(window, 'prompt').mockReturnValue('novaSenha123');

    render(<UsersPage />);
    await waitFor(() => expect(screen.getByText('Administrador')).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText(/Nome do Colaborador/i), { target: { value: 'João Operador' } });
    fireEvent.change(screen.getByPlaceholderText(/Nick/i), { target: { value: 'joao' } });
    fireEvent.change(screen.getByPlaceholderText(/CPF/i), { target: { value: '11122233311' } });
    fireEvent.change(screen.getByPlaceholderText(/Senha inicial/i), { target: { value: '1234' } });
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '1995-05-05' } });
    fireEvent.click(screen.getByRole('button', { name: /Cadastrar Colaborador/i }));

    await waitFor(() => expect(screen.getByText(/Usuário cadastrado com sucesso/i)).toBeInTheDocument());

    fireEvent.click(screen.getAllByRole('button', { name: /Resetar Senha/i })[0]);
    await waitFor(() => expect(screen.getByText(/redefinida com sucesso/i)).toBeInTheDocument());
    expect(fetchSpy).toHaveBeenCalledWith('/api/users/1/reset-password', expect.anything());
  });

  it('SettingsPage carrega configurações/impressoras, salva alterações e dispara backup manual', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/settings' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            empresa_nome: 'Almoxarifado Central',
            empresa_subtitulo: 'Limpeza',
            impressora_padrao: 'HP LaserJet',
            pasta_pdf: 'pdfs',
            has_ca_cert: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/settings/printers') {
        return new Response(JSON.stringify({ printers: [{ name: 'HP LaserJet', isDefault: true }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/settings/backup') {
        return new Response(JSON.stringify({ ok: true, file: 'almoxarifado-2026.db' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByDisplayValue('Almoxarifado Central')).toBeInTheDocument());
    expect(screen.getByText(/Baixar Certificado HTTPS/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Salvar Configurações/i }));
    await waitFor(() => expect(screen.getByText(/Configurações salvas com sucesso/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Gerar Backup SQLite Agora/i }));
    await waitFor(() => expect(screen.getByText(/almoxarifado-2026\.db/i)).toBeInTheDocument());
  });

  it('EntregasPage lista pedidos, dispara impressão no PC, confirma assinado e cancela', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/entregas?')) {
        return new Response(
          JSON.stringify([
            {
              id: 7,
              posto_nome: 'Posto Alpha',
              status: 'PRONTO_PARA_ENTREGA',
              separador_nome: 'Admin',
              total_itens: 2,
              total_quantidade: 5,
              total_impressoes: 0,
              recebido_por: '',
              criado_em: '2026-12-17 10:00:00',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/imprimir-pc')) {
        return new Response(JSON.stringify({ arquivo: '20261217 POSTO_ALPHA 1.pdf', impressora: 'HP LaserJet' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    vi.spyOn(window, 'prompt').mockReturnValue('Maria Recebedora');
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <MemoryRouter>
        <EntregasPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Posto Alpha')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Imprimir no PC/i }));
    await waitFor(() => expect(screen.getByText(/HP LaserJet/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Assinado/i }));
    await waitFor(() => expect(screen.getByText(/marcado como ENTREGUE/i)).toBeInTheDocument());

    fireEvent.click(screen.getByTitle(/Cancelar e estornar estoque/i));
    await waitFor(() => expect(screen.getByText(/cancelado e estoque estornado/i)).toBeInTheDocument());
  });

  it('EntradasPage exibe entradas e ações de revisão crítica para Admin', async () => {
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
      if (url.startsWith('/api/entradas')) {
        return new Response(
          JSON.stringify([
            {
              id: 3,
              tipo: 'NFE',
              status: 'CONFIRMADA',
              numero_nf: '1234',
              serie_nf: '1',
              nome_fornecedor: 'Distribuidora Limp',
              data_emissao: '2026-12-10',
              total_itens: 2,
              criado_em: '2026-12-10 09:00:00',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <EntradasPage />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Distribuidora Limp')).toBeInTheDocument());
    expect(screen.getByText(/Revisão Crítica/i)).toBeInTheDocument();
  });

  it('ErrorBoundary captura exceções de renderização e exibe tela de recuperação', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function BrokenChild(): React.ReactElement {
      throw new Error('Falha simulada de renderização');
    }

    render(
      <ErrorBoundary>
        <BrokenChild />
      </ErrorBoundary>
    );

    expect(screen.getByText(/Ops! Ocorreu um erro na tela/i)).toBeInTheDocument();
    expect(screen.getByText(/Falha simulada de renderização/i)).toBeInTheDocument();
  });
});
