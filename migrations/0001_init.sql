PRAGMA foreign_keys = ON;

-- 1. 收集全局控制单行表
CREATE TABLE IF NOT EXISTS collection_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  notice TEXT NOT NULL DEFAULT '',
  is_open INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1)),
  closes_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- 2. 企业提交答卷扁平表（Append-Only，一次提交一行）
CREATE TABLE IF NOT EXISTS submissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt TEXT NOT NULL UNIQUE,
  request_key TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  previous_receipt TEXT,
  answers_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  client_ua TEXT,
  submitted_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_submissions_status_seq
  ON submissions(status, seq DESC);

CREATE INDEX IF NOT EXISTS idx_submissions_submitted_at
  ON submissions(status, submitted_at DESC, seq DESC);

-- 3. 附件物理元数据表（对应私有 R2 对象，严禁使用单外键绑定答卷）
CREATE TABLE IF NOT EXISTS files (
  file_id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  field_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20000000),
  uploaded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_files_uploaded_at
  ON files(uploaded_at);

-- 4. 答卷与附件多对多关联表（支持 72h 快照重报无损复用原附件）
CREATE TABLE IF NOT EXISTS submission_files (
  submission_seq INTEGER NOT NULL REFERENCES submissions(seq) ON DELETE RESTRICT,
  file_id TEXT NOT NULL REFERENCES files(file_id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0 AND ordinal < 20),
  PRIMARY KEY (submission_seq, file_id),
  UNIQUE (submission_seq, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_submission_files_file_id
  ON submission_files(file_id);

-- 默认初始配置种子行
INSERT OR IGNORE INTO collection_config (id, slug, title, notice, is_open, closes_at, updated_at)
VALUES (1, 'instrument-survey-2026', '仪器仪表及智能检测装备企业产品信息征集表', '', 1, NULL, unixepoch());
