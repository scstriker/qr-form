import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { MiddlewareHandler } from 'hono';
import type { Env, IdentityAccount } from '../types';

export interface AccessJwtClaims extends JWTPayload {
  email?: string;
  type?: string;
  common_name?: string;
}

export const DEFAULT_ITEINAV_AUTH_ORIGIN = 'https://nav.sensor-cloud.org';
export const SESSION_COOKIE_SECURE = '__Secure-iteiform_session';
export const SESSION_COOKIE_HTTP = 'iteiform_session';
export const SESSION_MAX_AGE_SECONDS = 28_800; // 8 hours

const UPSTREAM_COOKIE_SECURE = '__Secure-better-auth.session_token';
const UPSTREAM_COOKIE_HTTP = 'better-auth.session_token';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function clearJwksCache(): void {
  jwksCache.clear();
}

function getCachedJwks(certsUrl: string): ReturnType<typeof createRemoteJWKSet> {
  let cached = jwksCache.get(certsUrl);
  if (!cached) {
    cached = createRemoteJWKSet(new URL(certsUrl), {
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
    jwksCache.set(certsUrl, cached);
  }
  return cached;
}

export function isSameOriginRequest(originHeader: string | undefined, requestUrl: string): boolean {
  if (!originHeader || originHeader.trim() === '') {
    return false;
  }
  try {
    const reqOrigin = new URL(requestUrl).origin;
    const headerOrigin = new URL(originHeader.trim()).origin;
    return reqOrigin === headerOrigin;
  } catch {
    return false;
  }
}

export function parseAdminEmails(raw: string | undefined): ReadonlySet<string> | null {
  const emails = (raw ?? '').split(',').map((email) => email.trim().toLowerCase());
  if (emails.some((email) => email.includes('replace_') || !/^[^@\s,*]+@[^@\s,*]+\.[^@\s,*]+$/.test(email))) {
    return null;
  }
  return new Set(emails);
}

export function normalizeAuthOrigin(rawOrigin: string | undefined): string {
  const trimmed = rawOrigin?.trim() ?? '';
  if (!trimmed) {
    return DEFAULT_ITEINAV_AUTH_ORIGIN;
  }
  return trimmed.replace(/\/+$/, '');
}

export function isAccessJwtConfigured(env: Env): boolean {
  const rawTeamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? '';
  const expectedAud = env.CF_ACCESS_AUD?.trim() ?? '';
  return Boolean(
    rawTeamDomain &&
      expectedAud &&
      !rawTeamDomain.includes('REPLACE_') &&
      !expectedAud.includes('REPLACE_'),
  );
}

export function parseCookieHeader(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (name && value && !cookies.has(name)) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

export function extractSessionToken(cookieHeader: string | undefined): string | null {
  const cookies = parseCookieHeader(cookieHeader);
  return cookies.get(SESSION_COOKIE_SECURE) ?? cookies.get(SESSION_COOKIE_HTTP) ?? null;
}

export function getSessionCookieName(requestUrl: string): string {
  try {
    return new URL(requestUrl).protocol === 'https:'
      ? SESSION_COOKIE_SECURE
      : SESSION_COOKIE_HTTP;
  } catch {
    return SESSION_COOKIE_SECURE;
  }
}

export function buildSessionCookieHeader(requestUrl: string, token: string): string {
  const isHttps = (() => {
    try {
      return new URL(requestUrl).protocol === 'https:';
    } catch {
      return true;
    }
  })();
  const name = isHttps ? SESSION_COOKIE_SECURE : SESSION_COOKIE_HTTP;
  const parts = [
    `${name}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(requestUrl: string): string {
  const isHttps = (() => {
    try {
      return new URL(requestUrl).protocol === 'https:';
    } catch {
      return true;
    }
  })();
  const name = isHttps ? SESSION_COOKIE_SECURE : SESSION_COOKIE_HTTP;
  const parts = [`${name}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (isHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function formatUpstreamCookie(token: string): string {
  return `${UPSTREAM_COOKIE_SECURE}=${token}; ${UPSTREAM_COOKIE_HTTP}=${token}`;
}

export function extractBetterAuthTokenFromSetCookie(headers: Headers): string | null {
  const candidates: string[] = [];
  if (typeof (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function') {
    candidates.push(...(headers as Headers & { getSetCookie: () => string[] }).getSetCookie());
  } else {
    const combined = headers.get('set-cookie');
    if (combined) {
      candidates.push(...combined.split(/,(?=\s*[^;=,\s]+=)/));
    }
  }

  for (const headerLine of candidates) {
    const firstPart = headerLine.split(';')[0]?.trim() ?? '';
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = firstPart.slice(0, eqIndex).trim();
    const value = firstPart.slice(eqIndex + 1).trim();
    if ((name === UPSTREAM_COOKIE_SECURE || name === UPSTREAM_COOKIE_HTTP) && value) {
      return value;
    }
  }
  return null;
}

export async function verifySessionAccount(
  cookieHeader: string | undefined,
  env: Env,
): Promise<
  | { ok: true; account: IdentityAccount; token: string }
  | { ok: false; status: 401 | 403; code: string; error: string }
> {
  const token = extractSessionToken(cookieHeader);
  if (!token || !env.IDENTITY) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: '错误：请先登录管理后台',
    };
  }

  const account = await env.IDENTITY.getAccountBySession(formatUpstreamCookie(token));
  if (!account || !account.active) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: '错误：请先登录管理后台',
    };
  }

  const admins = parseAdminEmails(env.ADMIN_EMAIL);
  if (!admins?.has(account.email.trim().toLowerCase())) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN_ADMIN_EMAIL',
      error: '错误：当前账号无本系统管理后台权限',
    };
  }

  return { ok: true, account, token };
}

export async function verifyAccessJwt(
  assertion: string,
  env: Env,
): Promise<
  | { ok: true; email: string }
  | { ok: false; status: 401 | 403; code: string; error: string }
> {
  const rawTeamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? '';
  const expectedAud = env.CF_ACCESS_AUD?.trim() ?? '';
  const admins = parseAdminEmails(env.ADMIN_EMAIL);

  if (!rawTeamDomain || !expectedAud || !admins) {
    return {
      ok: false,
      status: 403,
      code: 'ACCESS_NOT_CONFIGURED',
      error: '错误：管理端认证未完成配置，已拒绝访问',
    };
  }

  const normalizedDomain = rawTeamDomain.startsWith('http')
    ? rawTeamDomain.replace(/\/+$/, '')
    : `https://${rawTeamDomain.replace(/\/+$/, '')}`;

  try {
    const jwks = getCachedJwks(`${normalizedDomain}/cdn-cgi/access/certs`);
    const { payload } = await jwtVerify<AccessJwtClaims>(assertion, jwks, {
      issuer: normalizedDomain,
      audience: expectedAud,
      algorithms: ['RS256'],
      clockTolerance: 5,
    });

    const tokenEmail =
      typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';

    if (!admins.has(tokenEmail)) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN_ADMIN_EMAIL',
        error: '错误：当前登录邮箱无管理员访问权限',
      };
    }

    if (env.IDENTITY) {
      const account = await env.IDENTITY.getAccountByEmail(tokenEmail);
      if (account && !account.active) {
        return {
          ok: false,
          status: 401,
          code: 'UNAUTHENTICATED',
          error: '错误：管理员账号已被禁用',
        };
      }
    }

    return { ok: true, email: tokenEmail };
  } catch {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_ACCESS_TOKEN',
      error: '错误：管理员认证凭证无效或已过期，请重新登录',
    };
  }
}

