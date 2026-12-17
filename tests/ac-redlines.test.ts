import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORPHAN_TTL_SECONDS } from '../worker/src/routes/admin';

const REPO_ROOT = path.resolve(__dirname, '..');

function walkSourceFiles(relDir: string): string[] {
  const abs = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(path.join(relDir, entry.name)));
    } else if (/\.(ts|tsx|js|mjs|sql)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Adversarial Static Redline & Anti-Overengineering Audit (Medical Equipment Collection v2.1)', () => {
  it('verifies worker/ contains ZERO .formData(), ZERO .arrayBuffer(), ZERO SQL LIKE wildcards, and ZERO single-FK files.submission_seq', () => {
    const workerFiles = walkSourceFiles('worker');
    expect(workerFiles.length).toBeGreaterThan(0);

    for (const file of workerFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Forbidden .formData( in ${file}`).not.toContain('.formData(');
      expect(content, `Forbidden .arrayBuffer( in ${file}`).not.toContain('.arrayBuffer(');
      expect(content, `Forbidden LIKE '% in ${file}`).not.toContain("LIKE '%");
      expect(content, `Forbidden LIKE wildcard in ${file}`).not.toMatch(/\bLIKE\s+['"`]%/i);
      expect(content, `Forbidden files.submission_seq in ${file}`).not.toMatch(
        /\bfiles\.submission_seq\b/i,
      );
    }
  });

  it('verifies production source contains ZERO auth-bypass environment variable branches across worker/, src/, shared/, and wrangler.jsonc', () => {
    const bypassPattern = new RegExp(['DEV', 'BYPASS'].join('_'), 'i');
    const allFiles = [
      ...walkSourceFiles('worker'),
      ...walkSourceFiles('src'),
      ...walkSourceFiles('shared'),
      path.join(REPO_ROOT, 'wrangler.jsonc'),
    ];

    for (const file of allFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(bypassPattern.test(content), `Auth bypass token found in ${file}`).toBe(false);
    }
  });

  it('verifies migrations/0001_init.sql and migrations/0002_medical_equipment_upgrade.sql enforce M2M submission_files, <= 50MB limit, and upload lifecycle statuses', () => {
    const initSqlPath = path.join(REPO_ROOT, 'migrations/0001_init.sql');
    expect(fs.existsSync(initSqlPath)).toBe(true);
    const initSql = fs.readFileSync(initSqlPath, 'utf8');
    expect(initSql).toContain('CREATE TABLE IF NOT EXISTS submission_files');
    expect(initSql).not.toMatch(
      /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?files\s*\([^)]*submission_seq/is,
    );

    const upgradeSqlPath = path.join(
      REPO_ROOT,
      'migrations/0002_medical_equipment_upgrade.sql',
    );
    expect(fs.existsSync(upgradeSqlPath)).toBe(true);
    const upgradeSql = fs.readFileSync(upgradeSqlPath, 'utf8');
    expect(upgradeSql).toMatch(/size_bytes\s*<=\s*50000000/i);
    expect(upgradeSql).toMatch(
      /status[\s\S]*?\bIN\s*\(\s*'uploading'\s*,\s*'ready'\s*,\s*'deleting'\s*\)/i,
    );
    expect(upgradeSql).toMatch(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?submission_files\b/i);
    expect(upgradeSql).not.toMatch(
      /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?files(?:_v2)?\s*\([^)]*submission_seq/is,
    );
  });

  it('verifies wrangler.jsonc parses strictly with JSON.parse and configures locked-down domains, worker-first API prefixes, rate limits, and scheduled orphan cleanup cron', () => {
    const rawWrangler = fs.readFileSync(path.join(REPO_ROOT, 'wrangler.jsonc'), 'utf8');
    const wrangler = JSON.parse(rawWrangler) as Record<string, unknown>;

    expect(wrangler.workers_dev).toBe(false);
    expect(wrangler.preview_urls).toBe(false);

    const assets = wrangler.assets as { run_worker_first?: string[] } | undefined;
    expect(assets?.run_worker_first).toEqual(['/api/*', '/admin/api/*']);

    const ratelimits = wrangler.ratelimits as { name: string }[] | undefined;
    expect(Array.isArray(ratelimits)).toBe(true);
    const rateLimitNames = (ratelimits ?? []).map((r) => r.name);
    expect(rateLimitNames).toContain('UPLOAD_LIMIT');
    expect(rateLimitNames).toContain('SUBMIT_LIMIT');

    const triggers = wrangler.triggers as { crons?: string[] } | undefined;
    expect(Array.isArray(triggers?.crons)).toBe(true);
    expect((triggers?.crons ?? []).length).toBeGreaterThan(0);
    for (const cron of triggers?.crons ?? []) {
      expect(typeof cron).toBe('string');
      expect(cron.trim().length).toBeGreaterThan(0);
    }
  });

  it('verifies ZERO local draft caching in src/fill/: legacy storage.ts & DualFileUpload.tsx are removed and no file writes to localStorage/sessionStorage', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/fill/storage.ts'))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, 'src/fill/DualFileUpload.tsx'))).toBe(false);

    const fillFiles = walkSourceFiles('src/fill');
    expect(fillFiles.length).toBeGreaterThan(0);

    let foundPurgeLegacyFillCaches = false;
    for (const file of fillFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Forbidden localStorage.setItem in ${file}`).not.toMatch(
        /\blocalStorage\s*(?:\?\.)?\s*setItem\b/,
      );
      expect(content, `Forbidden sessionStorage.setItem in ${file}`).not.toMatch(
        /\bsessionStorage\s*(?:\?\.)?\s*setItem\b/,
      );
      expect(content, `Forbidden storage .setItem( in ${file}`).not.toContain('.setItem(');

      if (content.includes('export function purgeLegacyFillCaches')) {
        foundPurgeLegacyFillCaches = true;
        expect(content).toContain('.removeItem(');
      }
    }

    expect(foundPurgeLegacyFillCaches).toBe(true);
  });

  it('verifies admin immutability, 24h (86,400s) orphan cleanup TTL, zero stale 48h admin UI copy, and anti-overengineering dependency redlines', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(allDeps.some((d) => d.startsWith('@formily/'))).toBe(false);
    expect(allDeps.includes('pdfjs-dist')).toBe(false);

    const adminSource = fs.readFileSync(
      path.join(REPO_ROOT, 'worker/src/routes/admin.ts'),
      'utf8',
    );
    expect(adminSource).not.toMatch(/UPDATE\s+submissions\s+SET\s+[^;]*answers_json/i);
    expect(adminSource).not.toMatch(/INSERT\s+INTO\s+submissions\b/i);
    expect(ORPHAN_TTL_SECONDS).toBe(86_400);

    const adminUiFiles = walkSourceFiles('src/admin');
    expect(adminUiFiles.length).toBeGreaterThan(0);
    for (const file of adminUiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Stale "48 小时" copy in ${file}`).not.toMatch(/48\s*小时/);
      expect(content, `Stale "48h" copy in ${file}`).not.toMatch(/\b48\s*h\b/i);
    }
  });
});
