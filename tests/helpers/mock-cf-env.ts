import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import type {
  AppD1Database,
  AppD1ExecResult,
  AppD1Meta,
  AppD1PreparedStatement,
  AppD1Result,
  AppR2Bucket,
  AppR2GetOptions,
  AppR2HTTPMetadata,
  AppR2Object,
  AppR2ObjectBody,
  AppR2PutOptions,
  AppR2PutValue,
  AppR2Range,
  Env,
  RateLimitBinding,
} from '../../worker/src/types';

type JoseSigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

export const TEST_TEAM_DOMAIN = 'https://itei-test.cloudflareaccess.com';
export const TEST_ACCESS_AUD = 'aud-itei-form-2026-prod-tag';
export const TEST_ADMIN_EMAIL = 'admin@sensor-cloud.org';

interface MigrationEntry {
  filename: string;
  sql: string;
}

const helperDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(helperDir, '../../migrations');

function loadOrderedMigrations(): MigrationEntry[] {
  const filenames = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (filenames.length === 0) {
    throw new Error(`No migration .sql files found in ${migrationsDir}`);
  }

  return filenames.map((filename) => ({
    filename,
    sql: fs.readFileSync(path.join(migrationsDir, filename), 'utf8'),
  }));
}

const cachedOrderedMigrations: readonly MigrationEntry[] = loadOrderedMigrations();

interface NormalizedSqlQuery {
  normalizedSql: string;
  paramIndices: number[];
}

