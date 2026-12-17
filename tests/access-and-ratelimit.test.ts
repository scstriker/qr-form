import { zipSync } from 'fflate';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SubmitPayload, WholeSubmissionAnswers } from '../shared/schema-types';
import {
  EVIDENCE_ZIP_FIELD_ID,
  FORM_TEMPLATE,
  MEDICAL_TEMPLATE_VERSION,
} from '../shared/template';
import { createApp } from '../worker/src/index';
import { clearJwksCache, requireAdminAccess } from '../worker/src/middleware/access';
import { createRateLimitMiddleware } from '../worker/src/middleware/rate-limit';
import type { Env } from '../worker/src/types';
import {
  createTestHarness,
  TEST_ACCESS_AUD,
  TEST_ADMIN_EMAIL,
  TEST_TEAM_DOMAIN,
  type TestHarnessContext,
} from './helpers/mock-cf-env';

function buildMinimalValidZipBytes(): Uint8Array {
  return zipSync({
    'readme.txt': new Uint8Array([65, 66, 67]),
  });
}

function buildValidMedicalSubmitPayload(fileId?: string): SubmitPayload {
  const answers: WholeSubmissionAnswers = {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise: '北京仪综医疗装备技术有限公司',
    contactName: '张工',
    phone: '13800138000',
    productName: '血管造影X射线机',
    productType: '短板产品',
    whole: {
      techItem: '双C形臂血管造影X射线机',
      indicator: '空间分辨率\n动态范围\n图像采集速率',
      intl: '德国西门子ARTIS icono biplane：\n空间分辨率5lp/mm',
      domestic: '联影医疗单C形臂uAngio 960：\n空间分辨率3.25lp/mm',
      goal2030: '空间分辨率≥4.2lp/mm',
      goal2035: '空间分辨率≥5.0lp/mm',
      evidence: '随压缩包提交备案与检测截图',
    },
    subforms: [],
  };

  return {
    answers,
    files: fileId ? [{ fileId, fieldId: EVIDENCE_ZIP_FIELD_ID }] : [],
    previousReceipt: null,
  };
}

function buildUnsignedAlgNoneJwt(claims: Record<string, unknown>): string {
  const toBase64Url = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
  return `${toBase64Url({ alg: 'none', typ: 'JWT' })}.${toBase64Url(claims)}.`;
}

