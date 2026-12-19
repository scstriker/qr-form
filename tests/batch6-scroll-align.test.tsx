// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILL_GUIDE_EXAMPLES, FORM_TEMPLATE } from '../shared/template';
import { FillPage } from '../src/fill/FillPage';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function installShims(width = 1280): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'innerWidth', {
    writable: true,
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    writable: true,
    configurable: true,
    value: 800,
  });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => {
      const minMatch = /min-width:\s*(\d+)px/.exec(query);
      const maxMatch = /max-width:\s*(\d+)px/.exec(query);
      let matches = false;
      if (minMatch && minMatch[1]) {
        matches = window.innerWidth >= Number(minMatch[1]);
      } else if (maxMatch && maxMatch[1]) {
        matches = window.innerWidth <= Number(maxMatch[1]);
      }
      return {
        matches,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      };
    },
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
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(performance.now());
    return 1;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
}

function renderAntd(ui: React.ReactElement) {
  return render(
    <ConfigProvider locale={zhCN} theme={{ token: { motion: false } }}>
      {ui}
    </ConfigProvider>,
  );
}

function mockOpenFormFetch() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    return new Response(
      JSON.stringify({
        slug: 'instrument-survey-2026',
        title: FORM_TEMPLATE.title,
        subtitle: '',
        notice: '',
        isOpen: true,
        closesAt: null,
        serverTime: 1_797_699_900,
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
}

async function enterWholeStep2() {
  window.history.replaceState(null, '', '/f/instrument-survey-2026?side=whole');
  await act(async () => {
    renderAntd(<FillPage slug="instrument-survey-2026" />);
  });
  await act(async () => {
    fireEvent.change(document.getElementById('field-enterprise')!, {
      target: { value: '上海联影医疗科技股份有限公司' },
    });
    fireEvent.change(document.getElementById('field-contactName')!, {
      target: { value: '张工' },
    });
    fireEvent.change(document.getElementById('field-phone')!, {
      target: { value: '13900139000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
  });
}

async function enterPartStep2() {
  window.history.replaceState(null, '', '/f/instrument-survey-2026?side=part');
  await act(async () => {
    renderAntd(<FillPage slug="instrument-survey-2026" />);
  });
  await act(async () => {
    fireEvent.change(document.getElementById('field-enterprise')!, {
      target: { value: '奕瑞科技股份有限公司' },
    });
    fireEvent.change(document.getElementById('field-contactName')!, {
      target: { value: '李工' },
    });
    fireEvent.change(document.getElementById('field-phone')!, {
      target: { value: '13700137000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
  });
}

describe('Batch 6 (TDD): 滚动跟随、水平内容对齐、高对比高亮与示例补齐', () => {
  beforeEach(() => {
    installShims(1280);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('1. CSS 断点降至 860px、动态 --itei-sticky-top、零违规字号/字重/左侧粗条，且 src/fill 零持久化写入', () => {
    const appCss = readRepoFile('src/styles/app.css');
    expect(appCss).toMatch(/@media\s*\(min-width:\s*860px\)[\s\S]*?\.itei-container--form-wide/);
    expect(appCss).toMatch(/@media\s*\(min-width:\s*860px\)[\s\S]*?\.itei-fill-workbench--expanded/);
    expect(appCss).toMatch(/top:\s*var\(--itei-sticky-top,\s*122px\)/);
    expect(appCss).toMatch(/\.itei-guide-active-badge\b/);
    expect(appCss).toMatch(/\.itei-guide-table--has-active\b/);
    expect(appCss).toMatch(/\.itei-field--guide-active\b/);

    expect(appCss).not.toMatch(/box-shadow:\s*inset\s+3px/);
    expect(appCss).not.toMatch(/border-left:\s*var\(--border-accent\)/);
    expect(appCss).not.toMatch(/border-left:\s*4px\s+solid/);

    const fillDir = path.join(REPO_ROOT, 'src/fill');
    for (const file of fs.readdirSync(fillDir)) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      const content = fs.readFileSync(path.join(fillDir, file), 'utf8');
      expect(content).not.toMatch(/\.setItem\s*\(/);
    }
  });

  it('2. 补齐整机配套示例 evidence 与整机/部件 evidenceZipExample，且在右侧示例表完整渲染', async () => {
    expect(FILL_GUIDE_EXAMPLES.whole.subformExamples?.[0]?.fields.evidence.trim().length).toBeGreaterThan(0);
    expect(FILL_GUIDE_EXAMPLES.whole.subformExamples?.[1]?.fields.evidence.trim().length).toBeGreaterThan(0);
    expect(FILL_GUIDE_EXAMPLES.whole.evidenceZipExample?.trim().length).toBeGreaterThan(0);
    expect(FILL_GUIDE_EXAMPLES.part.evidenceZipExample?.trim().length).toBeGreaterThan(0);

    mockOpenFormFetch();
    await enterWholeStep2();

    const guideAside = screen.getByRole('complementary', { name: '填写参考示例' });
    expect(guideAside.querySelector('tr[data-guide-key="evidenceZip"]')).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(guideAside).getByRole('button', { name: '配套部件示例' }));
    });
    expect(guideAside.querySelector('tr[data-guide-key="evidence"]')).toBeTruthy();
    expect(guideAside.querySelector('tr[data-guide-key="evidenceZip"]')).toBeTruthy();

    await act(async () => {
      fireEvent.focus(document.getElementById('field-files')!);
    });
    const zipRow = guideAside.querySelector('tr[data-guide-key="evidenceZip"]');
    expect(zipRow?.classList.contains('is-focused')).toBe(true);
    expect(zipRow?.textContent).toContain('当前对应示例');

    cleanup();
    await enterPartStep2();
    const partAside = screen.getByRole('complementary', { name: '填写参考示例' });
    expect(partAside.querySelector('tr[data-guide-key="evidenceZip"]')).toBeTruthy();
  });

  it('3. 860px 窄屏笔记本默认展开双栏示例，859px 移动视口默认折叠', async () => {
    mockOpenFormFetch();
    installShims(860);
    await enterWholeStep2();
    expect(document.querySelector('.itei-fill-workbench--expanded')).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: '填写参考示例' })).getByRole('button', { name: '收起示例' })).toBeTruthy();

    cleanup();
    installShims(859);
    await enterWholeStep2();
    expect(document.querySelector('.itei-fill-workbench--expanded')).toBeNull();
    expect(within(screen.getByRole('complementary', { name: '填写参考示例' })).getByRole('button', { name: '展开填写参考示例' })).toBeTruthy();
  });

  it('4. 聚焦联动高亮（左侧 .itei-field--guide-active + 右侧徽章与其余行降噪）及医院侧兼容', async () => {
    mockOpenFormFetch();
    await enterWholeStep2();

    const intlInput = document.getElementById('field-whole-intl')!;
    await act(async () => {
      fireEvent.focus(intlInput);
    });

    const guideAside = screen.getByRole('complementary', { name: '填写参考示例' });
    const table = guideAside.querySelector('table.itei-guide-table')!;
    expect(table.classList.contains('itei-guide-table--has-active')).toBe(true);
    const focusedRow = table.querySelector('tr[data-guide-key="intl"]')!;
    expect(focusedRow.classList.contains('is-focused')).toBe(true);
    expect(focusedRow.querySelector('.itei-guide-active-badge')?.textContent).toBe('当前对应示例');
    expect(intlInput.closest('.itei-field')?.classList.contains('itei-field--guide-active')).toBe(true);

    // 医院侧聚焦兼容
    cleanup();
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=hospital');
    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });
    await act(async () => {
      fireEvent.change(document.getElementById('field-hospitalName')!, {
        target: { value: '北京协和医院' },
      });
      fireEvent.change(document.getElementById('field-department')!, {
        target: { value: '放射科' },
      });
      fireEvent.change(document.getElementById('field-expertName')!, {
        target: { value: '陈主任' },
      });
      fireEvent.change(document.getElementById('field-title')!, {
        target: { value: '主任医师' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '010-69156114' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    const eqInput = document.getElementById('field-demands-0-equipmentName')!;
    await act(async () => {
      fireEvent.focus(eqInput);
    });
    const hospAside = screen.getByRole('complementary', { name: '填写参考示例' });
    const hospRow = hospAside.querySelector('tr[data-guide-key="equipmentName"]')!;
    expect(hospRow.classList.contains('is-focused')).toBe(true);
    expect(hospRow.querySelector('.itei-guide-active-badge')?.textContent).toBe('当前对应示例');
  });

  it('5. 动态测量 .itei-header-wrap 高度写入 --itei-sticky-top，并支持水平对齐位移与 Scroll-Spy 自动切 Tab', async () => {
    mockOpenFormFetch();
    await enterWholeStep2();

    const headerWrap = document.querySelector<HTMLElement>('.itei-header-wrap')!;
    Object.defineProperty(headerWrap, 'offsetHeight', { configurable: true, value: 118 });

    const workbench = document.querySelector<HTMLElement>('.itei-fill-workbench')!;
    const aside = screen.getByRole('complementary', { name: '填写参考示例' });
    const body = aside.querySelector<HTMLElement>('.itei-guide-aside__body')!;

    // 添加一条配套部件用于验证 Scroll-Spy 自动切换 subform Tab
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加配套部件' }));
    });

    const makeRect = (top: number, height: number): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 300,
        width: 300,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const getCurrentShift = () => {
      const m = /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(aside.style.transform || '');
      return m && m[1] ? Number(m[1]) : 0;
    };

    vi.spyOn(workbench, 'getBoundingClientRect').mockReturnValue(makeRect(100, 1800));
    vi.spyOn(aside, 'getBoundingClientRect').mockImplementation(() => makeRect(134 + getCurrentShift(), 480));
    vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => makeRect(190 + getCurrentShift(), 420));

    // 默认所有字段先放到视口外，仅将 subforms.0.techItem 放在阅读焦点线附近
    workbench.querySelectorAll<HTMLElement>('[data-guide-target]').forEach((el) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(makeRect(-500, 80));
    });
    const subTechField = workbench.querySelector<HTMLElement>(
      '[data-guide-field-id="field-subforms-0-techItem"]',
    )!;
    const subTechInput = document.getElementById('field-subforms-0-techItem')!;
    vi.spyOn(subTechField, 'getBoundingClientRect').mockReturnValue(makeRect(320, 80));
    vi.spyOn(subTechInput, 'getBoundingClientRect').mockReturnValue(makeRect(350, 44));

    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
    });

    expect(workbench.style.getPropertyValue('--itei-sticky-top')).toBe('134px');
    const subRow = aside.querySelector<HTMLElement>('tr[data-guide-key="techItem"]')!;
    expect(subRow.classList.contains('is-focused')).toBe(true);
    // 确认自动切换到了配套部件示例（内容含“DSA数字平板探测器”）
    expect(aside.textContent).toContain('DSA数字平板探测器');

    // 验证当左侧输入框低于右侧示例行自然位置时，计算并应用 translateY 位移
    const subTd = subRow.querySelector<HTMLElement>('td')!;
    vi.spyOn(subTd, 'getBoundingClientRect').mockImplementation(() => makeRect(210 + getCurrentShift(), 40));
    vi.spyOn(subTechInput, 'getBoundingClientRect').mockReturnValue(makeRect(410, 44));

    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(aside.style.transform).toBe('translateY(200px)');
  });
});
