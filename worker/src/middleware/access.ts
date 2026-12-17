import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { MiddlewareHandler } from 'hono';
import type { Env } from '../types';

export interface AccessJwtClaims extends JWTPayload {
  email?: string;
  type?: string;
  common_name?: string;
}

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

function isSameOriginRequest(originHeader: string | undefined, requestUrl: string): boolean {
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

/**
 * Contract 6: Single-Admin Cloudflare Access RS256 JWT + Same-Origin CSRF Middleware.
 * Strict fail-closed enforcement with zero environment-variable shortcuts.
 */
export const requireAdminAccess: MiddlewareHandler<{
  Bindings: Env;
  Variables: { adminEmail: string };
}> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store');

  const rawTeamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? '';
  const expectedAud = c.env.CF_ACCESS_AUD?.trim() ?? '';
  const expectedEmail = c.env.ADMIN_EMAIL?.trim().toLowerCase() ?? '';

  if (
    !rawTeamDomain ||
    !expectedAud ||
    !expectedEmail ||
    rawTeamDomain.includes('REPLACE_') ||
    expectedAud.includes('REPLACE_') ||
    expectedEmail.includes('replace_')
  ) {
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

  const assertion = c.req.header('cf-access-jwt-assertion')?.trim() ?? '';
  if (!assertion) {
    return c.json(
      {
        code: 'MISSING_ACCESS_TOKEN',
        error: '错误：未检测到管理员认证凭证，请通过 Cloudflare Access 登录',
      },
      401,
    );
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

    if (!tokenEmail || tokenEmail !== expectedEmail) {
      return c.json(
        {
          code: 'FORBIDDEN_ADMIN_EMAIL',
          error: '错误：当前登录邮箱无管理员访问权限',
        },
        403,
      );
    }

    c.set('adminEmail', tokenEmail);
    await next();
    c.res.headers.set('Cache-Control', 'private, no-store');
  } catch {
    return c.json(
      {
        code: 'INVALID_ACCESS_TOKEN',
        error: '错误：管理员认证凭证无效或已过期，请重新登录',
      },
      403,
    );
  }
};
