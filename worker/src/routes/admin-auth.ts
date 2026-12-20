import { Hono } from 'hono';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  extractBetterAuthTokenFromSetCookie,
  extractSessionToken,
  formatUpstreamCookie,
  isAccessJwtConfigured,
  isSameOriginRequest,
  parseAdminEmails,
  normalizeAuthOrigin,
  verifyAccessJwt,
  verifySessionAccount,
} from '../middleware/access';
import { createRateLimitMiddleware } from '../middleware/rate-limit';
import type { Env } from '../types';

async function revokeUpstreamSession(env: Env, origin: string, token: string): Promise<void> {
  if (!env.AUTH_SERVICE) {
    return;
  }
  try {
    await env.AUTH_SERVICE.fetch(
      new Request(`${origin}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: formatUpstreamCookie(token),
        },
      }),
    );
  } catch {
    // Best-effort revocation; local cookie clearing / error response proceeds regardless.
  }
}

export function createAdminAuthRoutes(mode: 'session' | 'access'): Hono<{ Bindings: Env }> {
  const auth = new Hono<{ Bindings: Env }>();

  auth.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
    c.res.headers.set('Cache-Control', 'private, no-store');
  });

  auth.get('/session', async (c) => {
    const cookieHeader = c.req.header('cookie');
    const sessionToken = extractSessionToken(cookieHeader);

    if (mode === 'session' && sessionToken && c.env.IDENTITY) {
      const result = await verifySessionAccount(cookieHeader, c.env);
      if (result.ok) {
        return c.json(
          {
            authenticated: true,
            email: result.account.email,
            username: result.account.username,
            authMode: 'session' as const,
          },
          200,
        );
      }
      return c.json(
        {
          authenticated: false,
          code: 'UNAUTHENTICATED',
          error: '错误：请先登录管理后台',
        },
        401,
      );
    }

    const assertion = c.req.header('cf-access-jwt-assertion')?.trim() ?? '';
    if (mode === 'access' && assertion && isAccessJwtConfigured(c.env)) {
      const jwtResult = await verifyAccessJwt(assertion, c.env);
      if (jwtResult.ok) {
        const account = c.env.IDENTITY
          ? await c.env.IDENTITY.getAccountByEmail(jwtResult.email)
          : null;
        return c.json(
          {
            authenticated: true,
            email: jwtResult.email,
            username: account?.username ?? null,
            authMode: 'access' as const,
          },
          200,
        );
      }
    }

    return c.json(
      {
        authenticated: false,
        code: 'UNAUTHENTICATED',
        error: '错误：请先登录管理后台',
      },
      401,
    );
  });

  auth.post('/login', createRateLimitMiddleware('LOGIN_LIMIT'), async (c) => {
    if (mode !== 'session') return c.json({ code: 'API_NOT_FOUND' }, 404);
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

    const admins = parseAdminEmails(c.env.ADMIN_EMAIL);
    if (!admins || !c.env.IDENTITY || !c.env.AUTH_SERVICE) {
      return c.json(
        {
          code: 'ACCESS_NOT_CONFIGURED',
          error: '错误：管理端认证未完成配置，已拒绝访问',
        },
        403,
      );
    }

    let email = '';
    let password = '';
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      email = typeof body?.email === 'string' ? body.email.trim() : '';
      password = typeof body?.password === 'string' ? body.password : '';
    } catch {
      return c.json(
        {
          code: 'INVALID_LOGIN_INPUT',
          error: '错误：请输入管理员邮箱和密码',
        },
        400,
      );
    }

    if (!email || !password) {
      return c.json(
        {
          code: 'INVALID_LOGIN_INPUT',
          error: '错误：请输入管理员邮箱和密码',
        },
        400,
      );
    }

    const account = await c.env.IDENTITY.getAccountByEmail(email);
    if (!account || !account.active || !account.username) {
      return c.json(
        {
          code: 'INVALID_CREDENTIALS',
          error: '错误：管理员邮箱或密码不正确',
        },
        401,
      );
    }

    const origin = normalizeAuthOrigin(c.env.ITEINAV_AUTH_ORIGIN);
    const clientIp =
      c.req.header('cf-connecting-ip')?.trim() ||
      c.req.header('x-real-ip')?.trim() ||
      'local-client';

    const upstreamRes = await c.env.AUTH_SERVICE.fetch(
      new Request(`${origin}/api/auth/sign-in/username`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          'CF-Connecting-IP': clientIp,
        },
        body: JSON.stringify({
          username: account.username,
          password,
        }),
      }),
    );

    if (upstreamRes.status === 429) {
      c.header('Retry-After', upstreamRes.headers.get('Retry-After') || '60');
      return c.json({ code: 'RATE_LIMITED', error: '错误：登录过于频繁，请稍后再试' }, 429);
    }
    if ([400, 401, 403].includes(upstreamRes.status)) {
      return c.json(
        {
          code: 'INVALID_CREDENTIALS',
          error: '错误：管理员邮箱或密码不正确',
        },
        401,
      );
    }

    const token = upstreamRes.ok ? extractBetterAuthTokenFromSetCookie(upstreamRes.headers) : null;
    if (!token) {
      return c.json(
        {
          code: 'IDENTITY_SESSION_FAILED',
          error: '错误：统一身份服务未能建立登录会话，请稍后重试',
        },
        502,
      );
    }

    if (!admins.has(account.email.trim().toLowerCase())) {
      await revokeUpstreamSession(c.env, origin, token);
      return c.json(
        {
          code: 'FORBIDDEN_ADMIN_EMAIL',
          error: '错误：当前账号无本系统管理后台权限',
        },
        403,
      );
    }

    c.header('Set-Cookie', buildSessionCookieHeader(c.req.url, token));
    return c.json(
      {
        authenticated: true,
        email: account.email,
        username: account.username,
        authMode: 'session' as const,
      },
      200,
    );
  });

  auth.post('/logout', async (c) => {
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

    if (mode === 'access') {
      return c.json({ ok: true, logoutAccess: true }, 200);
    }
    const token = extractSessionToken(c.req.header('cookie'));
    if (token && c.env.AUTH_SERVICE) {
      const origin = normalizeAuthOrigin(c.env.ITEINAV_AUTH_ORIGIN);
      await revokeUpstreamSession(c.env, origin, token);
    }

    c.header('Set-Cookie', buildClearSessionCookieHeader(c.req.url));
    // Expire the root-scoped cookie issued before the two login routes were separated.
    c.header('Set-Cookie', buildClearSessionCookieHeader(c.req.url, '/'), { append: true });
    return c.json({ ok: true }, 200);
  });

  return auth;
}
