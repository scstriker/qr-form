import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { FORM_TEMPLATE } from '../shared/template';
import type { AdminSubmissionRow } from '../shared/schema-types';
import {
  buildDualSheetModel,
  buildZipArchiveEntries,
  createPassThroughZipBytes,
  planZipVolumes,
  sanitizeArchiveSegment,
  sanitizeExcelText,
} from '../src/admin/utils/export-core';

describe('Contract 5: Single-File Dual-Sheet Excel & fflate ZipPassThrough Core (export-core.ts)', () => {
  it('neutralizes formula injection (=, +, -, @, whitespace+formula, control bytes) without breaking clean strings', () => {
    expect(sanitizeExcelText('=SUM(1,2)')).toBe("'=SUM(1,2)");
    expect(sanitizeExcelText('+CMD|"/C calc"!A0')).toBe("'+CMD|\"/C calc\"!A0");
    expect(sanitizeExcelText('-1+2')).toBe("'-1+2");
    expect(sanitizeExcelText('@IMPORTXML()')).toBe("'@IMPORTXML()");
    expect(sanitizeExcelText('  =1+1')).toBe("'  =1+1");
    expect(sanitizeExcelText('\x00=SUM(1,2)')).toBe("'=SUM(1,2)");
    expect(sanitizeExcelText('0012')).toBe('0012');
    expect(sanitizeExcelText('911101081234567890')).toBe('911101081234567890');
  });

  it('builds a single dual-sheet model even for 1,500 rows, preserving leading zeros, numbers, blank nulls, and attachment hyperlinks', () => {
    const sampleRow: AdminSubmissionRow = {
      seq: 7,
      receipt: 'F261217-8K4M9P2Q1R',
      previousReceipt: 'F261216-1A2B3C4D5E',
      status: 'active',
      submittedAt: 1797474000,
      deletedAt: null,
      answers: {
        companyName: '=HYPERLINK("http://evil.example")',
        creditCode: '001291110108123456',
        enterpriseScale: '大型企业',
        establishedDate: '2010-08-01',
        productCategory: '计量标准器具',
        applicationDomains: ['智能制造', '航空航天与轨道交通'],
        annualRevenueWan: 36800.25,
        batchCapacityUnits: null,
        coreSpecSummary: '激光干涉测量装置',
      },
      files: [
        {
          fileId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          fieldId: 'qualificationFiles',
          ordinal: 0,
          originalName: '营业执照副本.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 204800,
        },
        {
          fileId: 'a12bc34d-58cc-4372-8567-0e02b2c3d480',
          fieldId: 'qualificationFiles',
          ordinal: 1,
          originalName: '型式评价报告.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 512000,
        },
      ],
    };

    const manyRows: AdminSubmissionRow[] = Array.from({ length: 1500 }, (_, i) => ({
      ...sampleRow,
      seq: i + 1,
      receipt: `F261217-${String(i + 1).padStart(10, '0')}`,
      files: i === 0 ? sampleRow.files : [],
    }));

    const model = buildDualSheetModel(FORM_TEMPLATE, manyRows, 'https://form.sensor-cloud.org/');
    // Never sharded at 1,000 rows!
    expect(model.summarySheet.name).toBe('数据汇总');
    expect(model.summarySheet.rows.length).toBe(1500);
    expect(model.attachmentSheet.name).toBe('附件索引');
    expect(model.attachmentSheet.rows.length).toBe(2);

    const first = model.summarySheet.rows[0]!;
    expect(first.fieldValues.companyName).toBe('\'=HYPERLINK("http://evil.example")');
    expect(first.fieldValues.creditCode).toBe('001291110108123456');
    expect(first.fieldValues.annualRevenueWan).toBe(36800.25);
    expect(typeof first.fieldValues.annualRevenueWan).toBe('number');
    expect(first.fieldValues.batchCapacityUnits).toBeNull(); // Empty optional number MUST stay null, never 0!
    expect(first.fieldValues.applicationDomains).toBe('智能制造、航空航天与轨道交通');

    expect(model.attachmentSheet.rows[0]!.downloadUrl).toBe(
      'https://form.sensor-cloud.org/admin/api/v1/files/f47ac10b-58cc-4372-a567-0e02b2c3d479?download=1',
    );
  });

  it('sanitizes archive filenames, splits volumes strictly <= 250 MB, and uses zero-compression ZipPassThrough (STORE method 0)', async () => {
    expect(sanitizeArchiveSegment('../../北京:远航*仪器?"<>|. ')).toBe('北京_远航_仪器');

    const rows: AdminSubmissionRow[] = [
      {
        seq: 3,
        receipt: 'F261217-ABCDEFGHJK',
        previousReceipt: null,
        status: 'active',
        submittedAt: 1797474000,
        deletedAt: null,
        answers: { companyName: '华测/精密:仪器*公司' },
        files: [
          {
            fileId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
            fieldId: 'qualificationFiles',
            ordinal: 0,
            originalName: '..\\营业执照?.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1024,
          },
        ],
      },
    ];

    const entries = buildZipArchiveEntries(FORM_TEMPLATE, rows);
    expect(entries[0]!.archiveName).toBe('003_1_华测_精密_仪器_公司_营业执照.pdf');

    // 15 files * 19,000,000 bytes = 285 MB -> must split into 2 volumes each <= 250,000,000 bytes
    const heavyEntries = Array.from({ length: 15 }, (_, idx) => ({
      archiveName: `${String(idx + 1).padStart(3, '0')}_1_企业_报告.pdf`,
      sizeBytes: 19_000_000,
    }));
    const volumes = planZipVolumes(heavyEntries, 250_000_000, {
      slug: 'instrument-survey-2026',
      date: '20261217',
    });
    expect(volumes.length).toBe(2);
    expect(volumes[0]!.estimatedBytes).toBeLessThanOrEqual(250_000_000);
    expect(volumes[1]!.estimatedBytes).toBeLessThanOrEqual(250_000_000);
    expect(volumes[0]!.fileName).toBe('instrument-survey-2026_附件汇总_20261217_第1卷共2卷.zip');

    // Verify real fflate ZipPassThrough STORE method (uint16 LE at offset 8 === 0) & lossless round-trip
    const rawBytes = new TextEncoder().encode('%PDF-1.7 lossless binary payload');
    const zipBytes = await createPassThroughZipBytes([
      { archiveName: entries[0]!.archiveName, data: rawBytes },
    ]);
    const compressionMethod = zipBytes[8]! | (zipBytes[9]! << 8);
    expect(compressionMethod).toBe(0); // 0 === STORE (ZipPassThrough), NOT 8 (DEFLATE)

    const extracted = unzipSync(zipBytes);
    expect(extracted[entries[0]!.archiveName]).toEqual(rawBytes);
  });
});
