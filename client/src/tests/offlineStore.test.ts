import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPickingDraft,
  loadPickingDraft,
  loadProductsCache,
  savePickingDraft,
  saveProductsCache,
} from '../lib/offlineStore';

describe('offlineStore — testes unitários', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('salva e recupera cache de produtos no localStorage', () => {
    expect(loadProductsCache()).toEqual([]);
    const sample = [
      {
        id: 1,
        nome: 'Desinfetante 2L',
        unidade_padrao: 'UN',
        estoque_atual: 15,
        estoque_minimo: 5,
        foto_path: '/uploads/produtos/1.webp',
        codigos_barras: [{ codigo: '789111', descricao_embalagem: 'UN' }],
      },
    ];
    saveProductsCache(sample);
    expect(loadProductsCache()).toEqual(sample);
  });

  it('salva, recupera e limpa rascunho de separação', () => {
    expect(loadPickingDraft()).toBeNull();
    const draft = {
      editingId: null,
      posto_id: 3,
      observacoes: 'Urgente',
      itens: [
        {
          produto_id: 1,
          nome: 'Sabão',
          unidade: 'UN',
          foto_path: '',
          estoque_atual: 10,
          quantidade: 2,
        },
      ],
      updatedAt: '2026-12-11T10:00:00Z',
    };
    savePickingDraft(draft);
    expect(loadPickingDraft()).toEqual(draft);
    clearPickingDraft();
    expect(loadPickingDraft()).toBeNull();
  });

  it('lida com JSON corrompido sem lançar exceção', () => {
    localStorage.setItem('sce_cached_products_v1', '{corrompido');
    localStorage.setItem('sce_picking_draft_v1', '{corrompido');
    expect(loadProductsCache()).toEqual([]);
    expect(loadPickingDraft()).toBeNull();
  });
});
