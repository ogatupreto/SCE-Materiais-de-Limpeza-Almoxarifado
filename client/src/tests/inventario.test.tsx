import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __clearMemoryStoresForTests, queueGetAll } from '../lib/idb';
import { saveProductsCache } from '../lib/offlineStore';

let decodedCb: ((code: string) => void) | null = null;

vi.mock('../components/BarcodeScanner', () => ({
  BarcodeScanner: ({ active, onScan }: { active: boolean; onScan: (c: string) => void }) => {
    decodedCb = active ? onScan : null;
    return active ? <div data-testid="mock-scanner">Scanner Ativo</div> : null;
  },
}));

import { InventarioPage } from '../pages/InventarioPage';
import { NetworkProvider } from '../context/NetworkContext';
import { SyncProvider } from '../context/SyncContext';

describe('InventarioPage — bipagem, cadastro rápido inline e operação offline', () => {
  beforeEach(async () => {
    localStorage.clear();
    await __clearMemoryStoresForTests();
    decodedCb = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bipa item existente (somar/substituir), bipa código desconhecido (cadastro inline) e salva lote offline na fila quando sem rede', async () => {
    // Pré-popula catálogo em cache local (como após abrir o app online antes de ir ao corredor)
    saveProductsCache([
      {
        id: 10,
        nome: 'Detergente 500ml',
        descricao: 'Neutro',
        categoria: 'Limpeza',
        unidade_padrao: 'UN',
        estoque_atual: 8,
        estoque_minimo: 5,
        foto_path: '/uploads/produtos/det.webp',
        codigos_barras: [{ codigo: '7890001', descricao_embalagem: 'UN' }],
      },
    ]);

    // Simula aparelho totalmente offline (navigator.onLine = false e fetch falha)
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'));

    render(
      <NetworkProvider>
        <SyncProvider>
          <MemoryRouter>
            <InventarioPage />
          </MemoryRouter>
        </SyncProvider>
      </NetworkProvider>
    );

    // Alterna para Modo Inventário (=)
    fireEvent.click(screen.getByRole('button', { name: /= Inventário/i }));

    // Abre scanner
    fireEvent.click(screen.getByRole('button', { name: /Bipar Código de Barras/i }));
    await waitFor(() => expect(screen.getByTestId('mock-scanner')).toBeInTheDocument());

    // 1) Bipa produto existente -> confirma foto e adiciona 5
    decodedCb!('7890001');
    await waitFor(() => expect(screen.getByText('Confirmar Material')).toBeInTheDocument());
    expect(screen.getByAltText('Detergente 500ml')).toHaveAttribute('src', '/uploads/produtos/det.webp');
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Item/i }));

    // 2) Bipa código desconhecido -> abre Cadastro Rápido Inline já com o código
    decodedCb!('7899999888877');
    await waitFor(() => expect(screen.getByText(/Novo Produto \(Cadastro Rápido\)/i)).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText(/Ex: Desinfetante Pinho 5L/i), {
      target: { value: 'Limpador Multiuso 1L' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Marca, fragrância/i), {
      target: { value: 'Tradicional azul' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Item/i }));

    // Lista agora mostra os 2 itens (1 existente + 1 NOVO)
    await waitFor(() => expect(screen.getByText(/Itens na Sessão \(2\)/i)).toBeInTheDocument());
    expect(screen.getByText('Limpador Multiuso 1L')).toBeInTheDocument();
    expect(screen.getByText('NOVO')).toBeInTheDocument();

    // Finaliza offline -> grava na fila sem perder dados
    fireEvent.click(screen.getByRole('button', { name: /Salvar Lote Offline/i }));

    await waitFor(() => expect(screen.getByText(/Salvo na fila offline/i)).toBeInTheDocument());
    const pending = await queueGetAll();
    expect(pending).toHaveLength(1);
    expect(pending[0].kind).toBe('INVENTARIO_LOTE');
    expect((pending[0].payload as { modo: string }).modo).toBe('INVENTARIO');
  });
});
