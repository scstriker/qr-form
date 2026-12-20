import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVIDENCE_ZIP_FIELD_ID, FORM_TEMPLATE } from '../shared/template';
import { createApp } from '../worker/src/index';
import { clearJwksCache } from '../worker/src/middleware/access';
import type {
  Env,
  IdentityAccount,
  IdentityDirectoryService,
} from '../worker/src/types';
import {
  createTestHarness,
  TEST_ADMIN_EMAIL,
  type TestHarnessContext,
} from './helpers/mock-cf-env';

const TEST_ADMIN_USERNAME = 'itei_admin';
const TEST_ADMIN_PASS = 'TestPass123!';
const TEST_MEMBER_EMAIL = 'member@sensor-cloud.org';
const TEST_MEMBER_USERNAME = 'itei_member';
const TEST_MEMBER_PASS = 'MemberPass456!';

interface MockIdentityState {
  accounts: Map<string, IdentityAccount & { password: string }>;
  sessions: Map<string, string>; // token -> email
  lastSessionCookieArg: string | null;
  signInCalls: Array<{ url: string; origin: string | null; ip: string | null; body: unknown }>;
  signOutCalls: Array<{ url: string; origin: string | null; cookie: string | null }>;
  failSignOut: boolean;
}

function createMockIdentity(prefix = 'better-auth') {
  const state: MockIdentityState = {
    accounts: new Map([
      [
        TEST_ADMIN_EMAIL.toLowerCase(),
        {
          id: 'acct-admin-1',
          username: TEST_ADMIN_USERNAME,
          email: TEST_ADMIN_EMAIL,
          role: 'admin',
          active: true,
          password: TEST_ADMIN_PASS,
        },
      ],
      [
        TEST_MEMBER_EMAIL.toLowerCase(),
        {
          id: 'acct-member-1',
          username: TEST_MEMBER_USERNAME,
          email: TEST_MEMBER_EMAIL,
          role: 'member',
          active: true,
          password: TEST_MEMBER_PASS,
        },
      ],
    ]),
    sessions: new Map(),
    lastSessionCookieArg: null,
    signInCalls: [],
    signOutCalls: [],
    failSignOut: false,
  };

  let tokenSeq = 1;

  const parseTokenFromCookie = (cookie: string): string | null => {
    for (const part of cookie.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (
        name === `__Secure-${prefix}.session_token` ||
        name === `${prefix}.session_token`
      ) {
        return val;
      }
    }
    return null;
  };

  const identity: IdentityDirectoryService = {
    async getAccountBySession(cookie: string) {
      state.lastSessionCookieArg = cookie;
      const token = parseTokenFromCookie(cookie);
      if (!token) return null;
      const email = state.sessions.get(token);
      if (!email) return null;
      const acct = state.accounts.get(email.toLowerCase());
      if (!acct) return null;
      const { password: _password, ...publicAcct } = acct;
      return { ...publicAcct };
    },
    async getAccountByEmail(email: string) {
      const acct = state.accounts.get(email.trim().toLowerCase());
      if (!acct) return null;
      const { password: _password, ...publicAcct } = acct;
      return { ...publicAcct };
    },
  };

  const authService = {
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname === '/api/auth/sign-in/username' && req.method === 'POST') {
        const body = (await req.json()) as { username?: string; password?: string };
        state.signInCalls.push({
          url: req.url,
          origin: req.headers.get('origin'),
          ip: req.headers.get('cf-connecting-ip'),
          body,
        });
        const match = Array.from(state.accounts.values()).find(
          (a) => a.username === body.username && a.password === body.password,
        );
        if (!match) {
          return new Response(JSON.stringify({ code: 'INVALID_CREDENTIALS' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const token = `tok-${tokenSeq++}`;
        state.sessions.set(token, match.email.toLowerCase());
        const headers = new Headers({ 'Content-Type': 'application/json' });
        const domain = prefix === 'iteinav' ? '; Domain=.sensor-cloud.org' : '';
        headers.append('Set-Cookie', `__Secure-${prefix}.session_token=${token}; HttpOnly; Secure; SameSite=Lax; Path=/${domain}`);
        if (prefix === 'iteinav') {
          headers.append('Set-Cookie', '__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
        }
        return new Response(JSON.stringify({ token, user: { id: match.id } }), { headers });
      }

      if (url.pathname === '/api/auth/sign-out' && req.method === 'POST') {
        state.signOutCalls.push({
          url: req.url,
          origin: req.headers.get('origin'),
          cookie: req.headers.get('cookie'),
        });
        if (state.failSignOut) {
          throw new Error('Upstream sign-out unreachable');
        }
        const token = parseTokenFromCookie(req.headers.get('cookie') ?? '');
        if (token) {
          state.sessions.delete(token);
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    },
  };

  return { state, identity, authService };
}

function extractSetCookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return (setCookie ?? '').split(';')[0]!.trim();
}

describe('Batch 5 Backend: ITEINav Shared Account System (Service Bindings + Admin Allowlist)', () => {
  let harness: TestHarnessContext;
  let mockId: ReturnType<typeof createMockIdentity>;
  let env: Env;
  const app = createApp();

  beforeEach(async () => {
    clearJwksCache();
    harness = await createTestHarness();
    mockId = createMockIdentity();
    env = {
      ...harness.env,
      IDENTITY: mockId.identity,
      AUTH_SERVICE: mockId.authService,
      LOGIN_LIMIT: {
        async limit() {
          return { success: true };
        },
      },
    };
  });

  afterEach(() => {
    harness.cleanup();
  });

  it('accepts each exact Access email, including an Access-only admin, and rejects non-members', async () => {
    const admins = ['external@example.org', TEST_ADMIN_EMAIL, TEST_MEMBER_EMAIL];
    env.ADMIN_EMAIL = admins.join(', ').toUpperCase();
    const overview = async (email: string) => app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': await harness.signAdminToken({ email }) },
      }), env,
    );
    for (const email of admins) {
      const result = await overview(email);
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ adminEmail: email, authMode: 'access' });
    }
    expect((await overview('x' + TEST_MEMBER_EMAIL)).status).toBe(403);
    expect((await overview('external@example.org.invalid')).status).toBe(403);
    env.ADMIN_EMAIL = 'external@example.org, *';
    expect((await overview('external@example.org')).status).toBe(403);
  });

  it('handles the new ITEINav cookie and legacy deletion through login, overview and logout', async () => {
    const nav = createMockIdentity('iteinav');
    const bindings = { ...env, IDENTITY: nav.identity, AUTH_SERVICE: nav.authService };
    const origin = 'https://form.sensor-cloud.org';
    const api = origin + '/api/manage/v1';
    const login = await app.fetch(new Request(api + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
    }), bindings);
    expect(login.status).toBe(200);
    const header = login.headers.get('Set-Cookie');
    expect(header).not.toMatch(/Domain=|session_token/i);
    const cookie = extractSetCookiePair(header);
    expect(cookie).toBe('__Secure-iteiform_session=tok-1');
    const overview = (value: string) => app.fetch(new Request(api + '/overview', {
      headers: { Cookie: value },
    }), bindings);
    expect((await overview('__Secure-iteinav.session_token=tok-1')).status).toBe(401);
    const result = await overview(cookie);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ adminEmail: TEST_ADMIN_EMAIL, authMode: 'session' });
    const logout = await app.fetch(new Request(api + '/auth/logout', {
      method: 'POST', headers: { Origin: origin, Cookie: cookie },
    }), bindings);
    expect(logout.status).toBe(200);
    expect(nav.state.sessions.size).toBe(0);
    expect((await overview(cookie)).status).toBe(401);
  });

  it.each([
    [200, 502, 'IDENTITY_SESSION_FAILED'],
    [503, 502, 'IDENTITY_SESSION_FAILED'],
    [429, 429, 'RATE_LIMITED'],
  ] as const)('distinguishes upstream %i without a session from bad credentials', async (status, expected, code) => {
    const origin = 'https://form.sensor-cloud.org';
    const result = await app.fetch(new Request(origin + '/api/manage/v1/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
    }), { ...env, AUTH_SERVICE: { async fetch() { return new Response(null, { status }); } } });
    expect(result.status).toBe(expected);
    expect(await result.json()).toMatchObject({ code });
    expect(result.headers.get('Set-Cookie')).toBeNull();
  });

  it('checks membership both at password login and on every session request', async () => {
    const origin = 'https://form.sensor-cloud.org';
    env.ADMIN_EMAIL = [TEST_ADMIN_EMAIL, 'external@example.org', TEST_MEMBER_EMAIL].join(',');
    const login = await app.fetch(new Request(origin + '/api/manage/v1/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: TEST_MEMBER_EMAIL, password: TEST_MEMBER_PASS }),
    }), env);
    expect(login.status).toBe(200);
    const cookie = extractSetCookiePair(login.headers.get('Set-Cookie'));
    const get = (path: string) => app.fetch(new Request(origin + '/api/manage/v1/' + path, {
      headers: { Cookie: cookie },
    }), env);
    expect((await get('auth/session')).status).toBe(200);
    expect(await (await get('overview')).json()).toMatchObject({
      adminEmail: TEST_MEMBER_EMAIL, authMode: 'session',
    });
    env.ADMIN_EMAIL = TEST_ADMIN_EMAIL + ',external@example.org';
    expect((await get('overview')).status).toBe(403);
    expect((await get('auth/session')).status).toBe(401);
  });

  it('isolates the two identities on every route and signs out only the selected one', async () => {
    const origin = 'https://form.sensor-cloud.org';
    env.ADMIN_EMAIL = [TEST_ADMIN_EMAIL, TEST_MEMBER_EMAIL].join(',');
    const access = '/admin/api/v1';
    const session = '/api/manage/v1';
    const jwt = { 'Cf-Access-Jwt-Assertion': await harness.signAdminToken({ email: TEST_ADMIN_EMAIL }) };
    mockId.state.sessions.set('member-session', TEST_MEMBER_EMAIL);
    const cookie = { Cookie: '__Secure-iteiform_session=member-session' };
    const both = { ...jwt, ...cookie };
    const get = (path: string, headers: HeadersInit) =>
      app.fetch(new Request(origin + path, { headers }), env);
    for (const path of ['/overview', '/auth/session', '/submissions', '/files/example']) {
      expect((await get(session + path, {})).status).toBe(401);
      expect((await get(session + path, jwt)).status).toBe(401);
      expect((await get(access + path, cookie)).status).toBe(401);
    }
    for (const [base, email, authMode] of [
      [access, TEST_ADMIN_EMAIL, 'access'], [session, TEST_MEMBER_EMAIL, 'session'],
    ] as const) {
      expect(await (await get(base + '/overview', both)).json()).toMatchObject({ adminEmail: email, authMode });
      expect(await (await get(base + '/auth/session', both)).json()).toMatchObject({ email, authMode });
    }
    const logout = (base: string) => app.fetch(new Request(origin + base + '/auth/logout', {
      method: 'POST', headers: { ...both, Origin: origin },
    }), env);
    expect(await (await logout(access)).json()).toEqual({ ok: true, logoutAccess: true });
    expect((await get(session + '/overview', both)).status).toBe(200);
    expect(await (await logout(session)).json()).toEqual({ ok: true });
    expect((await get(session + '/overview', both)).status).toBe(401);
    expect((await get(access + '/overview', both)).status).toBe(200);
  });

  it('requests Access sign-out even when the browser also holds a local session', async () => {
    const origin = 'https://form.sensor-cloud.org';
    const assertion = await harness.signAdminToken({ email: TEST_ADMIN_EMAIL });
    for (const cookie of ['', '__Secure-iteiform_session=expired']) {
      const response = await app.fetch(new Request(origin + '/admin/api/v1/auth/logout', {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Cf-Access-Jwt-Assertion': assertion },
      }), env);
      expect(await response.json()).toEqual({ ok: true, logoutAccess: true });
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(mockId.state.signOutCalls).toHaveLength(0);
    }
  });

  it('configures LOGIN_LIMIT and ITEINav service bindings in strict JSON wrangler.jsonc', () => {
    const raw = fs.readFileSync(path.resolve(__dirname, '../wrangler.jsonc'), 'utf8');
    const config = JSON.parse(raw) as {
      workers_dev: boolean;
      preview_urls: boolean;
      assets: { run_worker_first: string[] };
      d1_databases: Array<{ database_id: string }>;
      r2_buckets: Array<{ bucket_name: string }>;
      ratelimits: Array<{
        name: string;
        namespace_id: string;
        simple: { limit: number; period: number };
      }>;
      services: Array<{ binding: string; service: string; entrypoint?: string }>;
      triggers: { crons: string[] };
    };

    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.assets.run_worker_first).toEqual(['/api/*', '/admin/api/*']);
    expect(config.d1_databases[0]?.database_id).toBe('651f7582-27c4-45c2-b91d-02a9d9f5c6c8');
    expect(config.r2_buckets[0]?.bucket_name).toBe('itei-form-files');
    expect(config.triggers.crons).toEqual(['0 * * * *']);

    const loginLimit = config.ratelimits.find((r) => r.name === 'LOGIN_LIMIT');
    expect(loginLimit).toEqual({
      name: 'LOGIN_LIMIT',
      namespace_id: '7103',
      simple: { limit: 10, period: 60 },
    });

    expect(config.services).toEqual([
      {
        binding: 'IDENTITY',
        service: 'iteinav-identity',
        entrypoint: 'IdentityDirectory',
      },
      {
        binding: 'AUTH_SERVICE',
        service: 'iteinav-identity',
      },
    ]);
  });

  it('logs in the allowlisted admin via ITEINav service bindings and sets host-only cookie (HTTPS vs HTTP)', async () => {
    const loginRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
          'CF-Connecting-IP': '203.0.113.10',
        },
        body: JSON.stringify({
          email: TEST_ADMIN_EMAIL.toUpperCase(),
          password: TEST_ADMIN_PASS,
        }),
      }),
      env,
    );

    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get('Cache-Control')).toBe('private, no-store');
    const body = (await loginRes.json()) as Record<string, unknown>;
    expect(body).toEqual({
      authenticated: true,
      email: TEST_ADMIN_EMAIL,
      username: TEST_ADMIN_USERNAME,
      authMode: 'session',
    });

    const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('__Secure-iteiform_session=tok-1');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/api/manage;');
    expect(setCookie).toContain('Max-Age=28800');
    expect(setCookie).toContain('Secure');
    expect(setCookie).not.toMatch(/Domain=/i);

    expect(mockId.state.signInCalls).toHaveLength(1);
    expect(mockId.state.signInCalls[0]).toMatchObject({
      url: 'https://nav.sensor-cloud.org/api/auth/sign-in/username',
      origin: 'https://nav.sensor-cloud.org',
      ip: '203.0.113.10',
      body: { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASS },
    });

    // Local HTTP login uses non-__Secure cookie name without Secure attribute
    const httpLoginRes = await app.fetch(
      new Request('http://localhost:8787/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:8787',
        },
        body: JSON.stringify({
          email: TEST_ADMIN_EMAIL,
          password: TEST_ADMIN_PASS,
        }),
      }),
      env,
    );
    expect(httpLoginRes.status).toBe(200);
    const httpCookie = httpLoginRes.headers.get('Set-Cookie') ?? '';
    expect(httpCookie).toContain('iteiform_session=tok-2');
    expect(httpCookie).not.toContain('__Secure-iteiform_session');
    expect(httpCookie).not.toContain('Secure');
  });

  it('returns 401 INVALID_CREDENTIALS for wrong password, unknown email, inactive account, or missing username', async () => {
    // Wrong password
    const wrongPassRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: 'WrongPassword!' }),
      }),
      env,
    );
    expect(wrongPassRes.status).toBe(401);
    expect(await wrongPassRes.json()).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      error: '错误：管理员邮箱或密码不正确',
    });

    // Unknown email
    const unknownRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: 'nobody@sensor-cloud.org', password: TEST_ADMIN_PASS }),
      }),
      env,
    );
    expect(unknownRes.status).toBe(401);
    expect(((await unknownRes.json()) as { code: string }).code).toBe('INVALID_CREDENTIALS');

    // Account with username: null
    mockId.state.accounts.set('nouser@sensor-cloud.org', {
      id: 'acct-nouser',
      username: null,
      email: 'nouser@sensor-cloud.org',
      role: 'admin',
      active: true,
      password: TEST_ADMIN_PASS,
    });
    const noUsernameRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: 'nouser@sensor-cloud.org', password: TEST_ADMIN_PASS }),
      }),
      env,
    );
    expect(noUsernameRes.status).toBe(401);

    // Inactive/banned account
    mockId.state.accounts.get(TEST_ADMIN_EMAIL.toLowerCase())!.active = false;
    const inactiveRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
      }),
      env,
    );
    expect(inactiveRes.status).toBe(401);
  });

  it('returns 403 FORBIDDEN_ADMIN_EMAIL and revokes upstream session for other active ITEINav member', async () => {
    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({
          email: TEST_MEMBER_EMAIL,
          password: TEST_MEMBER_PASS,
        }),
      }),
      env,
    );

    expect(res.status).toBe(403);
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(await res.json()).toMatchObject({
      code: 'FORBIDDEN_ADMIN_EMAIL',
      error: '错误：当前账号无本系统管理后台权限',
    });

    // Upstream session must have been revoked via /api/auth/sign-out
    expect(mockId.state.signOutCalls).toHaveLength(1);
    expect(mockId.state.signOutCalls[0]?.cookie).toContain(
      '__Secure-better-auth.session_token=tok-1; better-auth.session_token=tok-1',
    );
    expect(mockId.state.sessions.size).toBe(0);
  });

  it('enforces LOGIN_LIMIT (429), CSRF Origin check (403), and missing auth bindings (403)', async () => {
    // Rate limited
    const limitedEnv: Env = {
      ...env,
      LOGIN_LIMIT: {
        async limit() {
          return { success: false };
        },
      },
    };
    const rateRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
      }),
      limitedEnv,
    );
    expect(rateRes.status).toBe(429);
    expect(rateRes.headers.get('Retry-After')).toBe('60');
    expect(((await rateRes.json()) as { code: string }).code).toBe('RATE_LIMITED');

    // Cross-origin CSRF
    const csrfRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
      }),
      env,
    );
    expect(csrfRes.status).toBe(403);
    expect(((await csrfRes.json()) as { code: string }).code).toBe('CSRF_ORIGIN_MISMATCH');

    // Missing AUTH_SERVICE
    const missingEnv: Env = { ...env, AUTH_SERVICE: undefined };
    const misconfigRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
      }),
      missingEnv,
    );
    expect(misconfigRes.status).toBe(403);
    expect(((await misconfigRes.json()) as { code: string }).code).toBe('ACCESS_NOT_CONFIGURED');
  });

  it('supports GET /session, protected API access, real-time ban (0s), file download via cookie, and POST /logout', async () => {
    // 1. Unauthenticated GET /session -> 401
    const unauthSessionRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/session'),
      env,
    );
    expect(unauthSessionRes.status).toBe(401);
    expect(await unauthSessionRes.json()).toMatchObject({
      authenticated: false,
      code: 'UNAUTHENTICATED',
      error: '错误：请先登录管理后台',
    });

    // 2. Upload a minimal valid ZIP so we can test cookie-authenticated download
    const zipBytes = zipSync({ 'proof.txt': new Uint8Array([72, 105]) });
    const uploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'X-Form-Slug': FORM_TEMPLATE.defaultSlug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': 'proof.zip',
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBytes.byteLength),
        },
        body: zipBytes,
      }),
      env,
    );
    expect(uploadRes.status).toBe(201);
    const { fileId } = (await uploadRes.json()) as { fileId: string };

    // 3. Login and extract session cookie
    const loginRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASS }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const cookiePair = extractSetCookiePair(loginRes.headers.get('Set-Cookie'));

    // 4. GET /session with cookie -> 200 and verifies forwarded cookie format
    const sessionRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/session', {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(sessionRes.status).toBe(200);
    expect(await sessionRes.json()).toEqual({
      authenticated: true,
      email: TEST_ADMIN_EMAIL,
      username: TEST_ADMIN_USERNAME,
      authMode: 'session',
    });
    expect(mockId.state.lastSessionCookieArg).toContain(
      '__Secure-better-auth.session_token=tok-1; better-auth.session_token=tok-1',
    );

    // 5. Protected GET /overview with cookie -> 200
    const overviewRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/overview', {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.headers.get('Cache-Control')).toBe('private, no-store');

    // 6. Protected file download via cookie -> 200 with exact bytes
    const dlRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/manage/v1/files/${fileId}?download=1`, {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(dlRes.status).toBe(200);
    expect(Buffer.compare(new Uint8Array(await dlRes.arrayBuffer()), zipBytes)).toBe(0);

    // 7. Mutating admin endpoint with session cookie requires same-origin Origin
    const csrfPatchRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/config', {
        method: 'PATCH',
        headers: {
          Cookie: cookiePair,
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ notice: 'blocked' }),
      }),
      env,
    );
    expect(csrfPatchRes.status).toBe(403);

    // 8. Real-time deactivation in ITEINav takes effect in 0s on both /session and /overview
    mockId.state.accounts.get(TEST_ADMIN_EMAIL.toLowerCase())!.active = false;

    const bannedSessionRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/session', {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(bannedSessionRes.status).toBe(401);

    const bannedOverviewRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/overview', {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(bannedOverviewRes.status).toBe(401);

    // Also blocks Access JWT when IDENTITY reports account inactive
    const accessToken = await harness.signAdminToken({ email: TEST_ADMIN_EMAIL });
    const bannedJwtRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': accessToken },
      }),
      env,
    );
    expect(bannedJwtRes.status).toBe(401);

    // Restore active for Access JWT check on /session
    mockId.state.accounts.get(TEST_ADMIN_EMAIL.toLowerCase())!.active = true;
    const accessSessionRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/auth/session', {
        headers: { 'Cf-Access-Jwt-Assertion': accessToken },
      }),
      env,
    );
    expect(accessSessionRes.status).toBe(200);
    expect(await accessSessionRes.json()).toEqual({
      authenticated: true,
      email: TEST_ADMIN_EMAIL,
      username: TEST_ADMIN_USERNAME,
      authMode: 'access',
    });

    // 9. Logout CSRF check -> 403
    const logoutCsrfRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/logout', {
        method: 'POST',
        headers: { Cookie: cookiePair, Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(logoutCsrfRes.status).toBe(403);

    // 10. Logout clears cookie and revokes upstream session (even if upstream throws)
    const logoutRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/logout', {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          Origin: 'https://form.sensor-cloud.org',
        },
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true });
    const clearedCookie = logoutRes.headers.get('Set-Cookie') ?? '';
    expect(clearedCookie).toContain('__Secure-iteiform_session=');
    expect(clearedCookie).toContain('Max-Age=0');
    expect(mockId.state.sessions.size).toBe(0);

    // Verify old cookie no longer authenticates
    const afterLogoutRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/session', {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(afterLogoutRes.status).toBe(401);

    // Best-effort sign-out resilience
    mockId.state.failSignOut = true;
    const resilientLogoutRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/manage/v1/auth/logout', {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          Origin: 'https://form.sensor-cloud.org',
        },
      }),
      env,
    );
    expect(resilientLogoutRes.status).toBe(200);
    expect(await resilientLogoutRes.json()).toEqual({ ok: true });
  });
});
