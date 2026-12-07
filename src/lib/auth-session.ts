import { db } from "../db/index.js";
import { authSessions, operators, accessGroups } from "../db/schema.js";
import { eq, and, gt, isNull, ne } from "drizzle-orm";
import { generateSessionToken, hashSessionToken } from "./auth-crypto.js";
import { normalizeGroupPermissions } from "./rbac.js";
import { getAvailableTenants } from "./platform-access.js";
import { effectiveLegacyGroup } from "./access-control/legacy-session-group";
import { getBrtDateKey, touchOperatorPresence } from "./operator-presence.js";
import {
  enterAuditContext,
  extractAuditClientIp,
  inferHttpSourceChannel,
} from "./audit/audit-context";

export const SESSION_COOKIE_NAME = "session_token";
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias

const DEFAULT_ALLOWED_IFRAME_ORIGINS = [
  "https://kronos-3qsu.onrender.com",
];

function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedIframeOrigins(): string[] {
  const allowed = new Set<string>();
  for (const origin of DEFAULT_ALLOWED_IFRAME_ORIGINS) {
    const normalized = normalizeOrigin(origin);
    if (normalized) allowed.add(normalized);
  }
  const extraRaw = process.env.ALLOWED_IFRAME_ORIGINS || "";
  for (const item of extraRaw.split(",")) {
    const normalized = normalizeOrigin(item);
    if (normalized) allowed.add(normalized);
  }
  return Array.from(allowed);
}

export function isAllowedIframeOrigin(origin: unknown): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return getAllowedIframeOrigins().includes(normalized);
}

