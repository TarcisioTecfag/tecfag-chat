/**
 * Cache leve no navegador (memória + sessionStorage) para snapshots de Gestão
 * (Monitoramento & Estatísticas).
 *
 * Objetivo:
 * - Reidratação instantânea (< 50ms) ao recarregar a página (F5) ou alternar abas
 *   (stale-while-revalidate no cliente, enquanto a API atualiza em segundo plano).
 * - Isolamento estrito por `tenantId` na chave.
 */

interface CachedRecord<T> {
  storedAt: number;
  data: T;
}

const memoryStore = new Map<string, CachedRecord<unknown>>();
const STORAGE_PREFIX = "gestao_swr_v4:";
const DEFAULT_MAX_AGE_MS = 120_000; // 2 minutos

function buildFullKey(tenantId: string, namespace: string, key: string): string {
  return `${STORAGE_PREFIX}${tenantId}:${namespace}:${key}`;
}

export function readGestaoClientCache<T>(
  tenantId: string | null | undefined,
  namespace: string,
  key: string,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
): T | null {
  if (!tenantId) return null;
  const fullKey = buildFullKey(tenantId, namespace, key);
  const now = Date.now();

  const mem = memoryStore.get(fullKey);
  if (mem) {
    if (now - mem.storedAt <= maxAgeMs) {
      return mem.data as T;
    }
    memoryStore.delete(fullKey);
  }

  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(fullKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedRecord<T>;
    if (!parsed || typeof parsed.storedAt !== "number" || now - parsed.storedAt > maxAgeMs) {
      window.sessionStorage.removeItem(fullKey);
      return null;
    }
    memoryStore.set(fullKey, parsed);
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeGestaoClientCache<T>(
  tenantId: string | null | undefined,
  namespace: string,
  key: string,
  data: T,
): void {
  if (!tenantId) return;
  const fullKey = buildFullKey(tenantId, namespace, key);
  const record: CachedRecord<T> = { storedAt: Date.now(), data };
  memoryStore.set(fullKey, record);

  if (typeof window === "undefined") return;
  try {
    const serialized = JSON.stringify(record);
    // Evita estourar quota do sessionStorage com payloads gigantes (> 350 KB)
    if (serialized.length <= 350_000) {
      window.sessionStorage.setItem(fullKey, serialized);
    }
  } catch {
    // Quota cheia ou modo privado: mantém apenas em memória
  }
}

export function clearGestaoClientCacheForTenant(tenantId: string | null | undefined): void {
  if (!tenantId) return;
  const prefix = `${STORAGE_PREFIX}${tenantId}:`;
  for (const k of memoryStore.keys()) {
    if (k.startsWith(prefix)) memoryStore.delete(k);
  }
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    for (const k of toRemove) window.sessionStorage.removeItem(k);
  } catch {
    // Ignora
  }
}
