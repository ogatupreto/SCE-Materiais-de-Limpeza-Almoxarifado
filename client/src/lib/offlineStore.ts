import { idbDelete, idbGet, idbSet } from './idb';

export interface CachedProduct {
  id: number;
  nome: string;
  tipo_material?: string;
  tipo_material_id?: number | null;
  categoria?: string;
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

export interface InventarioDraftItem {
  temp_key: string;
  produto_id?: number;
  is_new?: boolean;
  is_edited?: boolean;
  nome: string;
  tipo_material: string;
  tipo_material_id?: number | null;
  categoria: string;
  unidade_padrao: string;
  estoque_minimo: number;
  codigos_barras: string[];
  novo_codigo_barras?: string;
  foto_preview: string;
  /** DataURL comprimido quando uma foto nova foi tirada/escolhida nesta sessão */
  foto_data_url?: string;
  saldo_snapshot: number;
  quantidade_informada: number;
  unidade_informada: string;
  fator_conversao: number;
}

export interface InventarioDraft {
  modo: 'SOMA' | 'INVENTARIO';
  titulo_lote: string;
  observacoes: string;
  itens: InventarioDraftItem[];
  updatedAt: string;
}

const PRODUCTS_KEY = 'sce_cached_products_v1';
const DRAFT_KEY = 'sce_picking_draft_v1';
const INVENTARIO_DRAFT_KEY = 'sce_inventario_draft_v1';

export function saveProductsCache(products: CachedProduct[]): void {
  try {
    localStorage.setItem(PRODUCTS_KEY, JSON.stringify(products));
  } catch {
    // quota exceeded -> IndexedDB assume
  }
  void idbSet(PRODUCTS_KEY, products).catch(() => {});
}

export function loadProductsCache(): CachedProduct[] {
  try {
    const raw = localStorage.getItem(PRODUCTS_KEY);
    return raw ? (JSON.parse(raw) as CachedProduct[]) : [];
  } catch {
    return [];
  }
}

export async function loadProductsCacheAsync(): Promise<CachedProduct[]> {
  try {
    const fromIdb = await idbGet<CachedProduct[]>(PRODUCTS_KEY);
    if (fromIdb && fromIdb.length > 0) return fromIdb;
  } catch {
    // fallback localStorage
  }
  return loadProductsCache();
}

export function savePickingDraft(draft: PickingDraft): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // ignore
  }
  void idbSet(DRAFT_KEY, draft).catch(() => {});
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
  void idbDelete(DRAFT_KEY).catch(() => {});
}

export async function saveInventarioDraft(draft: InventarioDraft): Promise<void> {
  await idbSet(INVENTARIO_DRAFT_KEY, draft);
}

export async function loadInventarioDraft(): Promise<InventarioDraft | null> {
  return idbGet<InventarioDraft>(INVENTARIO_DRAFT_KEY);
}

export async function clearInventarioDraft(): Promise<void> {
  await idbDelete(INVENTARIO_DRAFT_KEY);
}
