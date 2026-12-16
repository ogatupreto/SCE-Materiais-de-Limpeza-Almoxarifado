import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { ProductsPage } from '../pages/ProductsPage';
import { consumeNdjsonStream } from '../lib/ndjsonStream';

describe('ProductsPage (4 modos de visualização + Export/Import Stream) & ndjsonStream', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('alterna entre Detalhes, Ícones Pequenos, Ícones Médios e Ícones Grandes e persiste no localStorage', async () => {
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
      if (url.includes('/api/tipos-material')) {
        return new Response(
          JSON.stringify([
            {
              id: 7,
              nome: 'Água Sanitária 5L',
              estoque_minimo: 10,
              unidade_padrao: 'GL',
              ativo: true,
              total_produtos: 1,
              estoque_total: 14,
              abaixo_minimo: false,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify([
          {
            id: 42,
            nome: 'Água Sanitária 5L',
            tipo_material: 'Água Sanitária 5L',
            tipo_material_id: 7,
            tipo_estoque_minimo: 10,
            tipo_unidade_padrao: 'GL',
            tipo_estoque_total: 14,
            tipo_abaixo_minimo: false,
            categoria: 'Limpeza',
            unidade_padrao: 'GL',
            estoque_atual: 14,
            estoque_minimo: 5,
            foto_path: '',
            ativo: true,
            codigos_barras: [{ codigo: '789100042', descricao_embalagem: '' }],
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

    await waitFor(() => expect(screen.getByText('Água Sanitária 5L')).toBeInTheDocument());
    expect(screen.getByText('#42')).toBeInTheDocument();
    expect(screen.getByText(/Exportar XLSX/i)).toBeInTheDocument();
    expect(screen.getByText(/Importar XLSX/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Configurar Tipos/i })).toBeInTheDocument();

    // Abre modal Configurar Tipos e valida listagem
    fireEvent.click(screen.getByRole('button', { name: /Configurar Tipos/i }));
    expect(screen.getByText(/Configurar Tipos de Material/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Fechar modal de tipos/i }));

    // Abre modal Novo Produto e valida lista suspensa Tipo de Material
    fireEvent.click(screen.getByRole('button', { name: /Novo Produto/i }));
    const tipoSelect = screen.getByLabelText(/Tipo de Material/i) as HTMLSelectElement;
    expect(tipoSelect.tagName).toBe('SELECT');
    expect(tipoSelect.options.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole('button', { name: /Cancelar/i }));

    // Detalhes
    fireEvent.click(screen.getByRole('button', { name: /Detalhes/i }));
    expect(screen.getByTestId('products-view-details')).toBeInTheDocument();
    expect(localStorage.getItem('sce_products_view_mode')).toBe('details');

    // Ícones Pequenos
    fireEvent.click(screen.getByRole('button', { name: /Ícones Pequenos/i }));
    expect(screen.getByTestId('products-view-small')).toBeInTheDocument();
    expect(localStorage.getItem('sce_products_view_mode')).toBe('small');

    // Ícones Grandes
    fireEvent.click(screen.getByRole('button', { name: /Ícones Grandes/i }));
    expect(screen.getByTestId('products-view-large')).toBeInTheDocument();
    expect(localStorage.getItem('sce_products_view_mode')).toBe('large');

    // Ícones Médios
    fireEvent.click(screen.getByRole('button', { name: /Ícones Médios/i }));
    expect(screen.getByTestId('products-view-medium')).toBeInTheDocument();
    expect(localStorage.getItem('sce_products_view_mode')).toBe('medium');
  });

  it('consumeNdjsonStream entrega lotes gradualmente e respeita Pausar / Retomar', async () => {
    const encoder = new TextEncoder();
    const lines = [
      JSON.stringify({ type: 'batch', itens: [{ id: 1, nome: 'Item 1' }] }) + '\n',
      JSON.stringify({ type: 'batch', itens: [{ id: 2, nome: 'Item 2' }] }) + '\n',
      JSON.stringify({ type: 'done' }) + '\n',
    ];

    const stream = new ReadableStream({
      start(controller) {
        for (const l of lines) controller.enqueue(encoder.encode(l));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
    );

    const isPausedRef = { current: false };
    const received: Array<Record<string, unknown>> = [];

    const promise = consumeNdjsonStream<Record<string, unknown>>(
      '/api/products/import/preview-stream',
      { method: 'POST' },
      {
        isPausedRef,
        onEvent: (ev) => {
          received.push(ev);
          if (received.length === 1) {
            isPausedRef.current = true;
            setTimeout(() => {
              isPausedRef.current = false;
            }, 90);
          }
        },
      }
    );

    await promise;
    expect(received).toHaveLength(3);
    expect(received[0].type).toBe('batch');
    expect(received[2].type).toBe('done');
  });
});
