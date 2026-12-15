export function normalizeName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

export function nameSimilarityScore(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  return 1 - levenshtein(na, nb) / maxLen;
}

export interface SimilarCheckResult<T extends { id: number; nome: string }> {
  exactDuplicate: T | null;
  similar: T[];
}

export function findDuplicateOrSimilar<T extends { id: number; nome: string }>(
  candidateName: string,
  existing: T[],
  excludeId?: number
): SimilarCheckResult<T> {
  const norm = normalizeName(candidateName);
  if (!norm) return { exactDuplicate: null, similar: [] };

  let exactDuplicate: T | null = null;
  const similar: T[] = [];

  for (const item of existing) {
    if (excludeId !== undefined && item.id === excludeId) continue;
    const otherNorm = normalizeName(item.nome);
    if (!otherNorm) continue;

    if (otherNorm === norm) {
      exactDuplicate = item;
      continue;
    }

    const score = nameSimilarityScore(norm, otherNorm);
    const containsMatch =
      norm.length >= 3 &&
      otherNorm.length >= 3 &&
      (otherNorm.includes(norm) || norm.includes(otherNorm));

    if (score >= 0.72 || containsMatch) {
      similar.push(item);
    }
  }

  return { exactDuplicate, similar };
}
