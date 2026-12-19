// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { AdminPage } from '../src/admin/AdminPage';
import { App } from '../src/App';
import { MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import type {
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
} from '../shared/schema-types';

const REPO_ROOT = path.resolve(__dirname, '..');

function renderAntd(ui: React.ReactElement) {
  return render(
    <ConfigProvider locale={zhCN} theme={{ token: { motion: false } }}>
      {ui}
    </ConfigProvider>,
  );
}

const SAMPLE_OVERVIEW: AdminOverviewResponse = {
  totalActive: 2,
  todayActive: 1,
  totalDeleted: 0,
  totalFileBytes: 0,
  quotaLimitBytes: 5_000_000_000,
  usedBytes: 0,
  reservedBytes: 0,
  remainingBytes: 5_000_000_000,
  orphanCandidateCount: 1,
  adminEmail: 'admin@itei.test',
  authMode: 'session',
  config: {
    slug: 'instrument-survey-2026',
    title: '高端医疗装备征集与需求调研',
    isOpen: true,
    closesAt: 1_893_455_999,
    notice: '',
    updatedAt: 1_797_700_000,
  },
};

const SAMPLE_ROW: AdminSubmissionRow = {
  seq: 1,
  receipt: 'F261219-LOG01',
  previousReceipt: null,
  status: 'active',
  submittedAt: 1_797_700_000,
  deletedAt: null,
  answers: {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'hospital',
    hospitalName: '测试医疗机构A',
    department: '放射科',
    expertName: '张医生',
    title: '主任医师',
    phone: '13800001111',
    demands: [
      {
        equipmentName: '光子计数CT',
        targetDisease: '冠心病',
        currentOrigin: '暂未配置',
        brandAndYear: '',
        existingProblems: '',
        futureRequirements: '高分辨成像',
        willingToTrial: '愿意',
      },
    ],
  },
  files: [],
};

describe('Batch 5 Frontend — /admin Senior-Accessible Login, Header Account & Session Expiry', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }),
      });
    }
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('1. 401 未登录时渲染居中登录卡片、密码显隐切换与前端校验，且隐藏管理顶栏按钮', async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calledUrls.push(url);
      if (url.startsWith('/admin/api/v1/overview') || url.startsWith('/admin/api/v1/submissions')) {
        return new Response(
          JSON.stringify({ code: 'MISSING_ACCESS_TOKEN', error: '请先登录管理后台' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    await act(async () => {
      renderAntd(<AdminPage />);
    });

    const heading = await screen.findByRole('heading', { name: '管理后台登录' });
    expect(heading).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Cloudflare Access 邮箱验证码登录' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'ITEINav 统一身份密码登录' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull();
    expect(screen.queryByRole('button', { name: /附件空间/ })).toBeNull();

    const emailInput = screen.getByLabelText('管理员邮箱') as HTMLInputElement;
    const pwdInput = screen.getByLabelText('登录密码') as HTMLInputElement;
    expect(emailInput.type).toBe('email');
    expect(emailInput.getAttribute('autocomplete')).toBe('username');
    expect(pwdInput.type).toBe('password');
    expect(pwdInput.getAttribute('autocomplete')).toBe('current-password');

    // 切换显示密码 / 隐藏密码
    const toggleBtn = screen.getByRole('button', { name: '显示密码' });
    fireEvent.click(toggleBtn);
    expect(pwdInput.type).toBe('text');
    expect(screen.getByRole('button', { name: '隐藏密码' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }));
    expect(pwdInput.type).toBe('password');

    // 无效邮箱校验
    fireEvent.change(emailInput, { target: { value: 'invalid-email' } });
    fireEvent.click(screen.getByRole('button', { name: '登录管理后台' }));
    const emailAlert = await screen.findByRole('alert');
    expect(emailAlert.textContent).toBe('错误：请输入有效的管理员邮箱');

    // 空密码校验
    fireEvent.change(emailInput, { target: { value: 'admin@itei.test' } });
    fireEvent.click(screen.getByRole('button', { name: '登录管理后台' }));
    const pwdAlert = await screen.findByRole('alert');
    expect(pwdAlert.textContent).toBe('错误：请输入登录密码');
    expect(calledUrls.some((u) => u.includes('/auth/login'))).toBe(false);
  });

  it('公开选择页和指定密码入口均不预读管理数据', async () => {
    const api = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected API call'));
    const previous = window.location.href;
    try {
      window.history.replaceState(null, '', '/login');
      renderAntd(<App />);
      expect(screen.getByRole('link', { name: /Cloudflare Access/ }).getAttribute('href')).toBe('/admin');
      const passwordPath = screen.getByRole('link', { name: /ITEINav/ }).getAttribute('href');
      expect(passwordPath).toBe('/login/password');
      cleanup();
      window.history.replaceState(null, '', passwordPath);
      renderAntd(<App />);
      expect(await screen.findByLabelText('管理员邮箱')).toBeTruthy();
      expect(api).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', previous);
    }
  });

  it('退出请求失败时保留重试入口，不显示已退出状态', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/logout')
        ? Response.json({}, { status: 503 })
        : Response.json({ error: '无权限' }, { status: 403 }),
    );
    renderAntd(<AdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: '切换账号重新登录' }));
    expect(await screen.findByText(/未能确认退出/)).toBeTruthy();
    expect(screen.queryByLabelText('登录密码')).toBeNull();
  });

  it('2. 支持登录失败错误提示、登录成功加载后台、顶栏显示邮箱与退出登录返回登录卡片', async () => {
    window.history.replaceState(null, '', '/login/password');
    let authed = false;
    let loginAttempts = 0;
    const requestLog: { url: string; method: string; credentials?: RequestCredentials }[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requestLog.push({
        url,
        method: init?.method ?? 'GET',
        credentials: init?.credentials,
      });

      if (url === '/api/manage/v1/auth/login' && init?.method === 'POST') {
        loginAttempts += 1;
        if (loginAttempts === 1) {
          return new Response(
            JSON.stringify({ code: 'INVALID_CREDENTIALS', error: '邮箱或密码错误' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          );
        }
        authed = true;
        return new Response(
          JSON.stringify({
            authenticated: true,
            email: 'admin@itei.test',
            authMode: 'session',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/manage/v1/auth/logout' && init?.method === 'POST') {
        authed = false;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!authed) {
        return new Response(JSON.stringify({ code: 'UNAUTHENTICATED', error: '请先登录' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.startsWith('/api/manage/v1/overview')) {
        return new Response(JSON.stringify(SAMPLE_OVERVIEW), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.startsWith('/api/manage/v1/submissions')) {
        const resp: AdminSubmissionsListResponse = {
          items: [SAMPLE_ROW],
          nextCursor: null,
          maxSeq: 1,
        };
        return new Response(JSON.stringify(resp), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    });

    await act(async () => {
      renderAntd(<AdminPage passwordLogin />);
    });

    await screen.findByRole('heading', { name: '管理后台登录' });

    const sampleInput = ['mock', 'input', 'token'].join('-');
    fireEvent.change(screen.getByLabelText('管理员邮箱'), {
      target: { value: 'admin@itei.test' },
    });
    fireEvent.change(screen.getByLabelText('登录密码'), {
      target: { value: sampleInput },
    });

    // 首次登录失败 -> 显示错误提示
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '登录管理后台' }));
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('错误：邮箱或密码错误');

    // 第二次登录成功 -> 显示邮箱、数据和退出登录按钮
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '登录管理后台' }));
    });
    await waitFor(() => {
      expect(screen.getByText('测试医疗机构A')).toBeTruthy();
      expect(screen.getByText('admin@itei.test')).toBeTruthy();
      expect(screen.getByRole('button', { name: '退出登录' })).toBeTruthy();
    });

    // 验证 credentials: 'same-origin'
    const loginCall = requestLog.find((r) => r.url === '/api/manage/v1/auth/login');
    expect(window.location.pathname).toBe('/manage');
    expect(loginCall?.credentials).toBe('same-origin');

    // 退出登录 -> 调用 /auth/logout 并回到登录卡片
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    });
    await screen.findByRole('heading', { name: '管理后台登录' });
    const logoutCall = requestLog.find((r) => r.url === '/api/manage/v1/auth/logout');
    expect(logoutCall?.credentials).toBe('same-origin');
    expect(screen.queryByText('测试医疗机构A')).toBeNull();
  });

  it('3. 403 越权账号展示错误提示与“切换账号重新登录”按钮，点击后退出并打开登录卡片', async () => {
    let loggedOut = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/admin/api/v1/auth/logout' && init?.method === 'POST') {
        loggedOut = true;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (!loggedOut) {
        return new Response(
          JSON.stringify({
            code: 'FORBIDDEN_ADMIN_EMAIL',
            error: '当前账号不在管理员白名单内',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'UNAUTHENTICATED', error: '请登录' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await act(async () => {
      renderAntd(<AdminPage />);
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('错误：当前账号不在管理员白名单内');
    const switchBtn = screen.getByRole('button', { name: '切换账号重新登录' });

    await act(async () => {
      fireEvent.click(switchBtn);
    });

    await screen.findByRole('heading', { name: '管理后台登录' });
    expect(loggedOut).toBe(true);
  });

  it('4. 会话过期（401）在加载更多、批量更新状态与清理附件时均无缝退回登录卡片并提示过期', async () => {
    const expireCases = ['loadMore', 'bulkStatus', 'cleanupOrphans'] as const;

    for (const mode of expireCases) {
      cleanup();
      vi.restoreAllMocks();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('/admin/api/v1/overview')) {
          return new Response(JSON.stringify(SAMPLE_OVERVIEW), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('/admin/api/v1/submissions') && !url.includes('cursor=') && !url.includes('/status')) {
          const resp: AdminSubmissionsListResponse = {
            items: [SAMPLE_ROW],
            nextCursor: mode === 'loadMore' ? 1 : null,
            maxSeq: 1,
          };
          return new Response(JSON.stringify(resp), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (mode === 'loadMore' && url.includes('cursor=')) {
          return new Response(JSON.stringify({ code: 'INVALID_SESSION' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (
          mode === 'bulkStatus' &&
          url === '/admin/api/v1/submissions/status' &&
          init?.method === 'POST'
        ) {
          return new Response(JSON.stringify({ code: 'INVALID_SESSION' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (
          mode === 'cleanupOrphans' &&
          url === '/admin/api/v1/files/cleanup-orphans' &&
          init?.method === 'POST'
        ) {
          return new Response(JSON.stringify({ code: 'INVALID_SESSION' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      });

      await act(async () => {
        renderAntd(<AdminPage />);
      });
      await screen.findByText('测试医疗机构A');

      if (mode === 'loadMore') {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
        });
      } else if (mode === 'bulkStatus') {
        const rowCheckbox = document.querySelector<HTMLInputElement>(
          '.itei-table tbody input[type="checkbox"]',
        )!;
        await act(async () => {
          fireEvent.click(rowCheckbox);
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: /移入回收站（已选 1 条）/ }));
        });
        const confirmBtn = await screen.findByRole('button', { name: /确认移入/ });
        await act(async () => {
          fireEvent.click(confirmBtn);
        });
      } else {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: /清理过期未提交附件（1）/ }));
        });
      }

      await screen.findByRole('heading', { name: '管理后台登录' });
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('错误：登录会话已过期，请重新登录');
    }
  });

  it('5. CSS 红线核验：登录卡片符合严格 4 档字号、2 档字重、44px 高度、零左侧竖条/虚线/渐变', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/app.css'), 'utf8');
    const loginStart = css.indexOf('/* 9b. Admin Login Card');
    const loginEnd = css.indexOf('/* 10. Operational Notice Bars');
    expect(loginStart).toBeGreaterThan(-1);
    expect(loginEnd).toBeGreaterThan(loginStart);
    const loginCss = css.slice(loginStart, loginEnd);

    expect(loginCss).toContain('max-width: 460px;');
    expect(loginCss).toContain('var(--control-height)');
    expect(loginCss).toContain('var(--border-strong)');
    expect(loginCss).toContain('var(--ink-muted)');
    expect(loginCss).not.toMatch(/border-left|inset\s+3px|dashed|linear-gradient/i);
    expect(loginCss).not.toMatch(/font-weight:\s*(?:500|600)/);
    expect(loginCss).not.toMatch(/font-size:\s*(?:10|11|12|13|15)px/);
  });
});