export function isSecureRequest(request?: Request): boolean {
  if (process.env.NODE_ENV === "production") return true;
  if (!request) return false;
  const forwardedProto = (request.headers.get("x-forwarded-proto") || "").split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function shouldUsePartitionedSessionCookie(
  request: Request,
  body?: { embedded?: unknown; embedOrigin?: unknown } | null,
): boolean {
  if (!body || body.embedded !== true) return false;
  if (!isSecureRequest(request)) return false;
  return isAllowedIframeOrigin(body.embedOrigin);
}

export interface SanitizedOperator {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: string;
  avatar: string | null;
  status: string;
  groupId: string | null;
  isOnline: boolean;
  lastSeenAt: Date | null;
  usageDate: string | null;
  usageSecondsToday: number;
  mustChangePassword: boolean;
  restrictGestaoToManagedSectors: boolean;
  seenFeatureAnnouncements: Record<string, string>;
  createdAt: Date;
}

export interface AuthSessionContext {
  sessionId: string;
  tokenHash: string;
  tenantId: string;
  accountId: string | null;
  availableTenants: string[];
  operator: SanitizedOperator;
  accessGroup: any;
  permissions: any;
  expiresAt: Date;
}

/**
 * Sanitiza o registro de operador, eliminando terminantemente o passwordHash.
 */
export function sanitizeOperator(op: any): SanitizedOperator {
  const todayBrt = getBrtDateKey();
  const effectiveRole = op.groupId === "group-admin" ? "admin" : op.role;
  return {
    id: op.id,
    tenantId: op.tenantId,
    name: op.name,
    email: op.email,
    role: effectiveRole,
    avatar: op.avatar ?? null,
    status: op.status ?? "disponivel",
    groupId: op.groupId ?? null,
    isOnline: !!op.isOnline,
    lastSeenAt: op.lastSeenAt
      ? op.lastSeenAt instanceof Date
        ? op.lastSeenAt
        : new Date(op.lastSeenAt)
      : null,
    usageDate: op.usageDate ?? null,
    usageSecondsToday:
      op.usageDate === todayBrt ? Math.max(0, Number(op.usageSecondsToday ?? 0)) : 0,
    mustChangePassword: !!op.mustChangePassword,
    restrictGestaoToManagedSectors: !!op.restrictGestaoToManagedSectors,
    seenFeatureAnnouncements:
      op.seenFeatureAnnouncements && typeof op.seenFeatureAnnouncements === "object" && !Array.isArray(op.seenFeatureAnnouncements)
        ? (op.seenFeatureAnnouncements as Record<string, string>)
        : {},
    createdAt: op.createdAt instanceof Date ? op.createdAt : new Date(op.createdAt),
  };
}

/**
 * Cria uma nova sessão no servidor para o operador autenticado.
 */
export async function createSession(tenantId: string, operatorId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  const sessionId = `sess-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

  await db.insert(authSessions).values({
    id: sessionId,
    tenantId,
    operatorId,
    tokenHash,
    expiresAt,
    createdAt: new Date(),
  });

  await touchOperatorPresence(tenantId, operatorId, { force: true });

  return { token, expiresAt };
}

/**
 * Revoga uma sessão ativa por token bruto.
 */
export async function revokeSessionByToken(token: string): Promise<void> {
  const tokenHash = hashSessionToken(token);
  await db
    .update(authSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(authSessions.tokenHash, tokenHash), isNull(authSessions.revokedAt)));
}

/**
 * Revoga todas as sessões de um operador (ao alterar senha ou excluir operador).
 */
export async function revokeAllOperatorSessions(operatorId: string, exceptSessionId?: string): Promise<void> {
  const conditions = [eq(authSessions.operatorId, operatorId), isNull(authSessions.revokedAt)];
  if (exceptSessionId) {
    conditions.push(ne(authSessions.id, exceptSessionId));
  }
  await db
    .update(authSessions)
    .set({ revokedAt: new Date() })
    .where(and(...conditions));
}

/**
 * Faz o parsing de cookies a partir do header da requisição.
 */
export function parseCookies(request: Request): Record<string, string> {
  const cookieHeader = request.headers.get("Cookie") || request.headers.get("cookie") || "";
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  cookieHeader.split(";").forEach((part) => {
    const trimmed = part.trim();
    if (!trimmed) return;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) return;
    const key = trimmed.slice(0, eqIndex).trim();
    const rawVal = trimmed.slice(eqIndex + 1).trim();
    if (!key) return;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  });

  return cookies;
}

/**
 * Extrai todos os tokens candidatos de sessão (suporta cookies duplicados legados + Bearer).
 */
export function extractSessionTokens(request: Request): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const pushToken = (val: string | undefined | null) => {
    const trimmed = (val || "").trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      tokens.push(trimmed);
    }
  };

  const cookieHeader = request.headers.get("Cookie") || request.headers.get("cookie") || "";
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eqIndex = trimmed.indexOf("=");
      if (eqIndex <= 0) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      if (key !== SESSION_COOKIE_NAME) continue;
      const rawVal = trimmed.slice(eqIndex + 1).trim();
      try {
        pushToken(decodeURIComponent(rawVal));
      } catch {
        pushToken(rawVal);
      }
    }
  }

  const authHeader = request.headers.get("Authorization") || request.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    pushToken(authHeader.substring(7));
  }

  return tokens;
}

/**
 * Extrai o token de sessão do Cookie HttpOnly ou do Header Authorization Bearer.
 */
export function extractSessionToken(request: Request): string | null {
  return extractSessionTokens(request)[0] ?? null;
}

/**
 * Obtém e valida a sessão a partir de um token bruto de sessão.
 */
export async function getAuthSessionByToken(token: string): Promise<AuthSessionContext | null> {
  if (!token) return null;

  const tokenHash = hashSessionToken(token);

  // Buscar sessão válida (não expirada e não revogada)
  const sessionRow = await db.query.authSessions.findFirst({
    where: and(
      eq(authSessions.tokenHash, tokenHash),
      isNull(authSessions.revokedAt),
      gt(authSessions.expiresAt, new Date())
    ),
  });

  if (!sessionRow) return null;

  // Buscar operador correspondente estritamente pelo tenant da sessão
  const operatorRow = await db.query.operators.findFirst({
    where: and(
      eq(operators.id, sessionRow.operatorId),
      eq(operators.tenantId, sessionRow.tenantId)
    ),
  });

  if (!operatorRow) return null;

  if (operatorRow.groupId === "group-admin" && operatorRow.role !== "admin") {
    operatorRow.role = "admin";
    void db
      .update(operators)
      .set({ role: "admin" })
      .where(and(eq(operators.id, operatorRow.id), eq(operators.tenantId, sessionRow.tenantId)))
      .catch(() => {});
  }

  // As duas leituras dependem do operador, mas são independentes entre si.
  const [availableTenants, groupRow] = await Promise.all([
    operatorRow.accountId
      ? getAvailableTenants(operatorRow.accountId)
      : Promise.resolve([sessionRow.tenantId]),
    operatorRow.groupId
      ? db.query.accessGroups.findFirst({
          where: and(
            eq(accessGroups.id, operatorRow.groupId),
            eq(accessGroups.tenantId, sessionRow.tenantId)
          ),
        })
      : Promise.resolve(null),
  ]);
  if (!availableTenants.includes(sessionRow.tenantId)) return null;

  const currentGroup = effectiveLegacyGroup(groupRow, operatorRow.role, sessionRow.tenantId);
  const permissions = normalizeGroupPermissions(currentGroup);

  void touchOperatorPresence(sessionRow.tenantId, operatorRow.id);

  return {
    sessionId: sessionRow.id,
    tokenHash: sessionRow.tokenHash,
    tenantId: sessionRow.tenantId,
    accountId: operatorRow.accountId,
    availableTenants,
    operator: sanitizeOperator(operatorRow),
    accessGroup: currentGroup,
    permissions,
    expiresAt: sessionRow.expiresAt,
  };
}

/**
 * Obtém e valida a sessão do servidor a partir da requisição.
 * Retorna o contexto completo com operador sanitizado e permissões, ou null se não autenticado.
 */
export async function getAuthSession(request: Request): Promise<AuthSessionContext | null> {
  const tokens = extractSessionTokens(request);
  if (tokens.length === 0) return null;
  for (const token of tokens) {
    const session = await getAuthSessionByToken(token);
    if (session) return session;
  }
  return null;
}

/** Verificação leve para uma conexão SSE já autenticada na abertura. */
export async function isSessionTokenActive(session: AuthSessionContext): Promise<boolean> {
  const [active] = await db.select({ id: authSessions.id }).from(authSessions)
    .where(and(
      eq(authSessions.id, session.sessionId),
      eq(authSessions.tokenHash, session.tokenHash),
      eq(authSessions.tenantId, session.tenantId),
      isNull(authSessions.revokedAt),
      gt(authSessions.expiresAt, new Date()),
    )).limit(1);
  return !!active;
}

/**
 * Cria o cabeçalho Set-Cookie para a sessão HttpOnly.
 * - Acesso direto (top-level): SameSite=Lax (proteção CSRF padrão).
 * - Acesso via iframe autorizado em HTTPS (ex.: KRONOS): SameSite=None; Secure; Partitioned (CHIPS).
 */
export function buildSessionCookie(
  token: string,
  expiresAt: Date,
  options?: { partitioned?: boolean; secure?: boolean },
): string {
  const isSecure = options?.secure ?? process.env.NODE_ENV === "production";
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  if (options?.partitioned && isSecure) {
    return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=${maxAge}; Expires=${expiresAt.toUTCString()}`;
  }
  const secureFlag = isSecure ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}; Expires=${expiresAt.toUTCString()}${secureFlag}`;
}

/**
 * Cria o cabeçalho Set-Cookie para revogar/expirar o cookie de sessão no logout.
 */
export function buildLogoutCookie(options?: { secure?: boolean }): string {
  const isSecure = options?.secure ?? process.env.NODE_ENV === "production";
  const secureFlag = isSecure ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureFlag}`;
}

