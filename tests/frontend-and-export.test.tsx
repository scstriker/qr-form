// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as ExcelJSNamespace from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSubmissionRow, PublicFormStatusResponse } from '../shared/schema-types';
import { FORM_TEMPLATE } from '../shared/template';
import { generateDualSheetXlsxBytes } from '../src/admin/exporters';
import { DualFileUpload, type UploadItemState } from '../src/fill/DualFileUpload';
import { FillPage } from '../src/fill/FillPage';
import {
  clearDraft,
  createDebouncedDraftSaver,
  loadAvailableDraft,
  loadAvailableSnapshot,
  saveDraftImmediate,
  saveSubmittedSnapshot,
} from '../src/fill/storage';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

function findColumnByHeader(worksheet: ExcelJSNamespace.Worksheet, headerText: string): number {
  const headerRow = worksheet.getRow(1);
  for (let col = 1; col <= headerRow.cellCount; col += 1) {
    if (String(headerRow.getCell(col).value ?? '').trim() === headerText) {
      return col;
    }
  }
  throw new Error(`Missing column header: ${headerText}`);
}

describe('Contract 4 & 5: ExcelJS Binary Roundtrip, Anti-Ghost Draft Storage & WeChat Dual-Button UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('round-trips a single dual-sheet .xlsx via ExcelJS preserving leading zeros, 18-char codes, neutralized formulas, numbers, null blanks, and hyperlinks', async () => {
    const fileUuid = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    const sampleRows: AdminSubmissionRow[] = [
      {
        seq: 1,
        receipt: 'F261217-8K4M9P2Q1R',
        previousReceipt: null,
        status: 'active',
        submittedAt: 1797474000,
        deletedAt: null,
        answers: {
          companyName: '=SUM(1,2)',
          creditCode: '911101081234567890',
          enterpriseScale: '大型企业',
          establishedDate: '2012-05-18',
          productCategory: '传感器与敏感元件',
          applicationDomains: ['智能制造', '半导体与电子信息'],
          annualRevenueWan: 12580.5,
          batchCapacityUnits: null,
          coreSpecSummary: '0012',
        },
        files: [
          {
            fileId: fileUuid,
            fieldId: 'qualificationFiles',
            ordinal: 0,
            originalName: '营业执照副本.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 256_000,
          },
        ],
      },
    ];

    const bytes = await generateDualSheetXlsxBytes(
      FORM_TEMPLATE,
      sampleRows,
      'https://form.sensor-cloud.org',
    );
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );

    expect(workbook.worksheets.map((ws) => ws.name)).toEqual(['数据汇总', '附件索引']);
    const summary = workbook.getWorksheet('数据汇总')!;
    const attSheet = workbook.getWorksheet('附件索引')!;

    const row2 = summary.getRow(2);
    const companyCell = row2.getCell(findColumnByHeader(summary, '企业全称'));
    expect(companyCell.formula).toBeUndefined();
    expect(companyCell.value).toBe("'=SUM(1,2)");

    const creditCell = row2.getCell(findColumnByHeader(summary, '统一社会信用代码'));
    expect(creditCell.value).toBe('911101081234567890');

    const zeroTextCell = row2.getCell(findColumnByHeader(summary, '核心技术指标与应用说明'));
    expect(zeroTextCell.value).toBe('0012');

    const revCell = row2.getCell(findColumnByHeader(summary, '上年度主营业务收入（万元）'));
    expect(revCell.value).toBe(12580.5);

    const capCell = row2.getCell(findColumnByHeader(summary, '年产能力（台/套）'));
    expect(capCell.value).toBeNull();

    const linkCell = attSheet.getRow(2).getCell(findColumnByHeader(attSheet, '文件名（点击下载）'));
    expect(linkCell.value).toEqual({
      text: '营业执照副本.pdf',
      hyperlink: `https://form.sensor-cloud.org/admin/api/v1/files/${fileUuid}?download=1`,
    });
  });

  it('cancels 500ms debounced draft timer immediately on submit so ghost drafts never write back, and enforces 24h/72h TTLs', async () => {
    const slug = 'instrument-survey-2026';
    const tplId = FORM_TEMPLATE.templateId;
    const saver = createDebouncedDraftSaver(30);

    saver.schedule(() => {
      saveDraftImmediate(slug, tplId, {
        answers: { companyName: '幽灵草稿企业' },
        files: [],
      });
    });
    expect(saver.isPending()).toBe(true);

    // Simulate submit completing before the 30ms timer fires
    saver.cancel();
    clearDraft(slug, tplId);

    await new Promise((r) => setTimeout(r, 60));
    expect(loadAvailableDraft(slug, tplId)).toBeNull();

    // Verify 24h draft & 72h snapshot TTL expiry
    const t0 = 1_800_000_000_000;
    saveDraftImmediate(slug, tplId, { answers: { companyName: '暂存草稿' }, files: [] }, t0);
    expect(loadAvailableDraft(slug, tplId, t0 + 23 * 3600 * 1000)?.answers.companyName).toBe('暂存草稿');
    expect(loadAvailableDraft(slug, tplId, t0 + 25 * 3600 * 1000)).toBeNull();

    saveSubmittedSnapshot(slug, tplId, {
      submittedAt: t0,
      receipt: 'F261217-1234567890',
      seq: 1,
      answers: { companyName: '快照企业' },
      files: [],
    });
    expect(loadAvailableSnapshot(slug, tplId, t0 + 71 * 3600 * 1000)?.receipt).toBe(
      'F261217-1234567890',
    );
    expect(loadAvailableSnapshot(slug, tplId, t0 + 73 * 3600 * 1000)).toBeNull();
  });

  it('renders separate image/* and .pdf,application/pdf upload buttons and keeps FillPage 100% blank initially even with cached draft/snapshot', async () => {
    const fileField = FORM_TEMPLATE.fields.find((f) => f.type === 'file')!;
    let items: UploadItemState[] = [];
    const { container } = render(
      <DualFileUpload
        slug="instrument-survey-2026"
        field={fileField}
        items={items}
        onChange={(updater) => {
          items = updater(items);
        }}
      />,
    );

    expect(screen.getByText('上传图片')).toBeTruthy();
    expect(screen.getByText('上传 PDF / 文件')).toBeTruthy();
    const inputs = container.querySelectorAll('input[type="file"]');
    expect(inputs.length).toBe(2);
    expect(inputs[0]?.getAttribute('accept')).toBe('image/*');
    expect(inputs[1]?.getAttribute('accept')).toBe('.pdf,application/pdf');
    cleanup();

    // Seed both a 24h draft AND a 72h snapshot before mounting FillPage
    saveDraftImmediate('instrument-survey-2026', FORM_TEMPLATE.templateId, {
      answers: { companyName: '不应自动回填的草稿公司' },
      files: [],
    });
    saveSubmittedSnapshot('instrument-survey-2026', FORM_TEMPLATE.templateId, {
      submittedAt: Date.now(),
      receipt: 'F261217-SNAP000001',
      seq: 9,
      answers: { companyName: '不应自动回填的快照公司' },
      files: [],
    });

    const mockStatus: PublicFormStatusResponse = {
      slug: 'instrument-survey-2026',
      title: FORM_TEMPLATE.title,
      subtitle: FORM_TEMPLATE.subtitle,
      notice: '',
      isOpen: true,
      closesAt: null,
      serverTime: Math.floor(Date.now() / 1000),
      template: FORM_TEMPLATE,
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(mockStatus), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(<FillPage slug="instrument-survey-2026" />);

    await waitFor(() => {
      expect(screen.getByText('恢复草稿')).toBeTruthy();
      expect(screen.getByText('调出修改重报')).toBeTruthy();
    });

    const companyInput = document.getElementById('field-input-companyName') as HTMLInputElement;
    expect(companyInput.value).toBe(''); // Strictly 100% blank initially!

    // Clicking manual recovery populates draft; BFCache pageshow(persisted=true) resets back to blank!
    fireEvent.click(screen.getByText('恢复草稿'));
    expect(companyInput.value).toBe('不应自动回填的草稿公司');

    const pageShowEvt = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(pageShowEvt, 'persisted', { value: true });
    window.dispatchEvent(pageShowEvt);

    await waitFor(() => {
      expect(companyInput.value).toBe('');
    });
  });
});
