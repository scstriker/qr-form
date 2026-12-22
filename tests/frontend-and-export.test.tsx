// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import * as ExcelJSNamespace from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  PublicFormStatusResponse,
} from '../shared/schema-types';
import { FORM_TEMPLATE, MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import { AdminPage } from '../src/admin/AdminPage';
import { generateMedicalSideXlsxBytes } from '../src/admin/exporters';
import { FillPage } from '../src/fill/FillPage';

const ExcelJS =
  'Workbook' in ExcelJSNamespace
    ? ExcelJSNamespace
    : (ExcelJSNamespace as unknown as { default: typeof ExcelJSNamespace }).default;

function renderWithAntdMotionOff(ui: React.ReactElement) {
  return render(
    <ConfigProvider locale={zhCN} theme={{ token: { motion: false } }}>
      {ui}
    </ConfigProvider>,
  );
}

function ensureBrowserShims(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  if (typeof window.matchMedia !== 'function') {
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
  }

  if (typeof globalThis.ResizeObserver === 'undefined') {
    class MockResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: MockResizeObserver,
    });
  }

  if (typeof window.scrollTo !== 'function') {
    window.scrollTo = (() => {}) as typeof window.scrollTo;
  } else {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  }
}

function makePublicStatusResponse(
  overrides: Partial<PublicFormStatusResponse> = {},
): PublicFormStatusResponse {
  return {
    slug: 'instrument-survey-2026',
    title: FORM_TEMPLATE.title,
    subtitle: FORM_TEMPLATE.subtitle,
    notice: '',
    isOpen: true,
    closesAt: null,
    serverTime: 1_797_474_000,
    template: FORM_TEMPLATE,
    quota: {
      quotaLimitBytes: 5_000_000_000,
      remainingBytes: 4_800_000_000,
      canUpload: true,
    },
    ...overrides,
  };
}

async function flushTimersInAct(ms = 15): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function fillRequiredTechnicalInputs(
  prefix: string,
  values: {
    techItem?: string;
    indicator?: string;
    intl?: string;
    domestic?: string;
    goal2030?: string;
    goal2035?: string;
    evidence?: string;
  } = {},
): Promise<void> {
  const defaults = {
    techItem: values.techItem ?? '双C形臂血管造影X射线机核心系统',
    indicator: values.indicator ?? '空间分辨率\n像素尺寸\n图像采集速率',
    intl:
      values.intl ??
      '德国西门子ARTIS icono biplane：\n空间分辨率≥5lp/mm\n像素尺寸≤154μm',
    domestic:
      values.domestic ??
      '上海联影uAngio 960：\n空间分辨率≥3.25lp/mm\n图像采集速率30fps',
    goal2030: values.goal2030 ?? '空间分辨率≥4.8lp/mm\n像素尺寸≤130μm',
    goal2035: values.goal2035 ?? '空间分辨率≥5.5lp/mm\n像素尺寸≤100μm',
    evidence: values.evidence,
  };

  const entries: [string, string | undefined][] = [
    ['techItem', defaults.techItem],
    ['indicator', defaults.indicator],
    ['intl', defaults.intl],
    ['domestic', defaults.domestic],
    ['goal2030', defaults.goal2030],
    ['goal2035', defaults.goal2035],
    ['evidence', defaults.evidence],
  ];

  await act(async () => {
    for (const [key, val] of entries) {
      if (val === undefined) continue;
      const domId = `field-${prefix.replace(/\./g, '-')}-${key}`;
      const el = document.getElementById(domId) as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;
      if (!el) {
        throw new Error(`Missing technical input #${domId}`);
      }
      fireEvent.change(el, { target: { value: val } });
    }
  });
}

