PRAGMA foreign_keys = ON;

-- 1. 升级 collection_config：新增 template_id，平滑升级旧默认标题，严格保留既有 slug 与管理员运行态配置
ALTER TABLE collection_config
  ADD COLUMN template_id TEXT NOT NULL DEFAULT 'itei-medical-equip-2026-v1';

UPDATE collection_config
SET template_id = 'itei-medical-equip-2026-v1',
    title = CASE
      WHEN title = '仪器仪表及智能检测装备企业产品信息征集表' OR trim(title) = ''
      THEN '高端医疗装备产品征集'
      ELSE title
    END
WHERE id = 1;

-- 2. 无损重建 files 与 submission_files（兼容 PRAGMA foreign_keys = ON，杜绝 DROP 外键冲突与 RENAME 目标漂移）
CREATE TABLE submission_files_mig_bak (
  submission_seq INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL
);

INSERT INTO submission_files_mig_bak (submission_seq, file_id, ordinal)
SELECT submission_seq, file_id, ordinal
FROM submission_files;

DROP TABLE submission_files;

CREATE TABLE files_v2 (
  file_id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  field_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 50000000),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('uploading', 'ready', 'deleting')),
  uploaded_at INTEGER NOT NULL,
  expires_at INTEGER
);

INSERT INTO files_v2 (
  file_id,
  r2_key,
  field_id,
  original_name,
  mime_type,
  size_bytes,
  status,
  uploaded_at,
  expires_at
)
SELECT
  file_id,
  r2_key,
  field_id,
  original_name,
  mime_type,
  size_bytes,
  'ready',
  uploaded_at,
  NULL
FROM files;

DROP TABLE files;

ALTER TABLE files_v2 RENAME TO files;

CREATE INDEX IF NOT EXISTS idx_files_uploaded_at
  ON files(uploaded_at);

CREATE INDEX IF NOT EXISTS idx_files_status_uploaded_at
  ON files(status, uploaded_at);

CREATE INDEX IF NOT EXISTS idx_files_status_expires_at
  ON files(status, expires_at);

CREATE TABLE submission_files (
  submission_seq INTEGER NOT NULL REFERENCES submissions(seq) ON DELETE RESTRICT,
  file_id TEXT NOT NULL REFERENCES files(file_id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0 AND ordinal < 20),
  PRIMARY KEY (submission_seq, file_id),
  UNIQUE (submission_seq, ordinal)
);

INSERT INTO submission_files (submission_seq, file_id, ordinal)
SELECT submission_seq, file_id, ordinal
FROM submission_files_mig_bak;

DROP TABLE submission_files_mig_bak;

CREATE INDEX IF NOT EXISTS idx_submission_files_file_id
  ON submission_files(file_id);
