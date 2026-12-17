import { describe, expect, it } from 'vitest';
import { FORM_TEMPLATE, extractPrimaryLabel, getPrimaryLabelField } from '../shared/template';
import { isValidIsoCalendarDate, validateSubmissionPayload } from '../shared/validator';
import type { FormTemplate } from '../shared/schema-types';

const VALID_FILE_UUID_1 = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const VALID_FILE_UUID_2 = 'a12bc34d-58cc-4372-8567-0e02b2c3d480';
const VALID_FILE_UUID_3 = 'b23cd45e-58cc-4372-9567-0e02b2c3d481';
const VALID_FILE_UUID_4 = 'c34de56f-58cc-4372-a567-0e02b2c3d482';

function makeValidPayload() {
  return {
    answers: {
      companyName: '  北京远航精密计量仪器股份有限公司  ',
      creditCode: '91110108551385082Q',
      enterpriseScale: '中型企业',
      establishedDate: '2016-05-20',
      productCategory: '智能检测装备',
      applicationDomains: ['智能制造', '半导体与电子信息', '智能制造'],
      annualRevenueWan: 12580.5,
      batchCapacityUnits: '',
      coreSpecSummary: '测量范围 0~100 MPa，准确度等级 0.02 级，符合 GB/T 15478 标准。',
    },
    files: [{ fileId: VALID_FILE_UUID_1, fieldId: 'qualificationFiles' }],
    previousReceipt: 'F261217-8K4M9P2Q1R',
  };
}