describe('高端医疗装备产品征集：三步零持久化填报流、防误丢切换与管理后台只读验收', () => {
  beforeEach(() => {
    ensureBrowserShims();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(async () => {
    await flushTimersInAct();
    cleanup();
    vi.restoreAllMocks();
  });

  it('首屏全空并清理旧草稿缓存、无编号三步流转、页内返回保留、空可选组省略、提交成功与 BFCache 全清空', async () => {
    // 预置旧版草稿与快照键，以及管理端列偏好键
    window.localStorage.setItem(
      'iteiform:draft:instrument-survey-2026:old',
      JSON.stringify({ answers: { companyName: '历史残留草稿企业' } }),
    );
    window.localStorage.setItem(
      'iteiform:v21:instrument-survey-2026:demo:snapshot',
      JSON.stringify({ receipt: 'OLD-SNAP' }),
    );
    window.localStorage.setItem('medequip.survey.legacy', 'stale-data');
    window.localStorage.setItem('iteiform:admin:columns', '["seq","enterprise"]');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (
        url.includes('/api/v1/form/instrument-survey-2026/submit') &&
        init?.method === 'POST'
      ) {
        return new Response(
          JSON.stringify({
            receipt: 'F261217-WHOLE0001',
            seq: 101,
            submittedAt: 1_797_474_600,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify(makePublicStatusResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });

    // 1. 旧版填报缓存自动清空，管理后台偏好键保留，首屏所有输入全空
    expect(window.localStorage.getItem('iteiform:draft:instrument-survey-2026:old')).toBeNull();
    expect(
      window.localStorage.getItem('iteiform:v21:instrument-survey-2026:demo:snapshot'),
    ).toBeNull();
    expect(window.localStorage.getItem('medequip.survey.legacy')).toBeNull();
    expect(window.localStorage.getItem('iteiform:admin:columns')).toBe('["seq","enterprise"]');

    // 首屏双通道未选主体时不提前暴露企业名称或医院输入框，三个单选卡均未选中
    expect(document.getElementById('field-enterprise')).toBeNull();
    expect(document.getElementById('field-hospitalName')).toBeNull();

    const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(3);
    expect(radios.every((r) => !r.checked)).toBe(true);

    // 2. 无编号三步栏：仅 填报信息 / 产品信息 / 核对提交，无 01/02 装饰编号，无自动保存文案
    const stepNav = screen.getByRole('navigation', { name: '填报流程步骤' });
    const stepButtons = within(stepNav).getAllByRole('button');
    expect(stepButtons.map((btn) => btn.textContent?.trim())).toEqual([
      '填报信息',
      '产品信息',
      '核对提交',
    ]);
    expect(document.body.textContent).not.toContain('自动保存');
    expect(document.body.textContent).not.toContain('恢复草稿');

    // 3. 第 1 步选择整机企业后同屏展开三项全空输入框并填写（验证手机号自动过滤非数字并截断至 11 位）
    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    expect(
      screen.getByRole('link', { name: '下载整机产品征集表' }).getAttribute('download'),
    ).toBe('整机产品征集表.pdf');
    expect(screen.queryByRole('link', { name: '下载配套零部件征集表' })).toBeNull();
    expect(document.body.textContent).toContain('如需打印填写，可下载空白模板。');
    expect(document.body.textContent).not.toContain('可先下载空白模板');
    const enterpriseInput = document.getElementById('field-enterprise') as HTMLInputElement;
    const contactInput = document.getElementById('field-contactName') as HTMLInputElement;
    const phoneInput = document.getElementById('field-phone') as HTMLInputElement;
    expect(enterpriseInput.value).toBe('');
    expect(contactInput.value).toBe('');
    expect(phoneInput.value).toBe('');

    await act(async () => {
      fireEvent.change(enterpriseInput, {
        target: { value: '北京联影精密医疗装备有限公司' },
      });
      fireEvent.change(contactInput, { target: { value: '张明远' } });
      fireEvent.change(phoneInput, { target: { value: '138-0013-8000999' } });
    });
    expect(phoneInput.value).toBe('13800138000');
    expect(window.localStorage.length).toBe(1); // 仅保留 iteiform:admin:columns，零本地持久化

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    // 4. 第 2 步直接看到产品名称输入框，无空列表占位，仅一处“添加配套部件”与一处 ZIP 上传按钮
    const productNameInput = document.getElementById('field-productName') as HTMLInputElement;
    expect(productNameInput).toBeTruthy();
    expect(productNameInput.value).toBe('');
    expect(document.body.textContent).not.toContain('暂无配套部件');
    expect(screen.getAllByRole('button', { name: /添加配套部件/ })).toHaveLength(1);
    expect(
      screen.getAllByRole('button', { name: '选择 ZIP 压缩包' }),
    ).toHaveLength(1);

    // 5. 填写产品名称后点“上一步”回第 1 步再进第 2 步，已填内容完整保留
    await act(async () => {
      fireEvent.change(productNameInput, {
        target: { value: '双C形臂血管造影X射线机' },
      });
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /上\s*一\s*步/ }));
    });
    expect((document.getElementById('field-enterprise') as HTMLInputElement).value).toBe(
      '北京联影精密医疗装备有限公司',
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    expect((document.getElementById('field-productName') as HTMLInputElement).value).toBe(
      '双C形臂血管造影X射线机',
    );

    // 6. 填完第 2 步（不添配套部件、不传 ZIP、证明材料留空）进入第 3 步核对提交
    await act(async () => {
      fireEvent.click(screen.getByLabelText('短板产品'));
    });
    await fillRequiredTechnicalInputs('whole', { evidence: '   ' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });

    // 核对页展示填报信息与产品信息，但自动省略空的“配套部件”组、“证明材料压缩包”组与空白“证明材料”行
    expect(screen.getByRole('region', { name: '填报信息核对' })).toBeTruthy();
    const productReviewRegion = screen.getByRole('region', { name: '产品信息核对' });
    expect(productReviewRegion.textContent).toContain('双C形臂血管造影X射线机');
    expect(productReviewRegion.textContent).toContain('未填写');
    expect(screen.queryByRole('region', { name: '配套部件核对' })).toBeNull();
    expect(screen.queryByRole('region', { name: '证明材料压缩包核对' })).toBeNull();

    // 7. 点击“确认提交”收到 201 回执后展示“提交成功”、回执号与“重新填报”
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(screen.getByText('提交成功')).toBeTruthy();
      expect(screen.getByText('F261217-WHOLE0001')).toBeTruthy();
      expect(screen.getByRole('button', { name: '重新填报' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '下载回执及完整表单（PDF）' })).toBeTruthy();
      expect(screen.getByText('请填报人务必下载！')).toBeTruthy();
    });
    expect(screen.queryByRole('navigation', { name: '填报流程步骤' })).toBeNull();

    // 点击“重新填报”弹出二次确认，点击“确认重新填报”后回到第 1 步且企业类型与企业名称全部清空
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新填报' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确认重新填报/ }));
    });

    expect(document.getElementById('field-enterprise')).toBeNull();
    const resetRadios = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    );
    expect(resetRadios.every((r) => !r.checked)).toBe(true);

    // 8. 模拟微信 BFCache 往返恢复 pageshow (persisted = true) 同样全部清空
    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    const resetEnterpriseInput = document.getElementById('field-enterprise') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(resetEnterpriseInput, { target: { value: 'BFCache临时输入公司' } });
    });
    expect(resetEnterpriseInput.value).toBe('BFCache临时输入公司');

    const bfcacheEvent = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(bfcacheEvent, 'persisted', { value: true });
    await act(async () => {
      window.dispatchEvent(bfcacheEvent);
    });

    expect(document.getElementById('field-enterprise')).toBeNull();
    expect(
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]')).every(
        (r) => !r.checked,
      ),
    ).toBe(true);
  });

  it('配套部件同类别多条折叠定位、非空删除确认、切换企业类型防误丢确认与独立部件无隐藏字段提交', async () => {
    const submittedPayloads: Record<string, unknown>[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (
        url.includes('/api/v1/form/instrument-survey-2026/submit') &&
        init?.method === 'POST'
      ) {
        submittedPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            receipt: 'F261217-PART0002',
            seq: 102,
            submittedAt: 1_797_475_000,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify(makePublicStatusResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });

    // 第 1 步选择整机企业进入第 2 步
    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '东软医疗系统股份有限公司' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '李工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13912345678' },
      });
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    // 填写整机主产品信息
    await act(async () => {
      fireEvent.change(document.getElementById('field-productName')!, {
        target: { value: '光子计数能谱CT系统' },
      });
      fireEvent.click(screen.getByLabelText('创新产品'));
    });
    await fillRequiredTechnicalInputs('whole');

    // 添加 2 条同类别（关键零部件）配套部件
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /添加配套部件/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /添加配套部件/ }));
    });

    await act(async () => {
      fireEvent.click(
        within(document.getElementById('field-subforms-0-category')!).getByLabelText('关键零部件'),
      );
      fireEvent.click(
        within(document.getElementById('field-subforms-1-category')!).getByLabelText('关键零部件'),
      );
    });

    await fillRequiredTechnicalInputs('subforms.0', {
      techItem: '大热容量液态金属轴承CT球管',
    });
    // 第 2 条配套故意留空 intl
    await fillRequiredTechnicalInputs('subforms.1', {
      techItem: '碲锌镉光子计数探测器模块',
      intl: '',
    });

    // 将 2 条配套全部收起折叠，核验折叠标题格式为“关键零部件 · ...”
    const collapseButtons = screen.getAllByRole('button', { name: '收起' });
    expect(collapseButtons).toHaveLength(2);
    await act(async () => {
      fireEvent.click(collapseButtons[0]!);
      fireEvent.click(collapseButtons[1]!);
    });

    expect(screen.getByText('关键零部件 · 大热容量液态金属轴承CT球管')).toBeTruthy();
    expect(screen.getByText('关键零部件 · 碲锌镉光子计数探测器模块')).toBeTruthy();
    expect(document.getElementById('field-subforms-1-intl')).toBeNull();

    // 点击“核对信息”：自动展开缺失 intl 的第 2 条配套并就近提示“错误：”
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
    await flushTimersInAct();

    expect(document.getElementById('field-subforms-0-intl')).toBeNull(); // 第 1 条无错保持折叠
    const expandedSubform2Intl = document.getElementById('field-subforms-1-intl');
    expect(expandedSubform2Intl).toBeTruthy();
    const subform2Card = expandedSubform2Intl!.closest('.itei-subform-card')!;
    expect(subform2Card.textContent).toMatch(/错误：.*国际当前先进指标水平/);

    // 删除非空配套部件时弹出确认框：取消则保留，确认删除则移除
    const deleteButtons = screen.getAllByRole('button', { name: '删除' });
    expect(deleteButtons).toHaveLength(2);

    await act(async () => {
      fireEvent.click(deleteButtons[1]!);
    });

    const deleteModal = screen
      .getByText('删除后将清除该配套部件已填写的所属环节与技术指标内容。')
      .closest('.ant-modal-content') as HTMLElement;
    expect(deleteModal).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(deleteModal).getByRole('button', { name: /取\s*消/ }));
    });
    expect(document.querySelectorAll('.itei-subform-card')).toHaveLength(2);

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '删除' })[1]!);
    });
    const deleteModalReopen = screen
      .getByText('删除后将清除该配套部件已填写的所属环节与技术指标内容。')
      .closest('.ant-modal-content') as HTMLElement;
    await act(async () => {
      fireEvent.click(
        within(deleteModalReopen).getByRole('button', { name: /确\s*认\s*删\s*除/ }),
      );
    });
    expect(document.querySelectorAll('.itei-subform-card')).toHaveLength(1);

    // 返回第 1 步尝试切换为“零部件企业”：弹出防误丢确认框
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /上\s*一\s*步/ }));
    });

    await act(async () => {
      fireEvent.click(screen.getByLabelText('零部件企业'));
    });
    const switchModal = screen
      .getByText(
        '切换为零部件企业将清除已填写的产品类型、整机技术指标及配套部件内容；企业信息、产品名称与已上传的证明材料压缩包将保留。',
      )
      .closest('.ant-modal-content') as HTMLElement;
    expect(switchModal).toBeTruthy();

    // 点击“取消”保持整机企业不变
    await act(async () => {
      fireEvent.click(within(switchModal).getByRole('button', { name: /取\s*消/ }));
    });
    expect((screen.getByLabelText('整机企业') as HTMLInputElement).checked).toBe(true);

    // 再次点击“零部件企业”并“确认切换”
    await act(async () => {
      fireEvent.click(screen.getByLabelText('零部件企业'));
    });
    const switchModalReopen = screen
      .getByText(
        '切换为零部件企业将清除已填写的产品类型、整机技术指标及配套部件内容；企业信息、产品名称与已上传的证明材料压缩包将保留。',
      )
      .closest('.ant-modal-content') as HTMLElement;
    await act(async () => {
      fireEvent.click(
        within(switchModalReopen).getByRole('button', { name: /确\s*认\s*切\s*换/ }),
      );
    });
    expect((screen.getByLabelText('零部件企业') as HTMLInputElement).checked).toBe(true);

    // 进入第 2 步零部件页：公共字段“产品名称”保留，填写部件但故意缺“配套整机”时不可进入核对页
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    expect((document.getElementById('field-productName') as HTMLInputElement).value).toBe(
      '光子计数能谱CT系统',
    );

    await act(async () => {
      fireEvent.change(document.getElementById('field-productName')!, {
        target: { value: '高速低噪声医疗CT模拟前端芯片' },
      });
      fireEvent.click(
        within(document.getElementById('field-category')!).getByLabelText('关键元器件（芯片级别）'),
      );
    });
    await fillRequiredTechnicalInputs('part', {
      techItem: '256通道低功耗CT模拟前端ASIC',
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
    await flushTimersInAct();

    // 缺少配套整机被拦截在第 2 步
    expect(screen.queryByRole('region', { name: '产品信息核对' })).toBeNull();
    const supportingWrap = document
      .getElementById('field-supportingMachine')!
      .closest('.itei-field')!;
    expect(supportingWrap.textContent).toMatch(/错误：.*配套整机/);

    // 补齐配套整机后进入核对页并提交，校验线上 JSON 绝不含整机侧隐藏字段
    await act(async () => {
      fireEvent.change(document.getElementById('field-supportingMachine')!, {
        target: { value: '超高端256排螺旋CT与光子计数CT整机' },
      });
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
    expect(screen.getByRole('region', { name: '产品信息核对' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(screen.getByText('F261217-PART0002')).toBeTruthy();
    });

    expect(submittedPayloads).toHaveLength(1);
    const sentAnswers = submittedPayloads[0]!.answers as Record<string, unknown>;
    expect(sentAnswers.enterpriseType).toBe('part');
    expect(sentAnswers.category).toBe('关键元器件（芯片级别）');
    expect(sentAnswers.supportingMachine).toBe('超高端256排螺旋CT与光子计数CT整机');
    expect('productType' in sentAnswers).toBe(false);
    expect('whole' in sentAnswers).toBe(false);
    expect('subforms' in sentAnswers).toBe(false);
  });

  it('后台界面、双独立工作簿导出与只读详情抽屉：展示 5 GB 容量剩余、清理 24 小时孤儿附件、企业类型筛选、双独立导出按钮与纯只读详情抽屉', async () => {
    const requestedUrls: string[] = [];

    const mockOverview: AdminOverviewResponse = {
      totalActive: 2,
      todayActive: 2,
      totalDeleted: 0,
      totalFileBytes: 1_250_000_000,
      quotaLimitBytes: 5_000_000_000,
      usedBytes: 1_250_000_000,
      reservedBytes: 0,
      remainingBytes: 3_750_000_000,
      orphanCandidateCount: 3,
      config: {
        slug: 'instrument-survey-2026',
        title: '高端医疗装备产品征集',
        notice: '',
        isOpen: true,
        closesAt: null,
        updatedAt: 1_797_474_000,
      },
    };

    const wholeRow: AdminSubmissionRow = {
      seq: 12,
      receipt: 'F261217-ADM0012',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1_797_474_500,
      deletedAt: null,
      answers: {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'whole',
        enterprise: '上海联影医疗科技股份有限公司',
        contactName: '周工',
        phone: '13811112222',
        productName: '双C形臂血管造影X射线机',
        productType: '短板产品',
        whole: {
          techItem: '双C形臂DSA整机系统',
          indicator: '空间分辨率\n动态范围',
          intl: '德国西门子ARTIS icono：5lp/mm',
          domestic: '联影uAngio 960：3.25lp/mm',
          goal2030: '空间分辨率≥4.5lp/mm',
          goal2035: '空间分辨率≥5.5lp/mm',
          evidence: '国家药监局注册证编号示例',
        },
        subforms: [
          {
            category: '关键零部件',
            techItem: 'DSA数字平板探测器',
            indicator: '像素尺寸\n最大帧速率',
            intl: '美国Varex PaxScan 3030X：≤194μm',
            domestic: '奕瑞Pluto 0909X：≤150μm',
            goal2030: '像素尺寸≤120μm',
            goal2035: '像素尺寸≤100μm',
            evidence: '',
          },
        ],
      },
      files: [
        {
          fileId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          fieldId: 'evidenceZip',
          ordinal: 0,
          originalName: '联影DSA证明材料包.zip',
          mimeType: 'application/zip',
          sizeBytes: 12_500_000,
        },
      ],
    };

    const partRow: AdminSubmissionRow = {
      seq: 11,
      receipt: 'F261217-ADM0011',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1_797_474_200,
      deletedAt: null,
      answers: {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'part',
        enterprise: '上海奕瑞光电子科技股份有限公司',
        contactName: '林工',
        phone: '13933334444',
        productName: '高帧速CMOS X射线探测器',
        category: '关键零部件',
        supportingMachine: '血管造影X射线机（DSA）',
        part: {
          techItem: '=SUM(1,2) 大面积CMOS平板探测器',
          indicator: '像素尺寸',
          intl: '美国Varex同级指标',
          domestic: '国内批量装机验证',
          goal2030: '≤100μm',
          goal2035: '≤85μm',
          evidence: '',
        },
      },
      files: [],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      requestedUrls.push(url);

      if (url.startsWith('/admin/api/v1/overview')) {
        return new Response(JSON.stringify(mockOverview), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.startsWith('/admin/api/v1/submissions')) {
        const parsedUrl = new URL(url, 'https://form.sensor-cloud.org');
        const filterType = parsedUrl.searchParams.get('enterpriseType');
        const allItems = [wholeRow, partRow];
        const filtered =
          filterType === 'whole' || filterType === 'part'
            ? allItems.filter((r) => r.answers.enterpriseType === filterType)
            : allItems;

        const listResp: AdminSubmissionsListResponse = {
          items: filtered,
          nextCursor: null,
          maxSeq: 12,
        };
        return new Response(JSON.stringify(listResp), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    await act(async () => {
      renderWithAntdMotionOff(<AdminPage />);
    });

    // 1. 断言 5 GB 容量面板、清理超 24 小时未绑定附件、企业类型筛选与两个独立导出按钮
    await waitFor(() => {
      expect(screen.getByText('上海联影医疗科技股份有限公司')).toBeTruthy();
    });

    const quotaSection = screen.getByRole('region', { name: '项目附件容量' });
    expect(quotaSection.textContent).toContain('剩余容量 3.75 GB');
    expect(quotaSection.textContent).toContain('总上限 5.00 GB');
    expect(
      screen.getByRole('button', { name: /清理过期未提交附件（3）/ }),
    ).toBeTruthy();

    expect(screen.getByText('全部类型')).toBeTruthy();
    expect(screen.getAllByText('整机企业').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('零部件企业').length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /导出 Excel/ }));
    });
    expect(await screen.findByText('导出整机侧')).toBeTruthy();
    expect(await screen.findByText('导出部件侧')).toBeTruthy();

    // 切换企业类型筛选为“整机企业”触发带 enterpriseType=whole 的查询
    const filterWholeRadio = document.querySelector<HTMLInputElement>(
      '.itei-admin-toolbar__filters input[type="radio"][value="whole"]',
    )!;
    await act(async () => {
      fireEvent.click(filterWholeRadio);
    });
    await waitFor(() => {
      expect(
        requestedUrls.some(
          (u) =>
            u.startsWith('/admin/api/v1/submissions') &&
            u.includes('enterpriseType=whole'),
        ),
      ).toBe(true);
    });

    // 2. 点击“查看详情”打开 AnswerDrawer，核验完整展示整机主产品与配套子表单且严格零编辑输入框
    const detailButtons = screen.getAllByRole('button', { name: '查看详情' });
    await act(async () => {
      fireEvent.click(detailButtons[0]!);
    });

    expect(screen.getByText('主产品信息')).toBeTruthy();
    expect(screen.getByText('配套部件 1 · 关键零部件')).toBeTruthy();

    const drawerBody = document.querySelector('.ant-drawer-body') as HTMLElement;
    expect(drawerBody).toBeTruthy();
    expect(drawerBody.textContent).toContain('双C形臂DSA整机系统');
    expect(drawerBody.textContent).toContain('德国西门子ARTIS icono：5lp/mm');
    expect(drawerBody.textContent).toContain('DSA数字平板探测器');
    expect(drawerBody.textContent).toContain('美国Varex PaxScan 3030X：≤194μm');
    expect(drawerBody.textContent).toContain('联影DSA证明材料包.zip');

    // 严格只读：详情抽屉内不得存在任何 input / textarea / select / contenteditable 编辑控件
    expect(
      drawerBody.querySelectorAll('input, textarea, select, [contenteditable="true"]'),
    ).toHaveLength(0);

    await act(async () => {
      cleanup();
    });

    // 3. 双独立工作簿 ExcelJS 二进制往返验证（整机侧主+子展开 2 行，部件侧独立 1 行且公式防注入生效）
    const wholeXlsx = await generateMedicalSideXlsxBytes(
      'whole',
      [wholeRow, partRow],
      'https://form.sensor-cloud.org',
    );
    const wholeWb = new ExcelJS.Workbook();
    await wholeWb.xlsx.load(
      wholeXlsx.buffer.slice(
        wholeXlsx.byteOffset,
        wholeXlsx.byteOffset + wholeXlsx.byteLength,
      ) as ArrayBuffer,
    );
    expect(wholeWb.worksheets.map((ws) => ws.name)).toEqual(['数据汇总', '附件索引']);
    expect(wholeWb.getWorksheet('数据汇总')!.rowCount).toBe(3); // 1 表头 + 1 整机行 + 1 配套行

    const partXlsx = await generateMedicalSideXlsxBytes(
      'part',
      [wholeRow, partRow],
      'https://form.sensor-cloud.org',
    );
    const partWb = new ExcelJS.Workbook();
    await partWb.xlsx.load(
      partXlsx.buffer.slice(
        partXlsx.byteOffset,
        partXlsx.byteOffset + partXlsx.byteLength,
      ) as ArrayBuffer,
    );
    const partSummaryWs = partWb.getWorksheet('数据汇总')!;
    expect(partSummaryWs.rowCount).toBe(2); // 1 表头 + 1 部件行（隔离整机侧）
    const row2Values = Array.from({ length: partSummaryWs.columnCount }, (_, i) =>
      String(partSummaryWs.getRow(2).getCell(i + 1).value ?? ''),
    );
    expect(row2Values.some((v) => v.startsWith("'=SUM(1,2)"))).toBe(true);
  });

  it('提交请求尚未返回时触发 BFCache pageshow 清空后，迟到的成功或失败响应均被丢弃且不会恢复上一份答卷', async () => {
    let resolveInFlightSubmit: ((res: Response) => void) | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (
        url.includes('/api/v1/form/instrument-survey-2026/submit') &&
        init?.method === 'POST'
      ) {
        return new Promise<Response>((resolve) => {
          resolveInFlightSubmit = resolve;
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });

    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '前一位填报企业机密名称' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '甲工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13800138000' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-productName')!, {
        target: { value: '机密光子计数CT样机' },
      });
      fireEvent.click(screen.getByLabelText('短板产品'));
    });
    await fillRequiredTechnicalInputs('whole');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });

    // 发起提交，但服务端响应仍挂起在途
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });
    expect(resolveInFlightSubmit).not.toBeNull();

    // 请求返回前触发浏览器 BFCache pageshow(persisted = true)，清空表单并轮换请求键
    const bfcacheEvent = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(bfcacheEvent, 'persisted', { value: true });
    await act(async () => {
      window.dispatchEvent(bfcacheEvent);
    });

    expect(document.getElementById('field-enterprise')).toBeNull();
    expect(screen.queryByText('提交成功')).toBeNull();

    // 旧请求迟到返回 201（模拟底层网络回调在恢复后才结算），绝不能恢复回执页或下载入口
    await act(async () => {
      resolveInFlightSubmit!(
        new Response(
          JSON.stringify({
            receipt: 'F261221-STALE0001',
            seq: 999,
            submittedAt: 1_797_800_999,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    expect(screen.queryByText('提交成功')).toBeNull();
    expect(screen.queryByText('F261221-STALE0001')).toBeNull();
    expect(
      screen.queryByRole('button', { name: '下载回执及完整表单（PDF）' }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain('前一位填报企业机密名称');
    expect(document.body.textContent).not.toContain('机密光子计数CT样机');
  });

  async function fillWholeEnterpriseToReview(productName: string): Promise<void> {
    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '跨会话竞态测试企业' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '乙工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13800138001' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-productName')!, {
        target: { value: productName },
      });
      fireEvent.click(screen.getByLabelText('短板产品'));
    });
    await fillRequiredTechnicalInputs('whole');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
  }

  function dispatchBfcacheRestore(): void {
    const bfcacheEvent = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(bfcacheEvent, 'persisted', { value: true });
    window.dispatchEvent(bfcacheEvent);
  }

  it('A1 keeps session-2 submitting locked when a late session-1 201/500/network settlement arrives after BFCache wipe', async () => {
    for (const late of ['201', '500', 'network'] as const) {
      cleanup();
      const pending: Array<{
        resolve: (res: Response) => void;
        reject: (err: Error) => void;
      }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          url.includes('/api/v1/form/instrument-survey-2026/submit') &&
          init?.method === 'POST'
        ) {
          return new Promise<Response>((resolve, reject) => {
            pending.push({ resolve, reject });
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(makePublicStatusResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      });

      await act(async () => {
        renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
      });
      await fillWholeEnterpriseToReview('会话一产品');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
      });
      expect(pending).toHaveLength(1);

      await act(async () => {
        dispatchBfcacheRestore();
      });
      await fillWholeEnterpriseToReview('会话二产品');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
      });
      expect(pending).toHaveLength(2);
      const session2Button = screen.getByRole('button', {
        name: /确\s*认\s*提\s*交/,
      }) as HTMLButtonElement;
      expect(session2Button.disabled).toBe(true);

      await act(async () => {
        if (late === 'network') {
          pending[0]!.reject(new Error('late network'));
        } else if (late === '500') {
          pending[0]!.resolve(
            new Response(JSON.stringify({ error: '错误：会话一服务器故障' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        } else {
          pending[0]!.resolve(
            new Response(
              JSON.stringify({
                receipt: 'F261221-STALE-A1',
                seq: 901,
                submittedAt: 1_797_800_901,
              }),
              { status: 201, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
      });

      expect(
        (screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(screen.queryByText('提交成功')).toBeNull();
      expect(screen.queryByText('F261221-STALE-A1')).toBeNull();
      expect(screen.queryByText('错误：会话一服务器故障')).toBeNull();
      expect(screen.queryByText(/网络连接中断或服务器未响应/)).toBeNull();
      vi.restoreAllMocks();
    }
  });

  it('A2 discards late 410/422 pollution after BFCache wipe and leaves the blank session open', async () => {
    for (const late of ['410', '422'] as const) {
      cleanup();
      let resolveInFlight: ((res: Response) => void) | null = null;
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          url.includes('/api/v1/form/instrument-survey-2026/submit') &&
          init?.method === 'POST'
        ) {
          return new Promise<Response>((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(makePublicStatusResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      });

      await act(async () => {
        renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
      });
      await fillWholeEnterpriseToReview('迟到错误产品');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
      });
      await act(async () => {
        dispatchBfcacheRestore();
      });

      await act(async () => {
        resolveInFlight!(
          new Response(
            JSON.stringify(
              late === '410'
                ? { error: '错误：当前征集已暂停或截止接收提交' }
                : {
                    error: '错误：部分字段未通过校验，请核对修正',
                    fieldErrors: { productName: '错误：产品名称无效' },
                  },
            ),
            {
              status: Number(late),
              headers: { 'Content-Type': 'application/json' },
            },
          ),
        );
      });

      expect(screen.queryByText('当前征集已截止或暂停接收填报提交。')).toBeNull();
      expect(screen.queryByText('错误：当前征集已暂停或截止接收提交')).toBeNull();
      expect(screen.queryByText('错误：产品名称无效')).toBeNull();
      expect(screen.queryByText('错误：部分字段未通过校验，请核对修正')).toBeNull();
      expect(screen.getByLabelText('整机企业')).toBeTruthy();
      vi.restoreAllMocks();
    }
  });

  it('A3 unlocks submit after a normal 422 or 409 and accepts a corrected 201 resubmit', async () => {
    for (const firstStatus of [422, 409] as const) {
      cleanup();
      let submitCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (
          url.includes('/api/v1/form/instrument-survey-2026/submit') &&
          init?.method === 'POST'
        ) {
          submitCount += 1;
          if (submitCount === 1) {
            return new Response(
              JSON.stringify(
                firstStatus === 422
                  ? {
                      error: '错误：部分字段未通过校验，请核对修正',
                      fieldErrors: { productName: '错误：请核对产品名称' },
                    }
                  : { error: '错误：提交冲突，请重试' },
              ),
              {
                status: firstStatus,
                headers: { 'Content-Type': 'application/json' },
              },
            );
          }
          return new Response(
            JSON.stringify({
              receipt: `F261221-A3-${firstStatus}`,
              seq: 800 + firstStatus,
              submittedAt: 1_797_800_800,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      await act(async () => {
        renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
      });
      await fillWholeEnterpriseToReview('待修正产品名称');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
      });
      if (firstStatus === 422) {
        await waitFor(() => {
          expect(document.getElementById('field-productName')).toBeTruthy();
        });
        expect(
          (screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(false);
        await act(async () => {
          fireEvent.change(document.getElementById('field-productName')!, {
            target: { value: '已修正产品名称' },
          });
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
        });
      } else {
        await waitFor(() => {
          expect(
            (screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }) as HTMLButtonElement)
              .disabled,
          ).toBe(false);
        });
      }
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
      });
      await waitFor(() => {
        expect(screen.getByText(`F261221-A3-${firstStatus}`)).toBeTruthy();
      });
      vi.restoreAllMocks();
    }
  });

  function statusUrlOf(input: RequestInfo | URL): string {
    return typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  }

  it('ignores a late closed public-status GET after BFCache wipe once a newer GET reopened the form', async () => {
    const pending: Array<(res: Response) => void> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (
        url.includes('/api/v1/form/instrument-survey-2026') &&
        !url.includes('/submit') &&
        init?.method !== 'POST'
      ) {
        return new Promise<Response>((resolve) => {
          pending.push(resolve);
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });
    const afterMount = pending.length;
    expect(afterMount).toBeGreaterThanOrEqual(1);

    await act(async () => {
      dispatchBfcacheRestore();
    });
    expect(pending.length).toBeGreaterThan(afterMount);

    await act(async () => {
      pending[pending.length - 1]!(
        new Response(JSON.stringify(makePublicStatusResponse({ isOpen: true })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByText('当前征集已截止或暂停接收填报提交。')).toBeNull();
      expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
    });

    await act(async () => {
      pending[0]!(
        new Response(JSON.stringify(makePublicStatusResponse({ isOpen: false })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    expect(screen.queryByText('当前征集已截止或暂停接收填报提交。')).toBeNull();
    expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
  });

  it('ignores a stale StrictMode public-status GET that returns isOpen:false after a newer open response', async () => {
    const pending: Array<(res: Response) => void> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (
        url.includes('/api/v1/form/instrument-survey-2026') &&
        !url.includes('/submit') &&
        init?.method !== 'POST'
      ) {
        return new Promise<Response>((resolve) => {
          pending.push(resolve);
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(
        <React.StrictMode>
          <FillPage slug="instrument-survey-2026" />
        </React.StrictMode>,
      );
    });
    expect(pending.length).toBeGreaterThanOrEqual(2);

    await act(async () => {
      pending[pending.length - 1]!(
        new Response(JSON.stringify(makePublicStatusResponse({ isOpen: true })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    await waitFor(() => {
      expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
    });

    await act(async () => {
      pending[0]!(
        new Response(JSON.stringify(makePublicStatusResponse({ isOpen: false })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    expect(screen.queryByText('当前征集已截止或暂停接收填报提交。')).toBeNull();
    expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
  });

  it('ignores a late public-status GET rejection after BFCache wipe once a newer GET reopened the form', async () => {
    const pending: Array<{
      resolve: (res: Response) => void;
      reject: (err: Error) => void;
    }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (
        url.includes('/api/v1/form/instrument-survey-2026') &&
        !url.includes('/submit') &&
        init?.method !== 'POST'
      ) {
        return new Promise<Response>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });
    const afterMount = pending.length;

    await act(async () => {
      dispatchBfcacheRestore();
    });
    expect(pending.length).toBeGreaterThan(afterMount);

    await act(async () => {
      pending[pending.length - 1]!.resolve(
        new Response(JSON.stringify(makePublicStatusResponse({ isOpen: true })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    await waitFor(() => {
      expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
    });

    await act(async () => {
      pending[0]!.reject(new Error('stale network'));
    });

    expect(
      screen.queryByText('错误：无法连接服务器读取表单状态，请检查网络后刷新重试'),
    ).toBeNull();
    expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
  });

  it('issues only one submit POST when Confirm Submit is double-clicked before isSubmitting re-renders', async () => {
    let postCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (url.includes('/submit') && init?.method === 'POST') {
        postCount += 1;
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });
    await fillWholeEnterpriseToReview('双击提交产品');

    const button = screen.getByRole('button', { name: /确\s*认\s*提\s*交/ });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(postCount).toBe(1);
    expect(
      (screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('locks the current session on 410 even when public status has not loaded yet', async () => {
    let postCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (url.includes('/submit') && init?.method === 'POST') {
        postCount += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: '错误：当前征集已暂停或截止接收提交' }), {
            status: 410,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (
        url.includes('/api/v1/form/instrument-survey-2026') &&
        !url.includes('/submit')
      ) {
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });
    await fillWholeEnterpriseToReview('状态未加载即截止产品');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(screen.getByText('错误：当前征集已暂停或截止接收提交')).toBeTruthy();
    });
    expect(screen.getByText('当前征集已截止或暂停接收填报提交。')).toBeTruthy();
    const confirm = screen.getByRole('button', {
      name: /确\s*认\s*提\s*交/,
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(postCount).toBe(1);
  });

  it('does not let a late wiped-session 410 close a new blank session whose status GET is still unloaded', async () => {
    let resolveInFlight: ((res: Response) => void) | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = statusUrlOf(input);
      if (url.includes('/submit') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveInFlight = resolve;
        });
      }
      if (
        url.includes('/api/v1/form/instrument-survey-2026') &&
        !url.includes('/submit')
      ) {
        return new Promise<Response>(() => {});
      }
      return Promise.resolve(
        new Response(JSON.stringify(makePublicStatusResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await act(async () => {
      renderWithAntdMotionOff(<FillPage slug="instrument-survey-2026" />);
    });
    await fillWholeEnterpriseToReview('迟到410产品');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });
    await act(async () => {
      dispatchBfcacheRestore();
    });

    await act(async () => {
      resolveInFlight!(
        new Response(JSON.stringify({ error: '错误：当前征集已暂停或截止接收提交' }), {
          status: 410,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    expect(screen.queryByText('当前征集已截止或暂停接收填报提交。')).toBeNull();
    expect(screen.queryByText('错误：当前征集已暂停或截止接收提交')).toBeNull();
    expect(screen.getByLabelText('整机企业')).toBeTruthy();
    expect((screen.getByLabelText('整机企业') as HTMLInputElement).disabled).toBe(false);
  });
});
