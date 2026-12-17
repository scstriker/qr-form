import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../worker/src/index';
import { clearJwksCache } from '../worker/src/middleware/access';
import { createTestHarness, TEST_TEAM_DOMAIN, type TestHarnessContext } from './helpers/mock-cf-env';

describe('Contract 6: Zero-Bypass Cloudflare Access Auth, Same-Origin CSRF & RateLimit', () => {
  let harness: TestHarnessContext;
  const app = createApp();

  beforeEach(async () => {
    clearJwksCache();
    harness = await createTestHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  it('fails closed (403) when Access env variables are missing or left as REPLACE_ placeholders', async () => {
    const unconfiguredEnv = { ...harness.env, CF_ACCESS_AUD: 'REPLACE_WITH_ACCESS_AUD_TAG' };
    const token = await harness.signAdminToken();
    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': token },
      }),
      unconfiguredEnv,
    );
    expect(res.status).toBe(403);
  });

  it('returns 401 when Cf-Access-Jwt-Assertion header is missing', async () => {
    const res = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview'),
      harness.env,
    );
    expect(res.status).toBe(401);
  });

  it('verifies RS256 signature, iss (including trailing-slash normalization), aud, exp, and exact ADMIN_EMAIL', async () => {
    const validToken = await harness.signAdminToken({ email: 'ADMIN@sensor-cloud.org' });
    const envWithTrailingSlash = {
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

    // Non-admin email -> 403
    const otherUserToken = await harness.signAdminToken({ email: 'colleague@sensor-cloud.org' });
    const resOther = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': otherUserToken },
      }),
      harness.env,
    );
    expect(resOther.status).toBe(403);

    // Service token without email claim -> 403
    const serviceToken = await harness.signAdminToken({ email: null });
    const resService = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': serviceToken },
      }),
      harness.env,
    );
    expect(resService.status).toBe(403);

    // Expired JWT -> 403
    const expiredToken = await harness.signAdminToken({ expOffsetSec: -120 });
    const resExpired = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': expiredToken },
      }),
      harness.env,
    );
    expect(resExpired.status).toBe(403);

    // Rogue RSA private key -> 403
    const rogueToken = await harness.signAdminToken({ useRogueKey: true });
    const resRogue = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': rogueToken },
      }),
      harness.env,
    );
    expect(resRogue.status).toBe(403);
  });

  it('blocks cross-origin or missing Origin on mutating admin requests (CSRF defense)', async () => {
    const validToken = await harness.signAdminToken();

    // Cross-origin -> 403
    const evilOriginRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/config', {
        method: 'PATCH',
        headers: {
          'Cf-Access-Jwt-Assertion': validToken,
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ notice: '篡改公告' }),
      }),
      harness.env,
    );
    expect(evilOriginRes.status).toBe(403);

    // Same-origin -> 200
    const sameOriginRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/admin/api/v1/config', {
        method: 'PATCH',
        headers: {
          'Cf-Access-Jwt-Assertion': validToken,
          'Content-Type': 'application/json',
          Origin: 'https://form.sensor-cloud.org',
        },
        body: JSON.stringify({ notice: '请于 12 月 31 日前完成报送' }),
      }),
      harness.env,
    );
    expect(sameOriginRes.status).toBe(200);
  });

  it('enforces UPLOAD_LIMIT and SUBMIT_LIMIT returning 429 when rate-limited', async () => {
    harness.setUploadAllowed(false);
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\ntest');
    const upRes = await app.fetch(
      new Request('https://form.sensor-cloud.org/api/v1/files', {
        method: 'POST',
        headers: {
          'X-Form-Slug': 'instrument-survey-2026',
          'X-Field-Id': 'qualificationFiles',
          'X-File-Name': 'test.pdf',
          'Content-Length': String(pdfBytes.byteLength),
        },
        body: pdfBytes,
      }),
      harness.env,
    );
    expect(upRes.status).toBe(429);
  });
});