export function normalizeSqliteParameters(sql: string): NormalizedSqlQuery {
  const paramIndices: number[] = [];
  let out = '';
  let highestAssigned = 0;
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (sql[i] === quote) {
          if (i + 1 < len && sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += sql.slice(start, i);
      continue;
    }
    if (ch === '-' && i + 1 < len && sql[i + 1] === '-') {
      const start = i;
      i += 2;
      while (i < len && sql[i] !== '\n') i += 1;
      out += sql.slice(start, i);
      continue;
    }
    if (ch === '/' && i + 1 < len && sql[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < len && !(sql[i] === '*' && i + 1 < len && sql[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
      out += sql.slice(start, i);
      continue;
    }
    if (ch === '?') {
      i += 1;
      const numStart = i;
      while (i < len && sql.charCodeAt(i) >= 48 && sql.charCodeAt(i) <= 57) {
        i += 1;
      }
      let paramIndex: number;
      if (i > numStart) {
        paramIndex = Number.parseInt(sql.slice(numStart, i), 10);
        if (paramIndex > highestAssigned) highestAssigned = paramIndex;
      } else {
        highestAssigned += 1;
        paramIndex = highestAssigned;
      }
      if (paramIndex > 100) {
        throw new Error('D1_ERROR: too many SQL variables (exceeds Cloudflare D1 100 parameter limit)');
      }
      out += '?';
      paramIndices.push(paramIndex);
      continue;
    }
    out += ch;
    i += 1;
  }

  return { normalizedSql: out, paramIndices };
}

class SqliteD1PreparedStatement implements AppD1PreparedStatement {
  constructor(
    private readonly dbAdapter: SqliteD1Database,
    private readonly rawSql: string,
    private readonly parsed: NormalizedSqlQuery = normalizeSqliteParameters(rawSql),
    private readonly boundValues: readonly unknown[] = [],
  ) {}

  bind(...values: unknown[]): AppD1PreparedStatement {
    if (values.length > 100) {
      throw new Error('D1_ERROR: too many SQL variables (exceeds Cloudflare D1 100 parameter limit)');
    }
    const normalized = values.map((v) => {
      if (v === undefined) {
        throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported");
      }
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v;
    });
    return new SqliteD1PreparedStatement(this.dbAdapter, this.rawSql, this.parsed, normalized);
  }

  private expandParams(): unknown[] {
    return this.parsed.paramIndices.map((idx) => {
      if (idx > this.boundValues.length) {
        throw new Error(`D1_ERROR: Missing bind parameter ?${idx}`);
      }
      return this.boundValues[idx - 1];
    });
  }

  executeSync<T = Record<string, unknown>>(): AppD1Result<T> {
    const start = performance.now();
    const stmt = this.dbAdapter.sqlite.prepare(this.parsed.normalizedSql);
    const params = this.expandParams();

    if (stmt.reader) {
      const rows = stmt.all(...params) as T[];
      const meta: AppD1Meta & Record<string, unknown> = {
        duration: performance.now() - start,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      };
      return { success: true, meta, results: rows };
    }

    const info = stmt.run(...params);
    const meta: AppD1Meta & Record<string, unknown> = {
      duration: performance.now() - start,
      size_after: 0,
      rows_read: 0,
      rows_written: info.changes,
      last_row_id: Number(info.lastInsertRowid),
      changed_db: info.changes > 0,
      changes: info.changes,
    };
    return { success: true, meta, results: [] };
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.dbAdapter.sqlite.prepare(this.parsed.normalizedSql);
    const params = this.expandParams();
    if (!stmt.reader) {
      stmt.run(...params);
      return null;
    }
    const row = stmt.get(...params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] ?? null) as T | null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<AppD1Result<T>> {
    return this.executeSync<T>();
  }

  async run<T = Record<string, unknown>>(): Promise<AppD1Result<T>> {
    return this.executeSync<T>();
  }
}

export class SqliteD1Database implements AppD1Database {
  readonly sqlite: Database.Database;

  constructor(migrationSql?: string | readonly string[]) {
    this.sqlite = new Database(':memory:');
    this.sqlite.pragma('foreign_keys = ON');

    const scripts =
      migrationSql === undefined
        ? cachedOrderedMigrations.map((entry) => entry.sql)
        : typeof migrationSql === 'string'
          ? [migrationSql]
          : migrationSql;

    for (const script of scripts) {
      this.sqlite.exec(script);
      this.sqlite.pragma('foreign_keys = ON');
    }
  }

  prepare(query: string): AppD1PreparedStatement {
    return new SqliteD1PreparedStatement(this, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: AppD1PreparedStatement[],
  ): Promise<AppD1Result<T>[]> {
    const tx = this.sqlite.transaction((stmts: AppD1PreparedStatement[]) =>
      stmts.map((s) => (s as SqliteD1PreparedStatement).executeSync<T>()),
    );
    return tx(statements);
  }

  async exec(query: string): Promise<AppD1ExecResult> {
    const start = performance.now();
    this.sqlite.exec(query);
    return { count: 1, duration: performance.now() - start };
  }

  close(): void {
    this.sqlite.close();
  }
}

export function createUpgradedLegacyTestDatabase(
  seedBeforeV2?: (db: SqliteD1Database) => void,
): SqliteD1Database {
  const v1Migration = cachedOrderedMigrations.find((m) => m.filename === '0001_init.sql');
  if (!v1Migration) {
    throw new Error('Missing baseline migration migrations/0001_init.sql');
  }

  const upgradeMigrations = cachedOrderedMigrations.filter(
    (m) => m.filename > '0001_init.sql',
  );
  if (upgradeMigrations.length === 0) {
    throw new Error(
      'Missing incremental upgrade migration (expected migrations/0002_medical_equipment_upgrade.sql)',
    );
  }

  const db = new SqliteD1Database(v1Migration.sql);
  db.sqlite.pragma('foreign_keys = ON');

  if (seedBeforeV2) {
    seedBeforeV2(db);
  }

  db.sqlite.pragma('foreign_keys = ON');
  for (const migration of upgradeMigrations) {
    db.sqlite.exec(migration.sql);
    db.sqlite.pragma('foreign_keys = ON');
  }

  return db;
}

interface StoredR2Entry {
  key: string;
  bytes: Uint8Array;
  uploaded: Date;
  httpMetadata?: AppR2HTTPMetadata;
}

async function readToUint8Array(value: AppR2PutValue): Promise<Uint8Array> {
  if (value === null) return new Uint8Array(0);
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  }
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());

  const reader = value.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if (chunk) {
        chunks.push(chunk.slice());
        total += chunk.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function sliceBytesByRange(bytes: Uint8Array, range?: AppR2Range): Uint8Array {
  if (!range) {
    return bytes.slice();
  }

  const total = bytes.byteLength;
  if (range.suffix !== undefined) {
    const suffixLength = Math.max(0, Math.min(total, Math.floor(range.suffix)));
    return bytes.slice(total - suffixLength, total);
  }

  const start = Math.max(0, Math.min(total, Math.floor(range.offset ?? 0)));
  const end =
    range.length !== undefined
      ? Math.min(total, start + Math.max(0, Math.floor(range.length)))
      : total;
  return bytes.slice(start, end);
}

export type DeleteFailureInjector = boolean | ((key: string) => boolean);

export class InMemoryR2Bucket implements AppR2Bucket {
  readonly store = new Map<string, StoredR2Entry>();
  private failOnDeleteInjector: DeleteFailureInjector = false;

  setFailOnDelete(shouldFail: DeleteFailureInjector): void {
    this.failOnDeleteInjector = shouldFail;
  }

  async put(key: string, value: AppR2PutValue, options?: AppR2PutOptions): Promise<AppR2Object> {
    const bytes = await readToUint8Array(value);
    const entry: StoredR2Entry = {
      key,
      bytes,
      uploaded: new Date(),
      httpMetadata: options?.httpMetadata ? { ...options.httpMetadata } : undefined,
    };
    this.store.set(key, entry);
    return {
      key,
      size: bytes.byteLength,
      etag: `etag-${bytes.byteLength}`,
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata,
    };
  }

  async get(key: string, options?: AppR2GetOptions): Promise<AppR2ObjectBody | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    const copy = sliceBytesByRange(entry.bytes, options?.range);
    let used = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          used = true;
          if (copy.byteLength > 0) {
            controller.enqueue(copy.slice());
          }
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return {
      key: entry.key,
      size: copy.byteLength,
      etag: `etag-${entry.bytes.byteLength}`,
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata,
      body,
      get bodyUsed() {
        return used;
      },
      async bytes() {
        used = true;
        return copy.slice();
      },
      async text() {
        used = true;
        return new TextDecoder().decode(copy);
      },
    };
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      const shouldFail =
        typeof this.failOnDeleteInjector === 'function'
          ? this.failOnDeleteInjector(key)
          : this.failOnDeleteInjector;
      if (shouldFail) {
        throw new Error(`R2_DELETE_FAILED: Simulated R2 delete error for key "${key}"`);
      }
    }
    for (const key of list) {
      this.store.delete(key);
    }
  }
}

export { InMemoryR2Bucket as MemoryR2Bucket };

let sharedRsaPairPromise: Promise<{ privateKey: JoseSigningKey; publicJwk: JWK }> | null = null;

export async function getTestAccessKeys() {
  if (!sharedRsaPairPromise) {
    sharedRsaPairPromise = (async () => {
      const { privateKey, publicKey } = await generateKeyPair('RS256');
      const publicJwk = await exportJWK(publicKey);
      publicJwk.kid = 'itei-access-test-kid-1';
      publicJwk.alg = 'RS256';
      publicJwk.use = 'sig';
      return { privateKey, publicJwk };
    })();
  }
  return sharedRsaPairPromise;
}

export interface TestHarnessContext {
  env: Env;
  d1: SqliteD1Database;
  r2: InMemoryR2Bucket;
  setUploadAllowed(allowed: boolean): void;
  setSubmitAllowed(allowed: boolean): void;
  signAdminToken(overrides?: {
    email?: string | null;
    iss?: string;
    aud?: string | string[];
    expOffsetSec?: number;
    useRogueKey?: boolean;
  }): Promise<string>;
  cleanup(): void;
}

export async function createTestHarness(envOverrides?: Partial<Env>): Promise<TestHarnessContext> {
  const d1 = new SqliteD1Database();
  const r2 = new InMemoryR2Bucket();
  const { privateKey, publicJwk } = await getTestAccessKeys();

  let uploadAllowed = true;
  let submitAllowed = true;

  const uploadLimiter: RateLimitBinding = {
    async limit() {
      return { success: uploadAllowed };
    },
  };
  const submitLimiter: RateLimitBinding = {
    async limit() {
      return { success: submitAllowed };
    },
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (urlStr.endsWith('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const env: Env = {
    DB: d1,
    FILES_BUCKET: r2,
    UPLOAD_LIMIT: uploadLimiter,
    SUBMIT_LIMIT: submitLimiter,
    CF_ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    CF_ACCESS_AUD: TEST_ACCESS_AUD,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      },
    },
    ...envOverrides,
  };

  return {
    env,
    d1,
    r2,
    setUploadAllowed(allowed: boolean) {
      uploadAllowed = allowed;
    },
    setSubmitAllowed(allowed: boolean) {
      submitAllowed = allowed;
    },
    async signAdminToken(overrides) {
      let signingKey = privateKey;
      if (overrides?.useRogueKey) {
        const rogue = await generateKeyPair('RS256');
        signingKey = rogue.privateKey;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const claims: Record<string, unknown> = {
        type: 'app',
      };
      if (overrides?.email !== null) {
        claims.email = overrides?.email ?? TEST_ADMIN_EMAIL;
      } else {
        claims.common_name = 'service-token-client-id';
      }

      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'itei-access-test-kid-1', typ: 'JWT' })
        .setIssuer(overrides?.iss ?? TEST_TEAM_DOMAIN)
        .setAudience(overrides?.aud ?? [TEST_ACCESS_AUD])
        .setIssuedAt(nowSec - 10)
        .setExpirationTime(nowSec + (overrides?.expOffsetSec ?? 3600))
        .sign(signingKey);
    },
    cleanup() {
      globalThis.fetch = originalFetch;
      d1.close();
    },
  };
}
