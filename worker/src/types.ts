export interface AssetsFetcher {
  fetch(req: Request): Promise<Response>;
}

export interface RateLimitOptions {
  key: string;
  delta?: number;
}

export interface RateLimitOutcome {
  success: boolean;
}

export interface RateLimitBinding {
  limit(options: RateLimitOptions): Promise<RateLimitOutcome>;
}

export interface AppD1Meta {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
}

export interface AppD1Result<T = Record<string, unknown>> {
  success: true;
  meta: AppD1Meta & Record<string, unknown>;
  results: T[];
}

export interface AppD1ExecResult {
  count: number;
  duration: number;
}

export interface AppD1PreparedStatement {
  bind(...values: unknown[]): AppD1PreparedStatement;
  first<T = unknown>(colName: string): Promise<T | null>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<AppD1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<AppD1Result<T>>;
}

export interface AppD1Database {
  prepare(query: string): AppD1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: AppD1PreparedStatement[],
  ): Promise<AppD1Result<T>[]>;
  exec(query: string): Promise<AppD1ExecResult>;
}

export interface AppR2HTTPMetadata {
  contentType?: string;
  contentDisposition?: string;
  cacheControl?: string;
}

export interface AppR2PutOptions {
  httpMetadata?: AppR2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

export type AppR2PutValue =
  | ReadableStream<Uint8Array>
  | ArrayBuffer
  | ArrayBufferView
  | string
  | Blob
  | null;

export interface AppR2Range {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface AppR2GetOptions {
  range?: AppR2Range;
}

export interface AppR2Object {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly uploaded: Date;
  readonly httpMetadata?: AppR2HTTPMetadata;
}

export interface AppR2ObjectBody extends AppR2Object {
  readonly body: ReadableStream<Uint8Array>;
  readonly bodyUsed: boolean;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
}

export interface AppR2Bucket {
  put(key: string, value: AppR2PutValue, options?: AppR2PutOptions): Promise<AppR2Object>;
  get(key: string, options?: AppR2GetOptions): Promise<AppR2ObjectBody | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface AppScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
  noRetry(): void;
}

export interface AppExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface IdentityAccount {
  id: string;
  username: string | null;
  email: string;
  role: string;
  active: boolean;
}

export interface IdentityDirectoryService {
  getAccountBySession(cookie: string): Promise<IdentityAccount | null>;
  getAccountByEmail(email: string): Promise<IdentityAccount | null>;
}

export interface Env {
  ASSETS?: AssetsFetcher;
  DB: AppD1Database;
  FILES_BUCKET: AppR2Bucket;
  UPLOAD_LIMIT?: RateLimitBinding;
  SUBMIT_LIMIT?: RateLimitBinding;
  LOGIN_LIMIT?: RateLimitBinding;
  IDENTITY?: IdentityDirectoryService;
  AUTH_SERVICE?: AssetsFetcher;
  ITEINAV_AUTH_ORIGIN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ADMIN_EMAIL?: string;
}
