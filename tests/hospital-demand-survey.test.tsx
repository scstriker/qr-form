// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import * as ExcelJSNamespace from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FORM_TEMPLATE,
  HOSPITAL_SOURCE_EXCEL_HEADERS,
  isMedicalSubmissionAnswers,
  extractPrimaryLabel,
} from '../shared/template';
import {
  validateStep1Registration,
  validateSubmissionPayload,
} from '../shared/validator';
import { AdminPage } from '../src/admin/AdminPage';
import {
  exportHospitalSideExcel,
  exportPartSideExcel,
  exportWholeSideExcel,
} from '../src/admin/exporters';
import { HOSPITAL_EXCEL_FILENAME } from '../src/admin/utils/export-core';
import { FillPage } from '../src/fill/FillPage';
import worker from '../worker/src/index';
import { createTestHarness } from './helpers/mock-cf-env';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

function renderWithAntd(ui: React.ReactElement) {
  return render(
    <ConfigProvider locale={zhCN} theme={{ token: { motion: false } }}>
      {ui}
    </ConfigProvider>,
  );
}

function installDomShims(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }
  window.scrollTo = (() => {}) as typeof window.scrollTo;
}

describe('医院侧《高端医疗装备需求调研表.xlsx》同构契约、双通道首页与全栈三表导出闭环', () => {
  beforeEach(() => {
    installDomShims();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('1. 严格对齐《高端医疗装备需求调研表.xlsx》13 列原始表头，校验固话/手机、暂未配置免填与跨主体零污染', () => {
    expect(HOSPITAL_SOURCE_EXCEL_HEADERS).toEqual([
      '序号',
      '所在单位',
      '临床科室',
      '专家姓名',
      '职务职称',
      '联系电话',
      '您认为哪些高端医疗装备还需要攻关（一个装备按照一行填写）',
      '解决何种重大疾病？',
      '您当前使用的装备是进口还是国产',
      '品牌及装机年份',
      '该装备存在哪些问题',
      '对未来攻关的高端医疗装备具体功能和性能要求',
      '装备攻关后是否愿意在临床上试用及推广',
    ]);

    // Step 1 支持医院座机（含分机）与 11 位手机，但拒绝企业侧填入座机
    const step1Landline = validateStep1Registration({
      enterpriseType: 'hospital',
      hospitalName: '  中国医学科学院北京协和医院  ',
      department: '  放射科 ',
      expertName: ' 李主任 ',
      title: ' 科主任 / 主任医师 ',
      phone: '010-69156114',
    });
    expect(step1Landline.success).toBe(true);
    if (step1Landline.success && step1Landline.data.enterpriseType === 'hospital') {
      expect(step1Landline.data.hospitalName).toBe('中国医学科学院北京协和医院');
      expect(step1Landline.data.phone).toBe('010-69156114');
    }

    const enterpriseWithLandline = validateStep1Registration({
      enterpriseType: 'whole',
      enterprise: '某某医疗装备公司',
      contactName: '张工',
      phone: '010-69156114',
    });
    expect(enterpriseWithLandline.success).toBe(false);

    // 完整医院侧提交：包含 1 项“进口”装备 + 1 项“暂未配置”装备（免填品牌年份与现存问题）
    const validHospital = validateSubmissionPayload(FORM_TEMPLATE, {
      answers: {
        enterpriseType: 'hospital',
        hospitalName: '中国医学科学院北京协和医院',
        department: '放射科',
        expertName: '李教授',
        title: '主任医师',
        phone: '13910002000',
        demands: [
          {
            equipmentName: '光子计数能谱CT',
            targetDisease: '冠脉微血管病变及早期肺结节精准定性诊断',
            currentOrigin: '进口',
            brandAndYear: '西门子 2023年',
            existingProblems: '核心探测器探测器晶体依赖进口，设备购置及维保成本极高',
            futureRequirements: '空间分辨率≤0.2mm，多能谱物质分离精度提升并降低辐射剂量40%以上',
            willingToTrial: '愿意',
          },
          {
            equipmentName: '床旁移动式脑磁图仪',
            targetDisease: '重症脑卒中与难治性癫痫灶术前无创定位',
            currentOrigin: '暂未配置',
            brandAndYear: '   ',
            existingProblems: '',
            futureRequirements: '常温原子磁力计阵列，无需液氦维护，可在普通病房屏蔽环境下工作',
            willingToTrial: '视情况而定',
          },
        ],
      },
      files: [],
    });

    expect(validHospital.success).toBe(true);
    if (validHospital.success) {
      expect(isMedicalSubmissionAnswers(validHospital.data.answers)).toBe(true);
      expect(extractPrimaryLabel(FORM_TEMPLATE, validHospital.data.answers)).toBe(
        '中国医学科学院北京协和医院',
      );
      if (validHospital.data.answers.enterpriseType === 'hospital') {
        expect(validHospital.data.answers.demands).toHaveLength(2);
        expect(validHospital.data.answers.demands[1]?.brandAndYear).toBe('');
        expect(validHospital.data.answers.demands[1]?.existingProblems).toBe('');
      }
    }

    // 当 currentOrigin 为“进口”但漏填品牌及装机年份、或混入企业侧字段/ZIP 附件时精确报错拒绝
    const pollutedHospital = validateSubmissionPayload(FORM_TEMPLATE, {
      answers: {
        enterpriseType: 'hospital',
        hospitalName: '北京某三甲医院',
        department: '心内科',
        expertName: '王主任',
        title: '主任医师',
        phone: '13800138000',
        productName: '跨侧污染企业产品名',
        demands: [
          {
            equipmentName: '血管内光学相干断层扫描仪（OCT）',
            targetDisease: '急性冠脉综合征斑块破裂评估',
            currentOrigin: '进口',
            brandAndYear: '',
            existingProblems: '导管耗材昂贵',
            futureRequirements: '集成FFR功能一体化成像',
            willingToTrial: '愿意',
          },
        ],
      },
      files: [
        {
          fileId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          fieldId: 'evidenceZip',
        },
      ],
    });

    expect(pollutedHospital.success).toBe(false);
    if (!pollutedHospital.success) {
      expect(pollutedHospital.fieldErrors.productName).toMatch(/不允许包含字段/);
      expect(pollutedHospital.fieldErrors.files).toMatch(/不支持上传压缩包/);
      expect(pollutedHospital.fieldErrors['demands.0.brandAndYear']).toMatch(/品牌及装机年份/);
    }
  });

  it('2. 首页双通道分流、?side=hospital 直达预选、多装备折叠展开与跨通道切换防误丢确认', async () => {
    const submittedPayloads: unknown[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/submit') && init?.method === 'POST') {
        submittedPayloads.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({
            receipt: 'F261218-HOSP0001',
            seq: 301,
            submittedAt: 1_797_639_900,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          slug: 'instrument-survey-2026',
          title: FORM_TEMPLATE.title,
          subtitle: '',
          notice: '',
          isOpen: true,
          closesAt: null,
          serverTime: 1_797_639_800,
          template: FORM_TEMPLATE,
          quota: {
            quotaLimitBytes: 5_000_000_000,
            remainingBytes: 4_900_000_000,
            canUpload: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    // 验证 ?side=hospital 二维码直达时自动预选“医疗机构”，标题切换为“高端医疗装备需求调研”，步骤2切换为“需求信息”，但所有文本输入全空
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=hospital');

    await act(async () => {
      renderWithAntd(<FillPage slug="instrument-survey-2026" />);
    });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('高端医疗装备需求调研');
    const stepNav = screen.getByRole('navigation', { name: '填报流程步骤' });
    expect(
      within(stepNav)
        .getAllByRole('button')
        .map((b) => b.textContent?.trim()),
    ).toEqual(['填报信息', '需求信息', '核对提交']);

    expect(document.body.textContent).toContain('当前填报主体：医疗机构');
    expect(
      screen.getByRole('link', { name: '下载高端医疗装备需求调研表' }).getAttribute('download'),
    ).toBe('高端医疗装备需求调研表.pdf');
    const hospitalInput = document.getElementById('field-hospitalName') as HTMLInputElement;
    expect(hospitalInput.value).toBe('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '切换填报主体' }));
    });
    expect((screen.getByLabelText('医疗机构') as HTMLInputElement).checked).toBe(true);

    // 填写医院专家信息后尝试误触切换为“整机企业”，应弹出防误丢确认框；点取消则保留医院填写内容
    await act(async () => {
      fireEvent.change(hospitalInput, { target: { value: '首都医科大学附属北京天坛医院' } });
      fireEvent.change(document.getElementById('field-department')!, {
        target: { value: '神经外科' },
      });
      fireEvent.change(document.getElementById('field-expertName')!, {
        target: { value: '赵教授' },
      });
      fireEvent.change(document.getElementById('field-title')!, {
        target: { value: '主任医师' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '010-59976611' },
      });
    });

    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    const switchDialog = screen.getByRole('dialog');
    expect(switchDialog.textContent).toContain('切换填报主体');
    await act(async () => {
      fireEvent.click(within(switchDialog).getByRole('button', { name: /取\s*消/ }));
    });
    expect((screen.getByLabelText('医疗机构') as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById('field-hospitalName') as HTMLInputElement).value).toBe(
      '首都医科大学附属北京天坛医院',
    );

    // 进入第 2 步需求信息：默认展开第 1 项攻关装备，且无企业侧 ZIP 上传控件
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    expect(document.getElementById('field-files')).toBeNull();

    await act(async () => {
      fireEvent.change(document.getElementById('field-demands-0-equipmentName')!, {
        target: { value: '术中超高场移动磁共振成像系统' },
      });
      fireEvent.change(document.getElementById('field-demands-0-targetDisease')!, {
        target: { value: '脑胶质瘤精准边界切除与术中残余评估' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-currentOrigin')!).getByLabelText('进口'),
      );
      fireEvent.change(document.getElementById('field-demands-0-brandAndYear')!, {
        target: { value: '西门子 2020年' },
      });
      fireEvent.change(document.getElementById('field-demands-0-existingProblems')!, {
        target: { value: '导轨改造工程浩大，与神经导航系统数据接口封闭' },
      });
      fireEvent.change(document.getElementById('field-demands-0-futureRequirements')!, {
        target: { value: '轻量化自屏蔽设计，兼容常规手术床与国产神经外科手术机器人导航配准' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-willingToTrial')!).getByLabelText('愿意'),
      );
    });

    // 添加第 2 项装备（选“暂未配置”，品牌年份与存在问题留空）
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加攻关装备' }));
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-demands-1-equipmentName')!, {
        target: { value: '无液氦脑磁图功能成像系统' },
      });
      fireEvent.change(document.getElementById('field-demands-1-targetDisease')!, {
        target: { value: '癫痫致痫灶术前无创毫米级定位' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-1-currentOrigin')!).getByLabelText(
          '暂未配置',
        ),
      );
      fireEvent.change(document.getElementById('field-demands-1-futureRequirements')!, {
        target: { value: '128通道以上室温光泵原子磁力计，自动抑制环境工频干扰' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-1-willingToTrial')!).getByLabelText(
          '视情况而定',
        ),
      );
    });

    // 进入第 3 步核对并确认提交
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });

    const demandReview = screen.getByRole('region', { name: '装备需求核对' });
    expect(demandReview.textContent).toContain('术中超高场移动磁共振成像系统');
    expect(demandReview.textContent).toContain('无液氦脑磁图功能成像系统');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(screen.getByText('F261218-HOSP0001')).toBeTruthy();
    });

    expect(submittedPayloads).toHaveLength(1);
    const wire = submittedPayloads[0] as {
      answers: Record<string, unknown>;
      files: unknown[];
    };
    expect(wire.files).toEqual([]);
    expect(wire.answers.enterpriseType).toBe('hospital');
    expect(wire.answers.hospitalName).toBe('首都医科大学附属北京天坛医院');
    expect('enterprise' in wire.answers).toBe(false);
    expect('productName' in wire.answers).toBe(false);
    expect((wire.answers.demands as unknown[]).length).toBe(2);
  });

  it('3. 全栈 API -> D1 (0001~0003) -> 后台三主体筛选 -> 导出《高端医疗装备需求调研表.xlsx》与企业侧双表严格三向隔离', async () => {
    const harness = await createTestHarness();
    try {
      const adminToken = await harness.signAdminToken();

      const postSubmit = async (key: string, payload: unknown) =>
        worker.fetch(
          new Request(
            'https://form.sensor-cloud.org/api/v1/form/instrument-survey-2026/submit',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'CF-Connecting-IP': '203.0.113.18',
                'Idempotency-Key': key,
              },
              body: JSON.stringify(payload),
            },
          ),
          harness.env,
        );

      // 1) 提交整机企业 1 份
      const resWhole = await postSubmit('11111111-2222-4333-8444-555555555501', {
        answers: {
          enterpriseType: 'whole',
          enterprise: '上海联影医疗科技股份有限公司',
          contactName: '周工',
          phone: '13811112222',
          productName: '双C形臂血管造影X射线机',
          productType: '短板产品',
          whole: {
            techItem: '双C形臂DSA系统',
            indicator: '空间分辨率',
            intl: '西门子：≥5lp/mm',
            domestic: '联影：≥3.25lp/mm',
            goal2030: '≥4.8lp/mm',
            goal2035: '≥5.5lp/mm',
            evidence: '',
          },
          subforms: [],
        },
        files: [],
      });
      expect(resWhole.status).toBe(201);

      // 2) 提交零部件企业 1 份
      const resPart = await postSubmit('11111111-2222-4333-8444-555555555502', {
        answers: {
          enterpriseType: 'part',
          enterprise: '上海奕瑞光电子科技股份有限公司',
          contactName: '林工',
          phone: '13933334444',
          productName: '高帧速CMOS平板探测器',
          category: '关键零部件',
          supportingMachine: '血管造影X射线机',
          part: {
            techItem: '大面积低噪声CMOS平板探测器',
            indicator: '像素尺寸',
            intl: '美国Varex：≤100μm',
            domestic: '国内样机：≤120μm',
            goal2030: '≤95μm',
            goal2035: '≤75μm',
            evidence: '',
          },
        },
        files: [],
      });
      expect(resPart.status).toBe(201);

      // 3) 提交医院甲（2 项攻关装备，含座机前导 0 与公式注入防护测试）
      const resHospA = await postSubmit('11111111-2222-4333-8444-555555555503', {
        answers: {
          enterpriseType: 'hospital',
          hospitalName: '中国医学科学院北京协和医院',
          department: '放射科',
          expertName: '陈教授',
          title: '科主任 / 主任医师',
          phone: '010-69156114',
          demands: [
            {
              equipmentName: '光子计数能谱CT系统',
              targetDisease: '早期肺癌微小结节与冠脉钙化斑块定性诊断',
              currentOrigin: '进口',
              brandAndYear: '西门子 2023年',
              existingProblems: '=SUM(1,2) 进口维保合约昂贵且核心球管探测器备件周期长',
              futureRequirements: '亚毫米超高分辨成像，辐射剂量降低40%，开放科研原始数据接口',
              willingToTrial: '愿意',
            },
            {
              equipmentName: '超高场 7.0T 临床磁共振成像系统',
              targetDisease: '阿尔茨海默病与帕金森病早期脑微结构病变定量成像',
              currentOrigin: '暂未配置',
              brandAndYear: '',
              existingProblems: '',
              futureRequirements: '多核素全身与颅脑并行发射匀场，满足临床三类注册安全标准',
              willingToTrial: '视情况而定',
            },
          ],
        },
        files: [],
      });
      expect(resHospA.status).toBe(201);

      // 4) 提交医院乙（1 项攻关装备）
      const resHospB = await postSubmit('11111111-2222-4333-8444-555555555504', {
        answers: {
          enterpriseType: 'hospital',
          hospitalName: '四川大学华西医院',
          department: '重症医学科',
          expertName: '刘主任',
          title: '副主任医师',
          phone: '13688889999',
          demands: [
            {
              equipmentName: '长效抗凝便携式体外膜肺氧合系统（ECMO）',
              targetDisease: '急性呼吸窘迫综合征（ARDS）及心源性休克院际转运救治',
              currentOrigin: '进口与国产兼有',
              brandAndYear: '迈柯唯 2019年、迈瑞 2024年',
              existingProblems: '膜肺氧合器超7天血栓与血浆渗漏风险仍较高，转运续航受限',
              futureRequirements: '仿生抗凝涂层膜肺使用寿命≥14天，整机重量≤8kg支持救护车与航空转运',
              willingToTrial: '愿意',
            },
          ],
        },
        files: [],
      });
      expect(resHospB.status).toBe(201);

      // 桥接 fetch 到真实 Hono Worker 以验证管理后台与三本独立工作簿导出
      const workerAuthedFetch: typeof fetch = async (input, init) => {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const fullUrl = new URL(rawUrl, 'https://form.sensor-cloud.org').toString();
        const headers = new Headers(init?.headers);
        headers.set('Cf-Access-Jwt-Assertion', adminToken);
        headers.set('Origin', 'https://form.sensor-cloud.org');
        return worker.fetch(
          new Request(fullUrl, { ...init, headers }),
          harness.env,
        );
      };

      // 验证管理端 SQL 级筛选 ?enterpriseType=hospital 仅返回 2 条医院记录
      const hospListRes = await workerAuthedFetch(
        '/admin/api/v1/submissions?enterpriseType=hospital',
      );
      expect(hospListRes.status).toBe(200);
      const hospListBody = (await hospListRes.json()) as { items: Array<{ seq: number }> };
      expect(hospListBody.items.map((r) => r.seq)).toEqual([4, 3]);

      // 分别执行三本工作簿导出，断言三向严格隔离与原表 13 列逐字一致
      let hospBytes = new Uint8Array();
      let hospFileName = '';
      const hospExport = await exportHospitalSideExcel({
        fetchImpl: workerAuthedFetch,
        downloadImpl: (bytes, name) => {
          hospBytes = bytes;
          hospFileName = name;
        },
      });

      expect(hospFileName).toBe(HOSPITAL_EXCEL_FILENAME);
      expect(hospExport.submissionCount).toBe(2);
      expect(hospExport.rowCount).toBe(3); // 医院甲 2 项装备 + 医院乙 1 项装备 = 3 行

      const wholeExport = await exportWholeSideExcel({
        fetchImpl: workerAuthedFetch,
        downloadImpl: () => {},
      });
      expect(wholeExport.submissionCount).toBe(1);
      expect(wholeExport.rowCount).toBe(1);

      const partExport = await exportPartSideExcel({
        fetchImpl: workerAuthedFetch,
        downloadImpl: () => {},
      });
      expect(partExport.submissionCount).toBe(1);
      expect(partExport.rowCount).toBe(1);

      // 使用 ExcelJS 二进制回读《高端医疗装备需求调研表.xlsx》
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(hospBytes.buffer as ArrayBuffer);
      expect(wb.worksheets.map((ws) => ws.name)).toEqual(['数据汇总']);

      const ws = wb.getWorksheet('数据汇总')!;
      expect(ws.model.merges ?? []).toEqual([]); // 零合并单元格

      const actualHeaders: string[] = [];
      for (let c = 1; c <= 16; c += 1) {
        actualHeaders.push(String(ws.getRow(1).getCell(c).value ?? ''));
      }
      // 前 13 列（A1:M1）与用户提供的《高端医疗装备需求调研表.xlsx》原表完全一致
      expect(actualHeaders.slice(0, 13)).toEqual([...HOSPITAL_SOURCE_EXCEL_HEADERS]);
      expect(actualHeaders.slice(13)).toEqual(['提交编号', '回执号', '提交时间（北京时间）']);

      expect(ws.rowCount).toBe(4); // 1 表头 + 3 攻关装备行
      // 序号 1, 2, 3 连续递增，医院甲两项装备重复专家信息，固话前导 0 保留，公式前缀转义
      expect(ws.getRow(2).getCell(1).value).toBe(1);
      expect(ws.getRow(2).getCell(2).value).toBe('中国医学科学院北京协和医院');
      expect(ws.getRow(2).getCell(6).value).toBe('010-69156114');
      expect(ws.getRow(2).getCell(6).numFmt).toBe('@');
      expect(ws.getRow(2).getCell(7).value).toBe('光子计数能谱CT系统');
      expect(String(ws.getRow(2).getCell(11).value)).toMatch(/^'=SUM\(1,2\)/);
      expect(ws.getRow(2).getCell(14).value).toBe(3);

      expect(ws.getRow(3).getCell(1).value).toBe(2);
      expect(ws.getRow(3).getCell(2).value).toBe('中国医学科学院北京协和医院');
      expect(ws.getRow(3).getCell(7).value).toBe('超高场 7.0T 临床磁共振成像系统');
      expect(ws.getRow(3).getCell(9).value).toBe('暂未配置');
      expect(ws.getRow(3).getCell(10).value).toBe('');
      expect(ws.getRow(3).getCell(14).value).toBe(3);

      expect(ws.getRow(4).getCell(1).value).toBe(3);
      expect(ws.getRow(4).getCell(2).value).toBe('四川大学华西医院');
      expect(ws.getRow(4).getCell(7).value).toBe('长效抗凝便携式体外膜肺氧合系统（ECMO）');
      expect(ws.getRow(4).getCell(14).value).toBe(4);

      // 同时验证 AdminPage UI 医疗机构筛选按钮、导出医院侧按钮与只读详情抽屉渲染
      vi.spyOn(globalThis, 'fetch').mockImplementation(workerAuthedFetch);
      await act(async () => {
        renderWithAntd(<AdminPage />);
      });
      await waitFor(() => {
        expect(screen.getByText('中国医学科学院北京协和医院')).toBeTruthy();
        expect(screen.getByRole('button', { name: /导出 Excel/ })).toBeTruthy();
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /导出 Excel/ }));
      });
      expect(await screen.findByText('导出医院侧')).toBeTruthy();

      // 点击“中国医学科学院北京协和医院”所在行打开 AnswerDrawer，确认两项攻关装备只读完整展示
      await act(async () => {
        fireEvent.click(screen.getByText('中国医学科学院北京协和医院'));
      });
      await waitFor(() => {
        expect(screen.getByText(/攻关装备需求 1 · 光子计数能谱CT系统/)).toBeTruthy();
        expect(
          screen.getByText(/攻关装备需求 2 · 超高场 7.0T 临床磁共振成像系统/),
        ).toBeTruthy();
      });
    } finally {
      harness.cleanup();
    }
  });
});
