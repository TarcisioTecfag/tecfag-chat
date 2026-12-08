/**
 * gestao-response-cache.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Cache em memória leve, multi-tenant e limitado para endpoints de leitura do
 * módulo /api/gestao/* com:
 *  - Isolamento estrito por `tenantId` (obrigatório na chave)
 *  - In-flight request coalescing (evita thundering herd quando N abas/usuários
 *    abrem o mesmo recorte ao mesmo tempo)
 *  - Stale-While-Revalidate (SWR): devolve snapshot recente instantaneamente
 *    enquanto recalcula em background quando entre `ttlMs` e `staleTtlMs`
 *  - Limite rígido de entradas (LRU simples) para nunca vazar RAM
 */

export interface GestaoCacheEntry<T = string> {
  payload: T;
  freshUntil: number;
  staleUntil: number;
}

export interface GestaoCacheOptions {
  /** Tempo (ms) em que a resposta é considerada fresca sem revalidação */
  ttlMs: number;
  /** Janela extra (ms) após ttlMs em que ainda serve stale instantaneamente e revalida em background */
  staleWindowMs?: number;
  /** Máximo de entradas simultâneas neste namespace */
  maxEntries?: number;
}

export interface GestaoCacheResult<T = string> {
  payload: T;
  status: "HIT" | "STALE" | "COALESCED" | "MISS";
}

class NamespacedGestaoCache<T = string> {
  private readonly store = new Map<string, GestaoCacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly ttlMs: number;
  private readonly staleWindowMs: number;
  private readonly maxEntries: number;

  constructor(options: GestaoCacheOptions) {
    this.ttlMs = Math.max(1_000, options.ttlMs);
    this.staleWindowMs = Math.max(0, options.staleWindowMs ?? 0);
    this.maxEntries = Math.max(10, options.maxEntries ?? 80);
  }

  private setEntry(key: string, payload: T) {
    const now = Date.now();
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      payload,
      freshUntil: now + this.ttlMs,
      staleUntil: now + this.ttlMs + this.staleWindowMs,
    });
  }

  private runCompute(key: string, compute: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const payload = await compute();
        this.setEntry(key, payload);
        return payload;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    return promise;
  }

  async getOrCompute(
    tenantId: string,
    subKey: string,
    compute: () => Promise<T>,
    options?: { bypassCache?: boolean },
  ): Promise<GestaoCacheResult<T>> {
    if (!tenantId) {
      throw new Error(
        "[gestao-response-cache] tenantId é obrigatório para isolamento multi-tenant.",
      );
    }
    const key = `${tenantId}::${subKey}`;
    const now = Date.now();

    if (!options?.bypassCache) {
      const cached = this.store.get(key);
      if (cached) {
        if (cached.freshUntil > now) {
          // Move para o fim (LRU)
          this.store.delete(key);
          this.store.set(key, cached);
          return { payload: cached.payload, status: "HIT" };
        }
        if (cached.staleUntil > now) {
          // Serve imediatamente e dispara revalidação silenciosa em background
          void this.runCompute(key, compute).catch(() => {});
          return { payload: cached.payload, status: "STALE" };
        }
        this.store.delete(key);
      }

      const existing = this.inFlight.get(key);
      if (existing) {
        const payload = await existing;
        return { payload, status: "COALESCED" };
      }
    }

    const payload = await this.runCompute(key, compute);
    return { payload, status: "MISS" };
  }

  invalidateTenant(tenantId: string) {
    if (!tenantId) return;
    const prefix = `${tenantId}::`;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear() {
    this.store.clear();
    this.inFlight.clear();
  }
}

const registry = new Map<string, NamespacedGestaoCache<unknown>>();

export function getGestaoResponseCache<T = string>(
  namespace: string,
  options: GestaoCacheOptions,
): NamespacedGestaoCache<T> {
  let cache = registry.get(namespace);
  if (!cache) {
    cache = new NamespacedGestaoCache<unknown>(options);
    registry.set(namespace, cache);
  }
  return cache as NamespacedGestaoCache<T>;
}

export function invalidateGestaoNamespaceForTenant(tenantId: string, namespace: string): void {
  if (!tenantId || !namespace) return;
  const cache = registry.get(namespace);
  if (cache) {
    cache.invalidateTenant(tenantId);
  }
}

export function invalidateAllGestaoCachesForTenant(tenantId: string): void {
  if (!tenantId) return;
  for (const cache of registry.values()) {
    cache.invalidateTenant(tenantId);
  }
}