describe('Contract 2 & Isomorphic Template Validator (shared/template.ts & shared/validator.ts)', () => {
  it('covers all 8 FieldTypes in FORM_TEMPLATE and designates companyName as isPrimaryLabel', () => {
    const types = new Set(FORM_TEMPLATE.fields.map((f) => f.type));
    expect(types).toEqual(
      new Set(['text', 'textarea', 'number', 'radio', 'checkbox', 'select', 'date', 'file']),
    );

    const primary = getPrimaryLabelField(FORM_TEMPLATE);
    expect(primary?.id).toBe('companyName');
    expect(extractPrimaryLabel(FORM_TEMPLATE, { companyName: ' 华测传感技术有限公司 ' })).toBe(
      '华测传感技术有限公司',
    );
  });

  it('validates and normalizes a complete valid payload while keeping optional empty number as null (NEVER 0)', () => {
    const result = validateSubmissionPayload(FORM_TEMPLATE, makeValidPayload());
    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.data.answers.companyName).toBe('北京远航精密计量仪器股份有限公司');
    expect(result.data.answers.applicationDomains).toEqual(['智能制造', '半导体与电子信息']);
    expect(result.data.answers.annualRevenueWan).toBe(12580.5);
    expect(result.data.answers.batchCapacityUnits).toBeNull();
    expect(result.data.previousReceipt).toBe('F261217-8K4M9P2Q1R');
  });

  it('enforces number min, max, and decimal precision (including string inputs and IEEE-754 floats)', () => {
    const tooManyDecimals = makeValidPayload();
    tooManyDecimals.answers.annualRevenueWan = 12.345;
    const res1 = validateSubmissionPayload(FORM_TEMPLATE, tooManyDecimals);
    expect(res1.success).toBe(false);
    if (!res1.success) {
      expect(res1.fieldErrors.annualRevenueWan).toMatch(/^错误：.*最多保留 2 位小数/);
    }

    const nonIntegerForIntField = makeValidPayload();
    (nonIntegerForIntField.answers as Record<string, unknown>).batchCapacityUnits = '15.5';
    const res2 = validateSubmissionPayload(FORM_TEMPLATE, nonIntegerForIntField);
    expect(res2.success).toBe(false);
    if (!res2.success) {
      expect(res2.fieldErrors.batchCapacityUnits).toMatch(/^错误：.*必须为整数/);
    }

    const negativeRevenue = makeValidPayload();
    negativeRevenue.answers.annualRevenueWan = -0.01;
    const res3 = validateSubmissionPayload(FORM_TEMPLATE, negativeRevenue);
    expect(res3.success).toBe(false);
    if (!res3.success) {
      expect(res3.fieldErrors.annualRevenueWan).toMatch(/^错误：.*不能小于 0/);
    }
  });

  it('validates real Gregorian calendar dates and rejects 2026-02-29 or 2026/05/20', () => {
    expect(isValidIsoCalendarDate('2024-02-29')).toBe(true);
    expect(isValidIsoCalendarDate('2026-02-29')).toBe(false);
    expect(isValidIsoCalendarDate('2026-04-31')).toBe(false);
    expect(isValidIsoCalendarDate('2026/05/20')).toBe(false);

    const badDate = makeValidPayload();
    badDate.answers.establishedDate = '2026-02-29';
    const res = validateSubmissionPayload(FORM_TEMPLATE, badDate);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.fieldErrors.establishedDate).toMatch(/^错误：/);
    }
  });

  it('rejects out-of-enum options for radio, select, and checkbox', () => {
    const payload = makeValidPayload();
    payload.answers.enterpriseScale = '超大型跨国集团';
    payload.answers.applicationDomains = ['智能制造', '未知领域'];
    const res = validateSubmissionPayload(FORM_TEMPLATE, payload);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.fieldErrors.enterpriseScale).toMatch(/^错误：/);
      expect(res.fieldErrors.applicationDomains).toMatch(/^错误：/);
    }
  });

  it('enforces file required, maxCount, UUIDv4 format, and rejects cross-field non-file fieldId', () => {
    const noFiles = makeValidPayload();
    noFiles.files = [];
    const resEmpty = validateSubmissionPayload(FORM_TEMPLATE, noFiles);
    expect(resEmpty.success).toBe(false);
    if (!resEmpty.success) {
      expect(resEmpty.fieldErrors.qualificationFiles).toMatch(/^错误：请上传/);
    }

    const tooManyFiles = makeValidPayload();
    tooManyFiles.files = [
      { fileId: VALID_FILE_UUID_1, fieldId: 'qualificationFiles' },
      { fileId: VALID_FILE_UUID_2, fieldId: 'qualificationFiles' },
      { fileId: VALID_FILE_UUID_3, fieldId: 'qualificationFiles' },
      { fileId: VALID_FILE_UUID_4, fieldId: 'qualificationFiles' },
    ];
    const resOverflow = validateSubmissionPayload(FORM_TEMPLATE, tooManyFiles);
    expect(resOverflow.success).toBe(false);
    if (!resOverflow.success) {
      expect(resOverflow.fieldErrors.qualificationFiles).toMatch(/^错误：.*最多只能上传 3 个/);
    }

    const crossField = makeValidPayload();
    crossField.files = [{ fileId: VALID_FILE_UUID_1, fieldId: 'companyName' }];
    const resCross = validateSubmissionPayload(FORM_TEMPLATE, crossField);
    expect(resCross.success).toBe(false);
    if (!resCross.success) {
      expect(resCross.fieldErrors.companyName).toMatch(/^错误：.*不是有效的附件题/);
    }
  });

  it('supports seamless dynamic template replacement with zero hardcoded field names', () => {
    const customTemplate: FormTemplate = {
      templateId: 'custom-2-field',
      defaultSlug: 'custom-2026',
      title: '极简测试表',
      subtitle: '',
      fields: [
        { id: 'orgTitle', label: '单位名称', type: 'text', required: true, excelColumn: '单位名称', isPrimaryLabel: true },
        { id: 'sensorCount', label: '传感器数量', type: 'number', required: false, precision: 0, excelColumn: '传感器数量' },
      ],
    };

    const res = validateSubmissionPayload(customTemplate, {
      answers: { orgTitle: '中科传感实验室', sensorCount: '42' },
      files: [],
    });
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.answers).toEqual({ orgTitle: '中科传感实验室', sensorCount: 42 });
    }
  });
});
