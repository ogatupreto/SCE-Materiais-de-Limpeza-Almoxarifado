export interface CachedProduct {
  id: number;
  nome: string;
  unidade_padrao: string;
  estoque_atual: number;
  estoque_minimo: number;
  foto_path: string;
  codigos_barras: Array<{ codigo: string; descricao_embalagem: string }>;
}

export interface PickingDraft {
  editingId?: number | null;
  posto_id: number;
  observacoes: string;
  itens: Array<{
    produto_id: number;
    nome: string;
    unidade: string;
    foto_path: string;
    estoque_atual: number;
    quantidade: number;
  }>;
  updatedAt: string;
}

const PRODUCTS_KEY = 'sce_cached_products_v1';
const DRAFT_KEY = 'sce_picking_draft_v1';

export function saveProductsCache(products: CachedProduct[]): void {
  try {
    localStorage.setItem(PRODUCTS_KEY, JSON.stringify(products));
  } catch {
    // quota exceeded
  }
}

export function loadProductsCache(): CachedProduct[] {
  try {
    const raw = localStorage.getItem(PRODUCTS_KEY);
    return raw ? (JSON.parse(raw) as CachedProduct[]) : [];
  } catch {
    return [];
  }
}

export function savePickingDraft(draft: PickingDraft): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // ignore
  }
}

export function loadPickingDraft(): PickingDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as PickingDraft) : null;
  } catch {
    return null;
  }
}

export function clearPickingDraft(): void {
  localStorage.removeItem(DRAFT_KEY);
}
