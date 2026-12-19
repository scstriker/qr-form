import { describe, expect, it } from 'vitest';
import {
  MemoryR2Bucket,
  SqliteD1Database,
  createUpgradedLegacyTestDatabase,
} from './helpers/mock-cf-env';

async function drainReadableStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

describe('Batch 1-C: 0002 Medical Equipment Migration, Legacy DB Upgrade & MemoryR2Bucket Range/Fault Injection', () => {
  it('1. applies 0001 -> 0002 sequentially on an empty database with updated config, 50MB file limit, and status enum', async () => {
    const db = new SqliteD1Database();
    try {
      const fkEnabled = db.sqlite.pragma('foreign_keys', { simple: true });
      expect(fkEnabled).toBe(1);

      const fkViolations = db.sqlite.pragma('foreign_key_check') as unknown[];
      expect(fkViolations).toEqual([]);

      const config = await db
        .prepare(
          `SELECT id, slug, title, notice, is_open, closes_at, template_id
           FROM collection_config
           WHERE id = 1`,
        )
        .first<{
          id: number;
          slug: string;
          title: string;
          notice: string;
          is_open: number;
          closes_at: number | null;
          template_id: string;
        }>();

      expect(config).toEqual({
        id: 1,
        slug: 'instrument-survey-2026',
        title: '高端医疗装备征集与需求调研',
        notice: '',
        is_open: 1,
        closes_at: null,
        template_id: 'itei-medical-equip-2026-v1',
      });

      // Verify required indexes on files and submission_files exist
      const indexRows = await db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'index' AND tbl_name IN ('files', 'submission_files') AND name LIKE 'idx_%'
           ORDER BY name ASC`,
        )
        .all<{ name: string }>();
      expect(indexRows.results.map((r) => r.name)).toEqual([
        'idx_files_status_expires_at',
        'idx_files_status_uploaded_at',
        'idx_files_uploaded_at',
        'idx_submission_files_file_id',
      ]);

      // Verify 50,000,000 bytes is accepted and default status is 'ready'
      await db
        .prepare(
          `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
        .bind(
          'f-50mb-exact',
          'r2/f-50mb-exact',
          'attachments',
          '注册检验报告.pdf',
          'application/pdf',
          50_000_000,
          1797500000,
        )
        .run();

      const inserted50Mb = await db
        .prepare(`SELECT size_bytes, status, expires_at FROM files WHERE file_id = ?1`)
        .bind('f-50mb-exact')
        .first<{ size_bytes: number; status: string; expires_at: number | null }>();
      expect(inserted50Mb).toEqual({
        size_bytes: 50_000_000,
        status: 'ready',
        expires_at: null,
      });

      // Verify 50,000,001 bytes and 0 bytes are rejected by CHECK constraint
      await expect(
        db
          .prepare(
            `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
          )
          .bind(
            'f-over-50mb',
            'r2/f-over-50mb',
            'attachments',
            'oversize.pdf',
            'application/pdf',
            50_000_001,
            1797500001,
          )
          .run(),
      ).rejects.toThrow(/CHECK constraint failed|SQLITE_CONSTRAINT/i);

      await expect(
        db
          .prepare(
            `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
          )
          .bind('f-zero', 'r2/f-zero', 'attachments', 'empty.pdf', 'application/pdf', 0, 1797500002)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed|SQLITE_CONSTRAINT/i);

      // Verify status accepts 'uploading' | 'ready' | 'deleting' and rejects others
      for (const validStatus of ['uploading', 'ready', 'deleting'] as const) {
        await db
          .prepare(
            `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
          )
          .bind(
            `f-status-${validStatus}`,
            `r2/f-status-${validStatus}`,
            'attachments',
            `${validStatus}.pdf`,
            'application/pdf',
            1024,
            validStatus,
            1797500010,
            validStatus === 'uploading' ? 1797503610 : null,
          )
          .run();
      }

      await expect(
        db
          .prepare(
            `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
          )
          .bind(
            'f-status-invalid',
            'r2/f-status-invalid',
            'attachments',
            'bad.pdf',
            'application/pdf',
            1024,
            'archived',
            1797500020,
          )
          .run(),
      ).rejects.toThrow(/CHECK constraint failed|SQLITE_CONSTRAINT/i);
    } finally {
      db.close();
    }
  });

  it('2. smoothly upgrades a populated v2.1 legacy database preserving shared M:N files, ON DELETE RESTRICT, and admin settings', async () => {
    const sharedFileId = '11111111-1111-4111-8111-111111111111';
    const secondFileId = '22222222-2222-4222-8222-222222222222';

    const db = createUpgradedLegacyTestDatabase((legacyDb) => {
      // Confirm legacy v2.1 baseline enforces 20MB cap prior to 0002 upgrade
      expect(() =>
        legacyDb.sqlite
          .prepare(
            `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'legacy-25mb',
            'r2/legacy-25mb',
            'qualificationFiles',
            'over20mb.pdf',
            'application/pdf',
            25_000_000,
            1797400000,
          ),
      ).toThrow(/CHECK constraint failed/i);

      // Admin customized is_open = 0, notice, closes_at while leaving legacy default title
      legacyDb.sqlite
        .prepare(
          `UPDATE collection_config
           SET is_open = 0,
               notice = '维护公告：年底医疗装备专场切换维护中',
               closes_at = 1890000000,
               updated_at = 1797400100
           WHERE id = 1`,
        )
        .run();

      // Insert 15 MB shared legacy attachment + 5 MB secondary attachment
      const insertLegacyFile = legacyDb.sqlite.prepare(
        `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insertLegacyFile.run(
        sharedFileId,
        `uploads/2026/12/${sharedFileId}`,
        'qualificationFiles',
        '医疗器械注册证_15MB.pdf',
        'application/pdf',
        15_000_000,
        1797400200,
      );
      insertLegacyFile.run(
        secondFileId,
        `uploads/2026/12/${secondFileId}`,
        'qualificationFiles',
        '临床评价报告_5MB.pdf',
        'application/pdf',
        5_000_000,
        1797400300,
      );

      // Insert two legacy submissions (initial + 72h amended resubmission sharing sharedFileId)
      const insertSub = legacyDb.sqlite.prepare(
        `INSERT INTO submissions (seq, receipt, request_key, payload_hash, previous_receipt, answers_json, status, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      );
      insertSub.run(
        1,
        'F261216-LEGACY0001',
        'req-legacy-1',
        'hash-legacy-1',
        null,
        JSON.stringify({ companyName: '北京华医高端影像装备有限公司' }),
        1797400400,
      );
      insertSub.run(
        2,
        'F261216-LEGACY0002',
        'req-legacy-2',
        'hash-legacy-2',
        'F261216-LEGACY0001',
        JSON.stringify({ companyName: '北京华医高端影像装备有限公司（补充临床报告）' }),
        1797400500,
      );

      const insertLink = legacyDb.sqlite.prepare(
        `INSERT INTO submission_files (submission_seq, file_id, ordinal) VALUES (?, ?, ?)`,
      );
      insertLink.run(1, sharedFileId, 0);
      insertLink.run(2, sharedFileId, 0);
      insertLink.run(2, secondFileId, 1);
    });

    try {
      // 1) Zero foreign key errors & no leftover temporary backup table
      const fkCheck = db.sqlite.pragma('foreign_key_check') as unknown[];
      expect(fkCheck).toEqual([]);

      const leftoverBak = await db
        .prepare(`SELECT name FROM sqlite_master WHERE name IN ('submission_files_mig_bak', 'files_v2')`)
        .all<{ name: string }>();
      expect(leftoverBak.results).toEqual([]);

      // Confirm submission_files foreign_key_list points cleanly to 'files' and 'submissions'
      const fkList = db.sqlite.pragma('foreign_key_list(submission_files)') as Array<{
        table: string;
        on_delete: string;
      }>;
      expect(fkList.map((fk) => ({ table: fk.table, on_delete: fk.on_delete })).sort((a, b) =>
        a.table.localeCompare(b.table),
      )).toEqual([
        { table: 'files', on_delete: 'RESTRICT' },
        { table: 'submissions', on_delete: 'RESTRICT' },
      ]);

      // 2) Admin settings (slug, is_open = 0, notice, closes_at) preserved while legacy default title upgraded
      const upgradedConfig = await db
        .prepare(
          `SELECT slug, title, notice, is_open, closes_at, template_id
           FROM collection_config
           WHERE id = 1`,
        )
        .first<{
          slug: string;
          title: string;
          notice: string;
          is_open: number;
          closes_at: number | null;
          template_id: string;
        }>();
      expect(upgradedConfig).toEqual({
        slug: 'instrument-survey-2026',
        title: '高端医疗装备征集与需求调研',
        notice: '维护公告：年底医疗装备专场切换维护中',
        is_open: 0,
        closes_at: 1890000000,
        template_id: 'itei-medical-equip-2026-v1',
      });

      // 3) Historical physical files have status = 'ready' and physical bytes are counted once (15MB + 5MB = 20MB)
      const fileSummary = await db
        .prepare(
          `SELECT COUNT(*) AS file_count, COALESCE(SUM(size_bytes), 0) AS total_bytes
           FROM files
           WHERE status = 'ready' AND expires_at IS NULL`,
        )
        .first<{ file_count: number; total_bytes: number }>();
      expect(fileSummary).toEqual({
        file_count: 2,
        total_bytes: 20_000_000,
      });

      // 4) submission_files M:N links are complete
      const links = await db
        .prepare(
          `SELECT submission_seq, file_id, ordinal
           FROM submission_files
           ORDER BY submission_seq ASC, ordinal ASC`,
        )
        .all<{ submission_seq: number; file_id: string; ordinal: number }>();
      expect(links.results).toEqual([
        { submission_seq: 1, file_id: sharedFileId, ordinal: 0 },
        { submission_seq: 2, file_id: sharedFileId, ordinal: 0 },
        { submission_seq: 2, file_id: secondFileId, ordinal: 1 },
      ]);

      // 5) ON DELETE RESTRICT remains strictly active on referenced files and submissions
      expect(() =>
        db.sqlite.prepare(`DELETE FROM files WHERE file_id = ?`).run(sharedFileId),
      ).toThrow(/FOREIGN KEY constraint failed/i);
      try {
        db.sqlite.prepare(`DELETE FROM files WHERE file_id = ?`).run(sharedFileId);
      } catch (err) {
        expect((err as { code?: string }).code).toMatch(/SQLITE_CONSTRAINT/);
      }

      await expect(
        db.prepare(`DELETE FROM submissions WHERE seq = ?1`).bind(1).run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed|SQLITE_CONSTRAINT/i);

      // 6) Post-upgrade database accepts >20MB (e.g. 42MB) files seamlessly
      await db
        .prepare(
          `INSERT INTO files (file_id, r2_key, field_id, original_name, mime_type, size_bytes, status, uploaded_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'ready', ?7)`,
        )
        .bind(
          '33333333-3333-4333-8333-333333333333',
          'uploads/2026/12/42mb',
          'techFiles',
          '大型CT整机检测全套报告.zip',
          'application/zip',
          42_000_000,
          1797501000,
        )
        .run();
    } finally {
      db.close();
    }

    // Also verify custom non-default admin title is preserved, while blank title is upgraded
    const customTitleDb = createUpgradedLegacyTestDatabase((legacyDb) => {
      legacyDb.sqlite
        .prepare(`UPDATE collection_config SET title = '2026北京高端医疗装备专项征集' WHERE id = 1`)
        .run();
    });
    try {
      const customTitle = await customTitleDb
        .prepare(`SELECT title FROM collection_config WHERE id = 1`)
        .first<string>('title');
      expect(customTitle).toBe('2026北京高端医疗装备专项征集');
    } finally {
      customTitleDb.close();
    }

    const blankTitleDb = createUpgradedLegacyTestDatabase((legacyDb) => {
      legacyDb.sqlite.prepare(`UPDATE collection_config SET title = '   ' WHERE id = 1`).run();
    });
    try {
      const upgradedBlankTitle = await blankTitleDb
        .prepare(`SELECT title FROM collection_config WHERE id = 1`)
        .first<string>('title');
      expect(upgradedBlankTitle).toBe('高端医疗装备征集与需求调研');
    } finally {
      blankTitleDb.close();
    }
  });

  it('3. supports MemoryR2Bucket byte-range reads ({ offset, length } and { suffix }) and setFailOnDelete fault injection', async () => {
    const bucket = new MemoryR2Bucket();
    const textPayload = 'HEADER_MAGIC::0123456789ABCDEF::TRAILER_EOF';
    const fullBytes = new TextEncoder().encode(textPayload);
    await bucket.put('uploads/med/ct-spec.bin', fullBytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
    });

    // Prefix range: { offset: 0, length: 12 } -> "HEADER_MAGIC"
    const headSlice = await bucket.get('uploads/med/ct-spec.bin', {
      range: { offset: 0, length: 12 },
    });
    expect(headSlice).not.toBeNull();
    expect(headSlice!.size).toBe(12);
    expect(new TextDecoder().decode(await drainReadableStream(headSlice!.body))).toBe(
      'HEADER_MAGIC',
    );

    // Middle range: { offset: 14, length: 16 } -> "0123456789ABCDEF"
    const midSlice = await bucket.get('uploads/med/ct-spec.bin', {
      range: { offset: 14, length: 16 },
    });
    expect(midSlice).not.toBeNull();
    expect(midSlice!.size).toBe(16);
    expect(await midSlice!.text()).toBe('0123456789ABCDEF');

    // Suffix range: { suffix: 11 } -> "TRAILER_EOF"
    const tailSlice = await bucket.get('uploads/med/ct-spec.bin', {
      range: { suffix: 11 },
    });
    expect(tailSlice).not.toBeNull();
    expect(tailSlice!.size).toBe(11);
    expect(new TextDecoder().decode(await drainReadableStream(tailSlice!.body))).toBe(
      'TRAILER_EOF',
    );

    // Full read without range remains intact
    const fullObj = await bucket.get('uploads/med/ct-spec.bin');
    expect(fullObj).not.toBeNull();
    expect(fullObj!.size).toBe(fullBytes.byteLength);
    expect(await fullObj!.text()).toBe(textPayload);

    // Fault injection: boolean true blocks delete and retains object for retry
    bucket.setFailOnDelete(true);
    await expect(bucket.delete('uploads/med/ct-spec.bin')).rejects.toThrow();
    expect((await bucket.get('uploads/med/ct-spec.bin'))?.size).toBe(fullBytes.byteLength);

    // Predicate fault injection: fails only matching keys
    await bucket.put('uploads/med/ok-to-delete.bin', 'temp');
    bucket.setFailOnDelete((key) => key.endsWith('ct-spec.bin'));

    await bucket.delete('uploads/med/ok-to-delete.bin');
    expect(await bucket.get('uploads/med/ok-to-delete.bin')).toBeNull();

    await expect(bucket.delete('uploads/med/ct-spec.bin')).rejects.toThrow();
    expect(await bucket.get('uploads/med/ct-spec.bin')).not.toBeNull();

    // Clearing fault injection allows retry deletion to complete
    bucket.setFailOnDelete(false);
    await bucket.delete('uploads/med/ct-spec.bin');
    expect(await bucket.get('uploads/med/ct-spec.bin')).toBeNull();
  });
});
