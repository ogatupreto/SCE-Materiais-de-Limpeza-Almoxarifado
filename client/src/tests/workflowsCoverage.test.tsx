import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { TiposMaterialModal } from '../components/TiposMaterialModal';
import { LoginPage } from '../pages/LoginPage';
import { NfeCheckPage } from '../pages/NfeCheckPage';
import { ProductsPage } from '../pages/ProductsPage';
import { PostosPage } from '../pages/PostosPage';
import { useNdjsonStreamControls } from '../hooks/useNdjsonStreamControls';
import { findDuplicateOrSimilar, normalizeName } from '../lib/nameSimilarity';
import { consumeNdjsonStream } from '../lib/ndjsonStream';

describe('Cobertura Ampla — TiposMaterialModal, LoginPage (alterar senha), nameSimilarity e ndjsonStream', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('TiposMaterialModal executa criação, bloqueio de duplicidade, edição inline, reativação e exclusão', async () => {
    const onChanged = vi.fn(async () => {});
    const onClose = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: true, id: 9, message: 'Tipo removido.' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );

    render(
      <TiposMaterialModal
        tipos={[
          {
            id: 1,
            nome: 'Desinfetante 5L',
            estoque_minimo: 10,
            unidade_padrao: 'GL',
            ativo: true,
            total_produtos: 3,
            estoque_total: 4,
            abaixo_minimo: true,
          },
          {
            id: 2,
            nome: 'Sabão Antigo',
            estoque_minimo: 2,
            unidade_padrao: 'UN',
            ativo: false,
            total_produtos: 0,
            estoque_total: 0,
            abaixo_minimo: false,
          },
        ]}
        onClose={onClose}
        onChanged={onChanged}
      />
    );

    // Duplicidade bloqueia botão Adicionar
    const nomeInput = screen.getByPlaceholderText(/Nome do Tipo/i);
    fireEvent.change(nomeInput, { target: { value: 'desinfetante 5l' } });
    expect(screen.getByText(/Já existe um tipo com o nome/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Adicionar/i })).toBeDisabled();

    // Cria novo tipo válido
    fireEvent.change(nomeInput, { target: { value: 'Detergente 5L' } });
    fireEvent.click(screen.getByRole('button', { name: /Adicionar/i }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));

    // Edita tipo inline
    fireEvent.click(screen.getByLabelText(/Editar tipo Desinfetante 5L/i));
    expect(screen.getByText(/Editando Tipo #1/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Salvar$/i }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));

    // Reativa tipo inativo
    fireEvent.click(screen.getByLabelText(/Reativar tipo Sabão Antigo/i));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(3));

    // Exclui tipo
    fireEvent.click(screen.getByLabelText(/Excluir tipo Sabão Antigo/i));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(4));
    expect(fetchSpy).toHaveBeenCalledWith('/api/tipos-material/2', expect.objectContaining({ method: 'DELETE' }));
  });

  it('LoginPage permite alterar senha própria e suporta modo forcePasswordChange', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(JSON.stringify({ error: 'Não autenticado' }), { status: 401 });
      }
      if (url.includes('/api/auth/change-password')) {
        return new Response(JSON.stringify({ ok: true, message: 'Senha alterada com sucesso!' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage forcePasswordChange initialNick="operador1" />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(screen.getByText(/Alterar Senha/i)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('000.000.000-00'), { target: { value: '12345678901' } });
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '1992-01-01' } });
    const passInputs = document.querySelectorAll('input[type="password"]');
    fireEvent.change(passInputs[passInputs.length - 1], { target: { value: 'nova1234' } });

    fireEvent.click(screen.getByRole('button', { name: /Confirmar Nova Senha/i }));
    await waitFor(() => expect(screen.queryByText(/Confirmar Nova Senha/i)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^Entrar$/i })).toBeInTheDocument();
  });

  it('nameSimilarity detecta normalização, duplicidade exata, contenção e distância de edição', () => {
    expect(normalizeName('  Água   Sanitária! ')).toBe('agua sanitaria');

    const list = [
      { id: 1, nome: 'BASE CENTRAL' },
      { id: 2, nome: 'POSTO NORTE' },
    ];
    expect(findDuplicateOrSimilar('base  central', list).exactDuplicate?.id).toBe(1);
    expect(findDuplicateOrSimilar('BASE CENTRAL 2', list).similar.map((s) => s.id)).toContain(1);
    expect(findDuplicateOrSimilar('POSTO NORT', list).similar.map((s) => s.id)).toContain(2);
    expect(findDuplicateOrSimilar('A', list)).toEqual({ exactDuplicate: null, similar: [] });
  });

  it('consumeNdjsonStream lança erro legível em resposta HTTP != 2xx', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Arquivo inválido' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    );

    await expect(
      consumeNdjsonStream('/api/products/import/preview-stream', { method: 'POST' }, { onEvent: () => {} })
    ).rejects.toThrow('Arquivo inválido');
  });

  it('useNdjsonStreamControls alterna pausa e aborta controller corretamente', () => {
    const { result } = renderHook(() => useNdjsonStreamControls());
    let ctrl!: AbortController;
    act(() => {
      ctrl = result.current.startController();
    });
    expect(result.current.paused).toBe(false);
    expect(ctrl.signal.aborted).toBe(false);

    act(() => {
      result.current.togglePause();
    });
    expect(result.current.paused).toBe(true);
    expect(result.current.isPausedRef.current).toBe(true);

    act(() => {
      result.current.cancel();
    });
    expect(result.current.paused).toBe(false);
    expect(ctrl.signal.aborted).toBe(true);
  });

  it('NfeCheckPage busca NF-e por chave de 44 dígitos e confirma conferência', async () => {
    const chave = '35261212345678000199550010000001231000001234';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/products')) {
        return new Response(
          JSON.stringify([{ id: 10, nome: 'Detergente 5L', unidade_padrao: 'GL', foto_path: '' }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes(`/api/entradas/chave/${chave}`)) {
        return new Response(
          JSON.stringify({
            id: 50,
            numero_nf: '123',
            nome_fornecedor: 'Limpadora Ltda',
            status: 'PENDENTE_CONFERENCIA',
            itens: [
              {
                id: 1,
                produto_id: 10,
                descricao_xml: 'DETERGENTE 5L CX',
                unidade_xml: 'CX',
                qtd_xml: 2,
                fator_conversao: 4,
                qtd_conferida_xml: 2,
                observacao_divergencia: '',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/entradas/50/confirmar')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    render(<NfeCheckPage />);

    const chaveInput = screen.getByPlaceholderText(/44 dígitos/i);
    fireEvent.change(chaveInput, { target: { value: chave } });
    fireEvent.click(screen.getByRole('button', { name: /Buscar/i }));

    await waitFor(() => expect(screen.getByText(/Limpadora Ltda/i)).toBeInTheDocument());
    expect(screen.getByText(/DETERGENTE 5L CX/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirmar Entrada/i }));
    await waitFor(() => expect(screen.getByText(/confirmada/i)).toBeInTheDocument());
  });

  it('ProductsPage cria produto, faz ajuste manual de saldo e executa importação XLSX em stream', async () => {
    const encoder = new TextEncoder();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({ user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/tipos-material')) {
        return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/products/import/preview-stream')) {
        const s = new ReadableStream({
          start(c) {
            c.enqueue(
              encoder.encode(
                JSON.stringify({
                  type: 'batch',
                  resumo: { total: 1, atualizar: 0, novos: 1, erros: 0, novos_tipos: 1 },
                  itens: [
                    {
                      linha_origem: 5,
                      id: null,
                      acao: 'NOVO',
                      erro: '',
                      nome_atual: '',
                      estoque_atual_servidor: null,
                      novo_tipo: true,
                      nome: 'Cera Líquida',
                      tipo_material: 'Cera 5L',
                      categoria: 'Piso',
                      unidade_padrao: 'GL',
                      estoque_atual: 5,
                      estoque_minimo: 2,
                      codigos_barras: [],
                      ativo: true,
                    },
                  ],
                }) + '\n'
              )
            );
            c.enqueue(
              encoder.encode(
                JSON.stringify({ type: 'done', resumo: { total: 1, atualizar: 0, novos: 1, erros: 0, novos_tipos: 1 } }) +
                  '\n'
              )
            );
            c.close();
          },
        });
        return new Response(s, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url.includes('/api/products/import/confirm-stream')) {
        const s = new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(JSON.stringify({ type: 'done', atualizados: 0, criados: 1, ajustes_estoque: 0 }) + '\n'));
            c.close();
          },
        });
        return new Response(s, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url.includes('/ajuste-estoque')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === '/api/products' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 99, ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 1,
            nome: 'Álcool 70%',
            tipo_material: '',
            tipo_material_id: null,
            categoria: 'Limpeza',
            unidade_padrao: 'UN',
            estoque_atual: 10,
            estoque_minimo: 2,
            foto_path: '',
            ativo: true,
            codigos_barras: [],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    render(
      <AuthProvider>
        <ProductsPage />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByText('Álcool 70%')).toBeInTheDocument());

    // Ajuste manual de saldo
    fireEvent.click(screen.getByRole('button', { name: /Ajustar Saldo/i }));
    fireEvent.change(screen.getByPlaceholderText(/Inventário físico/i), { target: { value: 'Contagem mensal' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Ajuste/i }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/products/1/ajuste-estoque', expect.anything()));

    // Importação XLSX em stream (preview + confirmar)
    const fileInput = document.querySelector('input[type="file"][accept=".xlsx"]') as HTMLInputElement;
    const fakeFile = new File(['xlsx'], 'prods.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });

    await waitFor(() => expect(screen.getByText('Cera Líquida')).toBeInTheDocument());
    expect(screen.getByText('Novo Tipo')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Importação/i }));
    await waitFor(() => expect(screen.getByText(/Importação concluída/i)).toBeInTheDocument());
  });

  it('PostosPage cadastra novo posto, edita, exclui e executa importação XLSX em stream', async () => {
    const encoder = new TextEncoder();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({ user: { id: 1, nome: 'Admin', tier: 'ADMIN', nick: 'admin', precisa_trocar_senha: 0 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/postos/import/preview-stream')) {
        const s = new ReadableStream({
          start(c) {
            c.enqueue(
              encoder.encode(
                JSON.stringify({
                  type: 'batch',
                  resumo: { total: 1, atualizar: 0, novos: 1, similares: 0, erros: 0 },
                  itens: [
                    {
                      linha_origem: 5,
                      id: null,
                      acao: 'NOVO',
                      erro: '',
                      nome_atual: '',
                      similares: [],
                      nome: 'Posto Importado',
                      codigo: 'PI',
                      endereco_setor: 'Ala C',
                      responsavel: 'Lúcia',
                      telefone: '',
                      observacoes: '',
                      ativo: true,
                    },
                  ],
                }) + '\n'
              )
            );
            c.enqueue(
              encoder.encode(
                JSON.stringify({ type: 'done', resumo: { total: 1, atualizar: 0, novos: 1, similares: 0, erros: 0 } }) +
                  '\n'
              )
            );
            c.close();
          },
        });
        return new Response(s, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url.includes('/api/postos/import/confirm-stream')) {
        const s = new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(JSON.stringify({ type: 'done', atualizados: 0, criados: 1 }) + '\n'));
            c.close();
          },
        });
        return new Response(s, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      if (url === '/api/postos' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 2, ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.startsWith('/api/postos/1')) {
        return new Response(JSON.stringify({ ok: true, message: 'Posto removido.' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 1,
            nome: 'Portaria Sul',
            codigo: 'PS',
            responsavel: 'Pedro',
            telefone: '',
            endereco_setor: 'Entrada',
            observacoes: '',
            ativo: true,
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    render(
      <AuthProvider>
        <PostosPage />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByText('Portaria Sul')).toBeInTheDocument());

    // Cadastra novo posto
    fireEvent.change(screen.getByPlaceholderText(/Nome do Posto/i), { target: { value: 'Garagem Leste' } });
    fireEvent.click(screen.getByRole('button', { name: /Adicionar/i }));
    await waitFor(() => expect(screen.getByText(/Posto de Serviço cadastrado com sucesso/i)).toBeInTheDocument());

    // Abre modal editar e salva
    fireEvent.click(screen.getByLabelText(/Editar Portaria Sul/i));
    fireEvent.click(screen.getByRole('button', { name: /Salvar Alterações/i }));
    await waitFor(() => expect(screen.getByText(/Posto de Serviço atualizado com sucesso/i)).toBeInTheDocument());

    // Exclui posto
    fireEvent.click(screen.getByLabelText(/Excluir Portaria Sul/i));
    await waitFor(() => expect(screen.getByText(/Posto removido/i)).toBeInTheDocument());

    // Importação XLSX em stream
    const fileInput = document.querySelector('input[type="file"][accept=".xlsx"]') as HTMLInputElement;
    const fakeFile = new File(['xlsx'], 'postos.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });

    await waitFor(() => expect(screen.getByText('Posto Importado')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Importação/i }));
    await waitFor(() => expect(screen.getByText(/Importação de postos concluída/i)).toBeInTheDocument());
  });
});