/**
 * Dual-mode Single-Admin Middleware:
 * Supports BOTH ITEINav shared session cookie (via IDENTITY Service Binding RPC)
 * and Cloudflare Access RS256 JWT + Same-Origin CSRF enforcement.
 * Strict fail-closed enforcement with zero environment-variable shortcuts.
 */
export const requireAdminAccess: MiddlewareHandler<{
  Bindings: Env;
  Variables: { adminEmail: string; adminAuthMode: 'session' | 'access' };
}> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store');

  const admins = parseAdminEmails(c.env.ADMIN_EMAIL);
  const accessConfigured = isAccessJwtConfigured(c.env);
  const sessionConfigured = Boolean(c.env.IDENTITY);

  if (!admins || (!accessConfigured && !sessionConfigured)) {
    return c.json(
      {
        code: 'ACCESS_NOT_CONFIGURED',
        error: '错误：管理端认证未完成配置，已拒绝访问',
      },
      403,
    );
  }

  const method = c.req.method.toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    const originHeader = c.req.header('origin');
    if (!isSameOriginRequest(originHeader, c.req.url)) {
      return c.json(
        {
          code: 'CSRF_ORIGIN_MISMATCH',
          error: '错误：同源请求来源校验未通过',
        },
        403,
      );
    }
  }

  const sessionToken = extractSessionToken(c.req.header('cookie'));
  if (sessionToken && c.env.IDENTITY) {
    const result = await verifySessionAccount(c.req.header('cookie'), c.env);
    if (!result.ok) {
      return c.json({ code: result.code, error: result.error }, result.status);
    }
    c.set('adminEmail', result.account.email.trim().toLowerCase());
    c.set('adminAuthMode', 'session');
    await next();
    c.res.headers.set('Cache-Control', 'private, no-store');
    return;
  }

  const assertion = c.req.header('cf-access-jwt-assertion')?.trim() ?? '';
  if (!assertion) {
    if (accessConfigured) {
      return c.json(
        {
          code: 'MISSING_ACCESS_TOKEN',
          error: '错误：未检测到管理员认证凭证，请通过 Cloudflare Access 登录',
        },
        401,
      );
    }
    return c.json(
      {
        code: 'UNAUTHENTICATED',
        error: '错误：请先登录管理后台',
      },
      401,
    );
  }

  if (!accessConfigured) {
    return c.json(
      {
        code: 'ACCESS_NOT_CONFIGURED',
        error: '错误：管理端认证未完成配置，已拒绝访问',
      },
      403,
    );
  }

  const jwtResult = await verifyAccessJwt(assertion, c.env);
  if (!jwtResult.ok) {
    return c.json({ code: jwtResult.code, error: jwtResult.error }, jwtResult.status);
  }

  c.set('adminEmail', jwtResult.email);
  c.set('adminAuthMode', 'access');
  await next();
  c.res.headers.set('Cache-Control', 'private, no-store');
};