describe('Contract 6: Zero-Bypass Cloudflare Access Auth, Same-Origin CSRF, Public Write-Only & RateLimit', () => {
  let harness: TestHarnessContext;
  const app = createApp();
  const defaultSlug = FORM_TEMPLATE.defaultSlug;

  beforeEach(async () => {
    clearJwksCache();
    harness = await createTestHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  it('fails closed (403) when Access env variables are missing, empty, or left as REPLACE_ placeholders (zero DEV_BYPASS)', async () => {
    const token = await harness.signAdminToken();
    const misconfiguredEnvs: Env[] = [
      { ...harness.env, CF_ACCESS_TEAM_DOMAIN: '' },
      { ...harness.env, CF_ACCESS_TEAM_DOMAIN: 'https://REPLACE_TEAM.cloudflareaccess.com' },
      { ...harness.env, CF_ACCESS_AUD: '' },
      { ...harness.env, CF_ACCESS_AUD: 'REPLACE_WITH_ACCESS_AUD_TAG' },
      { ...harness.env, ADMIN_EMAIL: '' },
      { ...harness.env, ADMIN_EMAIL: 'replace_admin@sensor-cloud.org' },
      {
        ...harness.env,
        CF_ACCESS_AUD: '',
        DEV_BYPASS: 'true',
        SKIP_AUTH: '1',
        NODE_ENV: 'development',
        ENVIRONMENT: 'dev',
      } as unknown as Env,
    ];

    for (const badEnv of misconfiguredEnvs) {
      const res = await app.fetch(
        new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
          headers: { 'Cf-Access-Jwt-Assertion': token },
        }),
        badEnv,
      );
      expect([403, 500]).toContain(res.status);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe('ACCESS_NOT_CONFIGURED');
    }
  });

  it('returns 401 when Cf-Access-Jwt-Assertion header is missing or blank', async () => {
    const missingRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview'),
      harness.env,
    );
    expect(missingRes.status).toBe(401);
    expect(((await missingRes.json()) as { code?: string }).code).toBe('MISSING_ACCESS_TOKEN');

    const blankRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/submissions', {
        headers: { 'Cf-Access-Jwt-Assertion': '   ' },
      }),
      harness.env,
    );
    expect(blankRes.status).toBe(401);
    expect(((await blankRes.json()) as { code?: string }).code).toBe('MISSING_ACCESS_TOKEN');
  });

  it('verifies RS256 signature, iss (trailing-slash & bare-domain normalization), aud, exp, and unique ADMIN_EMAIL', async () => {
    const validToken = await harness.signAdminToken({ email: 'ADMIN@sensor-cloud.org' });

    // 1. Trailing slash in CF_ACCESS_TEAM_DOMAIN -> 200
    const envWithTrailingSlash: Env = {
      ...harness.env,
      CF_ACCESS_TEAM_DOMAIN: `${TEST_TEAM_DOMAIN}/`,
    };
    const okRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': validToken },
      }),
      envWithTrailingSlash,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('private, no-store');

    // 2. Bare team hostname without https:// prefix -> 200
    const envWithBareDomain: Env = {
      ...harness.env,
      CF_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN.replace(/^https?:\/\//, ''),
    };
    const okBareRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': validToken },
      }),
      envWithBareDomain,
    );
    expect(okBareRes.status).toBe(200);

    // 3. Non-admin email -> 403
    const otherUserToken = await harness.signAdminToken({ email: 'colleague@sensor-cloud.org' });
    const resOther = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': otherUserToken },
      }),
      harness.env,
    );
    expect(resOther.status).toBe(403);
    expect(((await resOther.json()) as { code?: string }).code).toBe('FORBIDDEN_ADMIN_EMAIL');

    // 4. Service token without email claim -> 403
    const serviceToken = await harness.signAdminToken({ email: null });
    const resService = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': serviceToken },
      }),
      harness.env,
    );
    expect(resService.status).toBe(403);
    expect(((await resService.json()) as { code?: string }).code).toBe('FORBIDDEN_ADMIN_EMAIL');

    // 5. Wrong issuer (iss) -> rejected
    const wrongIssToken = await harness.signAdminToken({
      iss: 'https://rogue-team.cloudflareaccess.com',
    });
    const resWrongIss = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': wrongIssToken },
      }),
      harness.env,
    );
    expect([401, 403]).toContain(resWrongIss.status);
    expect(((await resWrongIss.json()) as { code?: string }).code).toBe('INVALID_ACCESS_TOKEN');

    // 6. Wrong audience (aud) -> rejected
    const wrongAudToken = await harness.signAdminToken({ aud: 'aud-other-application-tag' });
    const resWrongAud = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': wrongAudToken },
      }),
      harness.env,
    );
    expect([401, 403]).toContain(resWrongAud.status);
    expect(((await resWrongAud.json()) as { code?: string }).code).toBe('INVALID_ACCESS_TOKEN');

    // 7. Expired JWT -> rejected
    const expiredToken = await harness.signAdminToken({ expOffsetSec: -120 });
    const resExpired = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': expiredToken },
      }),
      harness.env,
    );
    expect([401, 403]).toContain(resExpired.status);
    expect(((await resExpired.json()) as { code?: string }).code).toBe('INVALID_ACCESS_TOKEN');

    // 8. Forged RSA signature & alg:none downgrade -> rejected
    const rogueToken = await harness.signAdminToken({ useRogueKey: true });
    const resRogue = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': rogueToken },
      }),
      harness.env,
    );
    expect([401, 403]).toContain(resRogue.status);
    expect(((await resRogue.json()) as { code?: string }).code).toBe('INVALID_ACCESS_TOKEN');

    const nowSec = Math.floor(Date.now() / 1000);
    const algNoneToken = buildUnsignedAlgNoneJwt({
      iss: TEST_TEAM_DOMAIN,
      aud: [TEST_ACCESS_AUD],
      email: TEST_ADMIN_EMAIL,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });
    const resAlgNone = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': algNoneToken },
      }),
      harness.env,
    );
    expect([401, 403]).toContain(resAlgNone.status);
    expect(((await resAlgNone.json()) as { code?: string }).code).toBe('INVALID_ACCESS_TOKEN');
  });

  it('blocks cross-origin or missing Origin on all mutating /admin/api/v1/* endpoints (PATCH /config, POST /submissions/status, POST /files/cleanup-orphans)', async () => {
    const validToken = await harness.signAdminToken();

    const mutatingTargets: Array<{
      label: string;
      path: string;
      method: 'PATCH' | 'POST';
      body?: string;
    }> = [
      {
        label: 'PATCH /config',
        path: '/admin/api/v1/config',
        method: 'PATCH',
        body: JSON.stringify({ notice: '请于 12 月 31 日前完成医疗装备材料报送' }),
      },
      {
        label: 'POST /submissions/status',
        path: '/admin/api/v1/submissions/status',
        method: 'POST',
        body: JSON.stringify({ seqs: [1], status: 'deleted' }),
      },
      {
        label: 'POST /files/cleanup-orphans',
        path: '/admin/api/v1/files/cleanup-orphans',
        method: 'POST',
      },
    ];

    for (const target of mutatingTargets) {
      const baseHeaders: Record<string, string> = {
        'Cf-Access-Jwt-Assertion': validToken,
      };
      if (target.body !== undefined) {
        baseHeaders['Content-Type'] = 'application/json';
      }

      // 1. Cross-origin Origin -> 403
      const evilRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org${target.path}`, {
          method: target.method,
          headers: {
            ...baseHeaders,
            Origin: 'https://evil.example',
          },
          body: target.body,
        }),
        harness.env,
      );
      expect(evilRes.status, `${target.label} should block cross-origin`).toBe(403);
      expect(((await evilRes.json()) as { code?: string }).code).toBe('CSRF_ORIGIN_MISMATCH');

      // 2. Missing Origin header -> 403
      const missingOriginRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org${target.path}`, {
          method: target.method,
          headers: baseHeaders,
          body: target.body,
        }),
        harness.env,
      );
      expect(missingOriginRes.status, `${target.label} should block missing Origin`).toBe(403);
      expect(((await missingOriginRes.json()) as { code?: string }).code).toBe(
        'CSRF_ORIGIN_MISMATCH',
      );

      // 3. Opaque "null" Origin -> 403
      const nullOriginRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org${target.path}`, {
          method: target.method,
          headers: {
            ...baseHeaders,
            Origin: 'null',
          },
          body: target.body,
        }),
        harness.env,
      );
      expect(nullOriginRes.status, `${target.label} should block Origin: null`).toBe(403);

      // 4. Same-origin Origin -> 200
      const sameOriginRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org${target.path}`, {
          method: target.method,
          headers: {
            ...baseHeaders,
            Origin: 'https://form.sensor-cloud.org',
          },
          body: target.body,
        }),
        harness.env,
      );
      expect(sameOriginRes.status, `${target.label} should allow same-origin`).toBe(200);
    }
  });

  it('strictly returns 404 JSON on public /api/v1/files/:id (zero public file-read endpoints)', async () => {
    const zipBytes = buildMinimalValidZipBytes();
    const uploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'X-Form-Slug': defaultSlug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': 'proof.zip',
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBytes.byteLength),
        },
        body: zipBytes,
      }),
      harness.env,
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { fileId: string };
    expect(uploaded.fileId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    // Public GET /api/v1/files/:id and ?download=1 must strictly return 404 JSON (never SPA HTML or file bytes)
    for (const suffix of ['', '?download=1']) {
      const pubGetRes = await app.fetch(
        new Request(`https://form.sensor-cloud.org/api/v1/files/${uploaded.fileId}${suffix}`),
        harness.env,
      );
      expect(pubGetRes.status).toBe(404);
      expect(pubGetRes.headers.get('Content-Type') ?? '').toContain('application/json');
      const pubBody = (await pubGetRes.json()) as { code?: string };
      expect(pubBody.code).toBe('API_NOT_FOUND');
    }

    // Admin download requires valid Access JWT and streams exact ZIP bytes when authenticated
    const unauthAdminFileRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/admin/api/v1/files/${uploaded.fileId}?download=1`),
      harness.env,
    );
    expect(unauthAdminFileRes.status).toBe(401);

    const validToken = await harness.signAdminToken();
    const authAdminFileRes = await app.fetch(
      new Request(
        `https://form.sensor-cloud.org/admin/api/v1/files/${uploaded.fileId}?download=1`,
        {
          headers: { 'Cf-Access-Jwt-Assertion': validToken },
        },
      ),
      harness.env,
    );
    expect(authAdminFileRes.status).toBe(200);
    const downloadedBytes = new Uint8Array(await authAdminFileRes.arrayBuffer());
    expect(Buffer.compare(downloadedBytes, zipBytes)).toBe(0);
  });

  it('enforces UPLOAD_LIMIT and SUBMIT_LIMIT returning 429 with valid minimal ZIP & medical equipment submission payloads', async () => {
    // 1. Direct unit check on createRateLimitMiddleware + requireAdminAccess composition
    const observedKeys: string[] = [];
    const probeApp = new Hono<{ Bindings: Env }>();
    probeApp.post('/upload-probe', createRateLimitMiddleware('UPLOAD_LIMIT'), (c) =>
      c.json({ ok: true }, 201),
    );
    probeApp.post('/submit-probe', createRateLimitMiddleware('SUBMIT_LIMIT'), (c) =>
      c.json({ ok: true }, 201),
    );
    probeApp.get('/admin-probe', requireAdminAccess, (c) => c.json({ ok: true }, 200));

    const customLimiterEnv: Env = {
      ...harness.env,
      UPLOAD_LIMIT: {
        async limit({ key }) {
          observedKeys.push(key);
          return { success: false };
        },
      },
    };
    const probeRes = await probeApp.fetch(
      new Request('https://form.sensor-cloud.org/upload-probe', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.88' },
      }),
      customLimiterEnv,
    );
    expect(probeRes.status).toBe(429);
    expect(probeRes.headers.get('Retry-After')).toBe('60');
    expect(observedKeys).toEqual(['UPLOAD_LIMIT:203.0.113.88']);

    // 2. End-to-end UPLOAD_LIMIT (429) on POST /api/v1/files with valid minimal ZIP stream
    const zipBytes = buildMinimalValidZipBytes();
    harness.setUploadAllowed(false);

    const blockedUploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.12',
          'X-Form-Slug': defaultSlug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': 'proof.zip',
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBytes.byteLength),
        },
        body: zipBytes,
      }),
      harness.env,
    );
    expect(blockedUploadRes.status).toBe(429);
    expect(blockedUploadRes.headers.get('Retry-After')).toBe('60');
    expect(((await blockedUploadRes.json()) as { code?: string }).code).toBe('RATE_LIMITED');
    expect(harness.r2.store.size).toBe(0);

    // 3. End-to-end SUBMIT_LIMIT (429) on POST /api/v1/form/:slug/submit with valid medical answers
    const medicalPayload = buildValidMedicalSubmitPayload();
    const idempotencyKey = '44444444-4444-4444-8444-444444444444';
    harness.setSubmitAllowed(false);

    const blockedSubmitRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${defaultSlug}/submit`, {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.12',
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(medicalPayload),
      }),
      harness.env,
    );
    expect(blockedSubmitRes.status).toBe(429);
    expect(blockedSubmitRes.headers.get('Retry-After')).toBe('60');
    expect(((await blockedSubmitRes.json()) as { code?: string }).code).toBe('RATE_LIMITED');

    const countAfterBlocked = await harness.d1
      .prepare('SELECT COUNT(*) AS cnt FROM submissions')
      .first<{ cnt: number }>('cnt');
    expect(Number(countAfterBlocked ?? 0)).toBe(0);

    // 4. Restore rate limits -> exact same minimal ZIP upload & medical submission succeed (201)
    harness.setUploadAllowed(true);
    harness.setSubmitAllowed(true);

    const allowedUploadRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.12',
          'X-Form-Slug': defaultSlug,
          'X-Field-Id': EVIDENCE_ZIP_FIELD_ID,
          'X-File-Name': 'proof.zip',
          'Content-Type': 'application/zip',
          'Content-Length': String(zipBytes.byteLength),
        },
        body: zipBytes,
      }),
      harness.env,
    );
    expect(allowedUploadRes.status).toBe(201);
    const uploadedRef = (await allowedUploadRes.json()) as { fileId: string };

    const allowedSubmitRes = await app.fetch(
      new Request(`https://form.sensor-cloud.org/api/v1/form/${defaultSlug}/submit`, {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.12',
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(buildValidMedicalSubmitPayload(uploadedRef.fileId)),
      }),
      harness.env,
    );
    expect(allowedSubmitRes.status).toBe(201);
    const submitReceipt = (await allowedSubmitRes.json()) as { seq: number; receipt: string };
    expect(submitReceipt.seq).toBe(1);
    expect(submitReceipt.receipt.length).toBeGreaterThan(0);
  });
});