/**
 * Retorna os cabeçalhos Set-Cookie necessários para limpar tanto o cookie padrão quanto o cookie CHIPS (Partitioned).
 */
export function buildLogoutCookies(options?: { secure?: boolean }): string[] {
  const isSecure = options?.secure ?? process.env.NODE_ENV === "production";
  const cookies = [buildLogoutCookie({ secure: isSecure })];
  if (isSecure) {
    cookies.push(
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
    );
  }
  return cookies;
}

// ── Rate Limiter em Memória para Login ─────────────────────────────────────────
interface LoginAttempt {
  count: number;
  resetAt: number;
}
const loginAttempts = new Map<string, LoginAttempt>();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_WINDOW_MS = 5 * 60 * 1000; // 5 minutos

export function checkLoginRateLimit(identifier: string): { allowed: boolean; remainingSeconds: number } {
  const now = Date.now();
  const entry = loginAttempts.get(identifier);

  if (!entry || now > entry.resetAt) {
    return { allowed: true, remainingSeconds: 0 };
  }

  if (entry.count >= MAX_LOGIN_ATTEMPTS) {
    const remainingSeconds = Math.ceil((entry.resetAt - now) / 1000);
    return { allowed: false, remainingSeconds };
  }

  return { allowed: true, remainingSeconds: 0 };
}

export function recordFailedLogin(identifier: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(identifier);

  if (!entry || now > entry.resetAt) {
    loginAttempts.set(identifier, { count: 1, resetAt: now + LOGIN_LOCK_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function resetLoginRateLimit(identifier: string): void {
  loginAttempts.delete(identifier);
}

// ── Helpers Padronizados de Autorização HTTP ──────────────────────────────────

/**
 * Exige sessão ativa. Retorna Response 401 caso ausente ou inválida.
 */
export async function requireSession(request: Request): Promise<{ session: AuthSessionContext } | { response: Response }> {
  const session = await getAuthSession(request);
  if (!session) {
    return {
      response: new Response(
        JSON.stringify({
          error: "Sessão inválida ou expirada. Efetue login novamente.",
          code: "UNAUTHORIZED",
        }),
        {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }
      ),
    };
  }
  enterAuditContext({
    actorType: "human",
    sourceChannel: inferHttpSourceChannel(request),
    actorOperatorId: session.operator.id,
    actorName: session.operator.name,
    clientIp: extractAuditClientIp(request),
  });
  return { session };
}

/**
 * Valida consistência de tenant entre a sessão e o parâmetro requisitado.
 * Caso haja divergência transversal, responde 404 (sem vazar a existência do recurso de outro tenant).
 */
export function validateTenantAccess(session: AuthSessionContext, requestedTenantId?: string | null): Response | null {
  if (requestedTenantId && requestedTenantId !== session.tenantId) {
    return new Response(
      JSON.stringify({
        error: "Recurso não encontrado.",
        code: "NOT_FOUND",
      }),
      {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
  return null;
}

/**
 * Valida uma permissão específica do operador na sessão. Retorna 403 se negado.
 */
export function requirePermission(
  session: AuthSessionContext,
  permissionCheck: (perms: any) => boolean,
  customMessage = "Permissão insuficiente para esta ação."
): Response | null {
  if (session.operator.role === "admin") return null;

  if (!permissionCheck(session.permissions)) {
    return new Response(
      JSON.stringify({
        error: customMessage,
        code: "FORBIDDEN",
      }),
      {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
  return null;
}
