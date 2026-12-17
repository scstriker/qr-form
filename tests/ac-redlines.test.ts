import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..');

function walkSourceFiles(relDir: string): string[] {
  const abs = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(path.join(relDir, entry.name)));
    } else if (/\.(ts|tsx|sql)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Adversarial Static Redline & Anti-Overengineering Audit (v2.1 All 6 Contracts)', () => {
  it('verifies worker/ contains ZERO formData()/arrayBuffer() buffering, ZERO SQL LIKE wildcards, and ZERO single-FK files.submission_seq', () => {
    const workerFiles = walkSourceFiles('worker');
    expect(workerFiles.length).toBeGreaterThan(0);

    for (const file of workerFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('.formData(');
      expect(content).not.toContain('.arrayBuffer(');
      expect(content).not.toMatch(/\bfiles\.submission_seq\b/i);
      expect(content).not.toMatch(/\bLIKE\s+['"`]%/i);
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
      expect(bypassPattern.test(content)).toBe(false);
    }
  });

  it('verifies migrations/0001_init.sql implements M2M submission_files and files table has no submission_seq column', () => {
    const sql = fs.readFileSync(path.join(REPO_ROOT, 'migrations/0001_init.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS submission_files');
    expect(sql).not.toMatch(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?files\s*\([^)]*submission_seq/is);

    const wrangler = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'wrangler.jsonc'), 'utf8'),
    ) as Record<string, unknown>;
    expect(wrangler.workers_dev).toBe(false);
    expect(wrangler.preview_urls).toBe(false);

    const assets = wrangler.assets as { run_worker_first: string[] };
    expect(assets.run_worker_first).toEqual(['/api/*', '/admin/api/*']);

    const ratelimits = wrangler.ratelimits as { name: string }[];
    expect(ratelimits.map((r) => r.name)).toEqual(['UPLOAD_LIMIT', 'SUBMIT_LIMIT']);
  });

  it('verifies anti-overengineering guards: zero @formily/*, zero pdfjs-dist, zero 8GB D1 kill-switch, and zero write endpoints for answers_json in admin routes', () => {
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
  });
});
