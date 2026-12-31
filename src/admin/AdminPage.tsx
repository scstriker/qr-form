import { adminApiBase, ACCESS_API, SESSION_API } from './api';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Dropdown, Input, Popconfirm, Popover, Radio, Space, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type {
  AdminAuthSessionResponse,
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  SubmissionStatus,
} from '../../shared/schema-types';
import {
  FORM_TEMPLATE,
  PROJECT_QUOTA_LIMIT_BYTES,
  isMedicalSubmissionAnswers,
} from '../../shared/template';
import { AppShell } from '../components/AppShell';
import { AnswerDrawer } from './AnswerDrawer';
import { ACCESS_LABEL, PASSWORD_LABEL } from './LoginOptions';
import { PublishModal } from './PublishModal';
import {
  exportAttachmentsZipVolumes,
  exportHospitalSideExcel,
  exportPartSideExcel,
  exportWholeSideExcel,
  type EnterpriseTypeFilter,
} from './exporters';
import { formatBeijingTime } from './utils/export-core';

const PAGE_LIMIT = 50;

function formatBytesText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1_000_000) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

function resolveUnitDisplay(row: AdminSubmissionRow): {
  primary: string;
  secondary: string | null;
} {
  if (isMedicalSubmissionAnswers(row.answers)) {
    if (row.answers.enterpriseType === 'hospital') {
      const dept = row.answers.department?.trim();
      const title = row.answers.title?.trim();
      const subParts = [dept, title].filter(Boolean);
      return {
        primary: row.answers.hospitalName || '—',
        secondary: subParts.length > 0 ? subParts.join(' · ') : null,
      };
    }
    return {
      primary: row.answers.enterprise || '—',
      secondary: null,
    };
  }
  const raw =
    row.answers.enterprise ??
    row.answers.hospitalName ??
    row.answers.enterpriseName ??
    row.answers.companyName;
  return {
    primary: typeof raw === 'string' && raw.trim() ? raw.trim() : '—',
    secondary: null,
  };
}

function resolveEnterpriseTypeMeta(row: AdminSubmissionRow): {
  label: string;
  tagClass: string;
} {
  const rawType = row.answers.enterpriseType;
  if (rawType === 'whole') {
    return { label: '整机企业', tagClass: 'itei-tag itei-tag--info' };
  }
  if (rawType === 'part') {
    return { label: '零部件企业', tagClass: 'itei-tag itei-tag--info' };
  }
  if (rawType === 'hospital') {
    return { label: '医疗机构', tagClass: 'itei-tag itei-tag--active' };
  }
  return { label: '历史记录', tagClass: 'itei-tag itei-tag--neutral' };
}

function resolveContactCell(row: AdminSubmissionRow): {
  name: string;
  phone: string | null;
} {
  if (isMedicalSubmissionAnswers(row.answers)) {
    if (row.answers.enterpriseType === 'hospital') {
      return {
        name: row.answers.expertName || '—',
        phone: row.answers.phone || null,
      };
    }
    return {
      name: row.answers.contactName || '—',
      phone: row.answers.phone || null,
    };
  }
  const name =
    typeof row.answers.contactName === 'string' && row.answers.contactName.trim()
      ? row.answers.contactName.trim()
      : typeof row.answers.expertName === 'string' && row.answers.expertName.trim()
        ? row.answers.expertName.trim()
        : '—';
  const phone =
    typeof row.answers.phone === 'string' && row.answers.phone.trim()
      ? row.answers.phone.trim()
      : null;
  return { name, phone };
}

function resolveProductSummary(row: AdminSubmissionRow): {
  primary: string;
  secondary: string | null;
} {
  if (isMedicalSubmissionAnswers(row.answers)) {
    if (row.answers.enterpriseType === 'hospital') {
      const firstEq = row.answers.demands[0]?.equipmentName || '—';
      const total = row.answers.demands.length;
      return {
        primary: total > 1 ? `${firstEq}（共 ${total} 项装备）` : firstEq,
        secondary: null,
      };
    }
    if (row.answers.enterpriseType === 'whole') {
      const subCount = row.answers.subforms.length;
      return {
        primary: row.answers.productName,
        secondary:
          subCount > 0
            ? `${row.answers.productType} · 配套 ${subCount} 项`
            : row.answers.productType,
      };
    }
    return {
      primary: row.answers.productName,
      secondary: row.answers.category,
    };
  }

  const fallbackProduct =
    (typeof row.answers.productName === 'string' && row.answers.productName.trim()) ||
    (typeof row.answers.productCategory === 'string' && row.answers.productCategory.trim()) ||
    '—';
  return { primary: fallbackProduct, secondary: null };
}

type AdminAuthState = 'checking' | 'unauthenticated' | 'forbidden' | 'authenticated';

function ensureErrorPrefix(message: string | undefined, fallback: string): string {
  const trimmed = message?.trim();
  if (!trimmed) return fallback;
  return trimmed.startsWith('错误：') ? trimmed : `错误：${trimmed}`;
}

export function AdminPage({ passwordLogin = false }: { passwordLogin?: boolean } = {}): React.ReactElement {
  const template = FORM_TEMPLATE;
  const waitForPassword = useRef(passwordLogin);

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [viewStatus, setViewStatus] = useState<SubmissionStatus>('active');
  const [enterpriseType, setEnterpriseType] = useState<EnterpriseTypeFilter>('all');
  const [searchInput, setSearchInput] = useState<string>('');
  const [appliedQuery, setAppliedQuery] = useState<string>('');

  const [rows, setRows] = useState<AdminSubmissionRow[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [pinnedMaxSeq, setPinnedMaxSeq] = useState<number | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [authState, setAuthState] = useState<AdminAuthState>(passwordLogin ? 'unauthenticated' : 'checking');
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [loginEmail, setLoginEmail] = useState<string>('');
  const [loginPassword, setLoginPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [loginSubmitting, setLoginSubmitting] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState<boolean>(false);

  const [selectedSeqs, setSelectedSeqs] = useState<number[]>([]);
  const [drawerRow, setDrawerRow] = useState<AdminSubmissionRow | null>(null);
  const [publishOpen, setPublishOpen] = useState<boolean>(false);
  const [quotaPopoverOpen, setQuotaPopoverOpen] = useState<boolean>(false);

  const [exportingWhole, setExportingWhole] = useState<boolean>(false);
  const [exportingPart, setExportingPart] = useState<boolean>(false);
  const [exportingHospital, setExportingHospital] = useState<boolean>(false);
  const [exportingZip, setExportingZip] = useState<boolean>(false);
  const [cleaningOrphans, setCleaningOrphans] = useState<boolean>(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const requestSeqRef = useRef<number>(0);

  const resetToLogin = useCallback((notice: string | null) => {
    requestSeqRef.current += 1;
    setAuthState('unauthenticated');
    setAuthError(null);
    setLoginError(notice);
    setAdminEmail(null);
    setOverview(null);
    setRows([]);
    setNextCursor(null);
    setPinnedMaxSeq(null);
    setSelectedSeqs([]);
    setDrawerRow(null);
    setPublishOpen(false);
    setQuotaPopoverOpen(false);
    setStatusNotice(null);
    setLoading(false);
  }, []);

  const handleSessionExpired = useCallback(() => {
    resetToLogin('错误：登录会话已过期，请重新登录');
  }, [resetToLogin]);

  const loadOverviewAndFirstPage = useCallback(
    async (
      targetStatus: SubmissionStatus,
      targetQuery: string,
      targetEnterpriseType: EnterpriseTypeFilter,
      signal?: AbortSignal,
    ) => {
      const token = ++requestSeqRef.current;
      if (!signal) setLoading(true);
      setAuthError(null);

      try {
        const params = new URLSearchParams();
        params.set('status', targetStatus);
        params.set('limit', String(PAGE_LIMIT));
        if (targetQuery.trim()) {
          params.set('q', targetQuery.trim());
        }
        if (
          targetEnterpriseType === 'whole' ||
          targetEnterpriseType === 'part' ||
          targetEnterpriseType === 'hospital'
        ) {
          params.set('enterpriseType', targetEnterpriseType);
        }

        const [ovRes, listRes] = await Promise.all([
          fetch(`${adminApiBase()}/overview`, { credentials: 'same-origin', signal }),
          fetch(`${adminApiBase()}/submissions?${params.toString()}`, {
            credentials: 'same-origin',
            signal,
          }),
        ]);

        if (signal?.aborted || token !== requestSeqRef.current) return;

        if (ovRes.status === 401 || listRes.status === 401) {
          const authFailedRes = ovRes.status === 401 ? ovRes : listRes;
          const errBody = (await authFailedRes.json().catch(() => ({}))) as {
            code?: string;
            error?: string;
          };
          const expiredNotice =
            errBody.code === 'INVALID_SESSION' || errBody.code === 'SESSION_EXPIRED'
              ? '错误：登录会话已过期，请重新登录'
              : null;
          setAuthState('unauthenticated');
          setAuthError(null);
          setLoginError(expiredNotice);
          setAdminEmail(null);
          setOverview(null);
          setRows([]);
          setNextCursor(null);
          setPinnedMaxSeq(null);
          setSelectedSeqs([]);
          setDrawerRow(null);
          setPublishOpen(false);
          setQuotaPopoverOpen(false);
          return;
        }

        if (ovRes.status === 403 || listRes.status === 403) {
          const forbiddenRes = ovRes.status === 403 ? ovRes : listRes;
          const errBody = (await forbiddenRes.json().catch(() => ({}))) as {
            code?: string;
            error?: string;
          };
          setAuthState('forbidden');
          setAuthError(
            ensureErrorPrefix(
              errBody.error,
              '错误：当前账号无管理后台访问权限，请切换授权管理员账号',
            ),
          );
          setOverview(null);
          setRows([]);
          setNextCursor(null);
          setPinnedMaxSeq(null);
          setSelectedSeqs([]);
          setDrawerRow(null);
          setPublishOpen(false);
          setQuotaPopoverOpen(false);
          return;
        }

        if (!ovRes.ok || !listRes.ok) {
          const errBody = (
            await (!ovRes.ok ? ovRes : listRes).json().catch(() => ({}))
          ) as { error?: string };
          setStatusNotice(
            ensureErrorPrefix(errBody.error, '错误：读取后台汇总数据失败，请刷新重试'),
          );
          return;
        }

        const ovData = (await ovRes.json()) as AdminOverviewResponse;
        const listData = (await listRes.json()) as AdminSubmissionsListResponse;

        if (signal?.aborted || token !== requestSeqRef.current) return;

        setAuthState('authenticated');
        setLoginError(null);
        setOverview(ovData);
        if (typeof ovData.adminEmail === 'string' && ovData.adminEmail.trim()) {
          setAdminEmail(ovData.adminEmail.trim());
        }
        setRows(listData.items ?? []);
        setNextCursor(listData.nextCursor ?? null);
        setPinnedMaxSeq(
          typeof listData.maxSeq === 'number' && Number.isFinite(listData.maxSeq)
            ? listData.maxSeq
            : null,
        );
        setSelectedSeqs([]);
      } catch {
        if (!signal?.aborted && token === requestSeqRef.current) {
          setStatusNotice('错误：网络连接异常，无法访问管理后台接口');
        }
      } finally {
        if (token === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (waitForPassword.current) return;
    void loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
  }, [appliedQuery, enterpriseType, loadOverviewAndFirstPage, viewStatus]);

  // Refresh only an idle first page. Preserve selection, dialogs and pagination snapshots.
  const pauseRefresh = authState !== 'authenticated' || loading || loadingMore ||
    rows.length > PAGE_LIMIT || selectedSeqs.length > 0 || !!drawerRow ||
    publishOpen || confirmingDelete || loggingOut;
  useEffect(() => {
    if (pauseRefresh) return;
    const controller = new AbortController();
    const refresh = () => {
      if (!document.hidden) {
        void loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType, controller.signal);
      }
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      // Ignore an in-flight background response if the admin started interacting.
      controller.abort();
    };
  }, [pauseRefresh, viewStatus, appliedQuery, enterpriseType, loadOverviewAndFirstPage]);

  useEffect(() => {
    // A restored page must re-check both sessions before showing cached records.
    const onRestore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onRestore);
    return () => window.removeEventListener('pageshow', onRestore);
  }, []);

  const handleLoginSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (loginSubmitting) return;

    const email = loginEmail.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLoginError('错误：请输入有效的管理员邮箱');
      return;
    }
    if (!loginPassword) {
      setLoginError('错误：请输入登录密码');
      return;
    }

    setLoginSubmitting(true);
    setLoginError(null);
    try {
      const res = await fetch(`${SESSION_API}/auth/login`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: loginPassword }),
      });

      const body = (await res.json().catch(() => ({}))) as Partial<AdminAuthSessionResponse> & {
        code?: string;
        error?: string;
      };

      if (res.ok && body.authenticated !== true) {
        setLoginError('错误：未能建立统一身份会话，请重新登录');
        return;
      }
      if (!res.ok) {
        const fallback =
          res.status === 429
            ? '错误：尝试次数过多，请稍后再试'
            : res.status === 403
              ? '错误：该账号无管理后台访问权限'
              : '错误：邮箱或密码错误，请重新输入';
        setLoginError(ensureErrorPrefix(body.error, fallback));
        return;
      }

      waitForPassword.current = false;
      window.history.replaceState(null, '', '/manage');
      setLoginPassword('');
      setShowPassword(false);
      setLoginError(null);
      setAuthError(null);
      if (typeof body.email === 'string' && body.email.trim()) {
        setAdminEmail(body.email.trim());
      } else {
        setAdminEmail(email);
      }
      setAuthState('authenticated');
      await loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
    } catch {
      setLoginError('错误：网络异常，无法连接登录服务');
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut || loginSubmitting) return;
    const viaAccess = adminApiBase() === ACCESS_API;
    if (viaAccess && window.location.hostname === 'form.sensor-cloud.org' &&
        !window.confirm('退出后，本浏览器也将退出同一团队的其他 Cloudflare Access 应用。确认退出？')) return;
    setLoggingOut(true);
    try {
      const res = await fetch(`${adminApiBase()}/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
      });
      if (res.type === 'opaqueredirect') {
        window.location.replace('/login');
        return;
      }
      if (!res.ok) throw new Error('Logout failed');
      const result = await res.json() as { ok?: boolean; logoutAccess?: boolean };
      if (result.ok !== true) throw new Error('Logout failed');
      setLoginPassword('');
      setShowPassword(false);
      resetToLogin(null);
      if (viaAccess && result.logoutAccess) {
        const logout = new URL('/cdn-cgi/access/logout', window.location.origin);
        logout.searchParams.set('returnTo', new URL('/login', window.location.origin).href);
        window.location.replace(logout.href);
      } else if (!viaAccess) {
        window.history.replaceState(null, '', '/login/password');
      }
    } catch {
      const message = '错误：未能确认退出，请检查网络后重试';
      if (authState === 'unauthenticated') setLoginError(message);
      else if (authState === 'forbidden') setAuthError(message);
      else setStatusNotice(message);
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams();
      params.set('status', viewStatus);
      params.set('limit', String(PAGE_LIMIT));
      params.set('cursor', String(nextCursor));
      if (pinnedMaxSeq !== null) {
        params.set('maxSeq', String(pinnedMaxSeq));
      }
      if (appliedQuery.trim()) {
        params.set('q', appliedQuery.trim());
      }
      if (
        enterpriseType === 'whole' ||
        enterpriseType === 'part' ||
        enterpriseType === 'hospital'
      ) {
        params.set('enterpriseType', enterpriseType);
      }

      const res = await fetch(`${adminApiBase()}/submissions?${params.toString()}`, {
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as AdminSubmissionsListResponse;
        setRows((prev) => {
          const seen = new Set(prev.map((item) => item.seq));
          const merged = [...prev];
          for (const item of data.items ?? []) {
            if (!seen.has(item.seq)) {
              seen.add(item.seq);
              merged.push(item);
            }
          }
          return merged;
        });
        setNextCursor(data.nextCursor ?? null);
      } else {
        setStatusNotice(`错误：加载更多记录失败（HTTP ${res.status}）`);
      }
    } catch {
      setStatusNotice('错误：网络异常，无法加载更多记录');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleBulkStatusChange = useCallback(
    async (seqs: number[], nextStatus: SubmissionStatus | 'purge') => {
      if (seqs.length === 0) return;
      const purge = nextStatus === 'purge';
      try {
        const res = await fetch(`${adminApiBase()}/submissions/${purge ? 'purge' : 'status'}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(purge ? { seqs } : { seqs, status: nextStatus }),
        });

        if (res.status === 401) {
          handleSessionExpired();
          return;
        }

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setStatusNotice(ensureErrorPrefix(err.error, '错误：更新记录状态失败'));
          return;
        }

        const result = await res.json();
        const count = purge ? result.removedCount : result.updatedCount;
        const action = purge ? '彻底删除' : nextStatus === 'deleted' ? '移入回收站' : '恢复';
        setStatusNotice(`已${action} ${count} 条记录` +
          (result.pendingFiles ? '，部分附件将在下次定时清理时重试' : ''));
        if (drawerRow && seqs.includes(drawerRow.seq)) {
          setDrawerRow(null);
        }
        await loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
      } catch {
        setStatusNotice('错误：网络异常，更新记录状态失败');
      }
    },
    [
      appliedQuery,
      drawerRow,
      enterpriseType,
      handleSessionExpired,
      loadOverviewAndFirstPage,
      viewStatus,
    ],
  );

  const handleCleanupOrphans = async () => {
    if (cleaningOrphans) return;
    setCleaningOrphans(true);
    try {
      const res = await fetch(`${adminApiBase()}/files/cleanup-orphans`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusNotice(
          ensureErrorPrefix(err.error, '错误：清理超 24 小时未提交附件失败'),
        );
        return;
      }
      const body = (await res.json()) as { deletedCount: number; freedBytes: number };
      setStatusNotice(
        `已清理 ${body.deletedCount} 个过期未提交附件，释放 ${formatBytesText(body.freedBytes)}`,
      );
      await loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
    } catch {
      setStatusNotice('错误：网络异常，清理过期未提交附件失败');
    } finally {
      setCleaningOrphans(false);
    }
  };

  const isAnyExportBusy =
    exportingWhole || exportingPart || exportingHospital || exportingZip;

  const handleExportWhole = async () => {
    if (isAnyExportBusy) return;
    setExportingWhole(true);
    try {
      const result = await exportWholeSideExcel({
        status: viewStatus,
        q: appliedQuery,
        onProgress: (msg) => setStatusNotice(msg),
      });
      if (result.submissionCount === 0) {
        setStatusNotice('当前筛选条件下无整机侧记录');
      } else {
        setStatusNotice(
          `导出完成：${result.fileName}（${result.submissionCount} 份整机提交，展开 ${result.rowCount} 行）`,
        );
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：导出整机侧 Excel 失败');
    } finally {
      setExportingWhole(false);
    }
  };

  const handleExportPart = async () => {
    if (isAnyExportBusy) return;
    setExportingPart(true);
    try {
      const result = await exportPartSideExcel({
        status: viewStatus,
        q: appliedQuery,
        onProgress: (msg) => setStatusNotice(msg),
      });
      if (result.submissionCount === 0) {
        setStatusNotice('当前筛选条件下无部件侧记录');
      } else {
        setStatusNotice(
          `导出完成：${result.fileName}（${result.submissionCount} 份部件提交）`,
        );
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：导出部件侧 Excel 失败');
    } finally {
      setExportingPart(false);
    }
  };

  const handleExportHospital = async () => {
    if (isAnyExportBusy) return;
    setExportingHospital(true);
    try {
      const result = await exportHospitalSideExcel({
        status: viewStatus,
        q: appliedQuery,
        onProgress: (msg) => setStatusNotice(msg),
      });
      if (result.submissionCount === 0) {
        setStatusNotice('当前筛选条件下无医院侧记录');
      } else {
        setStatusNotice(
          `导出完成：${result.fileName}（${result.submissionCount} 份医院提交，展开 ${result.rowCount} 行）`,
        );
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：导出医院侧 Excel 失败');
    } finally {
      setExportingHospital(false);
    }
  };

  const handleExportZip = async () => {
    if (isAnyExportBusy) return;
    setExportingZip(true);
    try {
      const result = await exportAttachmentsZipVolumes({
        slug: overview?.config.slug ?? '高端医疗装备征集与需求调研',
        status: viewStatus,
        q: appliedQuery,
        enterpriseType,
        onProgress: (msg) => setStatusNotice(msg),
      });
      if (result.fileCount === 0) {
        setStatusNotice('当前筛选条件下无关联附件');
      } else {
        setStatusNotice(`附件打包完成：共 ${result.volumeCount} 卷，${result.fileCount} 份压缩包`);
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：打包下载附件失败');
    } finally {
      setExportingZip(false);
    }
  };

  const quotaMetrics = useMemo(() => {
    const quotaLimitBytes = overview?.quotaLimitBytes ?? PROJECT_QUOTA_LIMIT_BYTES;
    const usedBytes = overview?.usedBytes ?? overview?.totalFileBytes ?? 0;
    const reservedBytes = overview?.reservedBytes ?? 0;
    const occupiedBytes = usedBytes + reservedBytes;
    const remainingBytes =
      overview?.remainingBytes ?? Math.max(0, quotaLimitBytes - occupiedBytes);
    const percentUsed =
      quotaLimitBytes > 0
        ? Math.min(100, Math.max(0, (occupiedBytes / quotaLimitBytes) * 100))
        : 0;
    const remainingRatio = quotaLimitBytes > 0 ? remainingBytes / quotaLimitBytes : 1;
    const isFull = remainingBytes <= 0;
    const isLow = !isFull && remainingRatio <= 0.2;

    return {
      quotaLimitBytes,
      usedBytes,
      reservedBytes,
      remainingBytes,
      percentUsed,
      isFull,
      isLow,
    };
  }, [overview]);

  const isDeadlinePassed = useMemo(() => {
    const closesAt = overview?.config.closesAt;
    if (closesAt === null || closesAt === undefined) return false;
    const sec = closesAt > 1e11 ? Math.floor(closesAt / 1000) : closesAt;
    return sec <= Math.floor(Date.now() / 1000);
  }, [overview?.config.closesAt]);

  const isCollectingOpen = Boolean(overview?.config.isOpen) && !isDeadlinePassed;
  const orphanCount = overview?.orphanCandidateCount ?? 0;
  const shouldAutoShowQuotaAlert =
    quotaMetrics.percentUsed >= 80 || orphanCount > 0;

  const columns: ColumnsType<AdminSubmissionRow> = useMemo(
    () => [
      {
        title: '编号',
        dataIndex: 'seq',
        key: 'seq',
        width: 68,
        align: 'right',
        render: (seq: number) => <span className="tabular-nums">{seq}</span>,
      },
      {
        title: '填报单位',
        key: 'enterprise',
        render: (_: unknown, row: AdminSubmissionRow) => {
          const unit = resolveUnitDisplay(row);
          return (
            <div style={{ minWidth: 196 }}>
              <div
                style={{ fontWeight: 'var(--font-bold)' }}
                title={unit.primary === '—' ? undefined : unit.primary}
              >
                {unit.primary}
              </div>
              {unit.secondary ? (
                <div className="itei-table-cell-sub">{unit.secondary}</div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: '填报主体',
        key: 'enterpriseType',
        width: 116,
        render: (_: unknown, row: AdminSubmissionRow) => {
          const meta = resolveEnterpriseTypeMeta(row);
          return <span className={meta.tagClass}>{meta.label}</span>;
        },
      },
      {
        title: '申报产品 / 攻关装备',
        key: 'product',
        render: (_: unknown, row: AdminSubmissionRow) => {
          const info = resolveProductSummary(row);
          return (
            <div style={{ minWidth: 210 }}>
              <div
                style={{ fontWeight: 'var(--font-bold)' }}
                title={info.primary === '—' ? undefined : info.primary}
              >
                {info.primary}
              </div>
              {info.secondary ? (
                <div className="itei-table-cell-sub tabular-nums">
                  {info.secondary}
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: '联系人 / 专家',
        key: 'contact',
        width: 168,
        render: (_: unknown, row: AdminSubmissionRow) => {
          const contact = resolveContactCell(row);
          return (
            <div>
              <div>{contact.name}</div>
              {contact.phone ? (
                <div className="itei-table-cell-sub tabular-nums">
                  {contact.phone}
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: '提交时间 / 附件',
        dataIndex: 'submittedAt',
        key: 'submittedAt',
        width: 184,
        render: (ts: number, row: AdminSubmissionRow) => {
          const files = row.files ?? [];
          const isHospital = row.answers.enterpriseType === 'hospital';
          const primaryFile = files[0];

          return (
            <div>
              <div className="tabular-nums">{formatBeijingTime(ts)}</div>
              {primaryFile ? (
                <div className="itei-table-cell-sub">
                  <a
                    href={`${adminApiBase()}/files/${encodeURIComponent(primaryFile.fileId)}?download=1`}
                    onClick={(e) => e.stopPropagation()}
                    title={
                      primaryFile.originalName?.trim()
                        ? `${primaryFile.originalName}（${formatBytesText(primaryFile.sizeBytes)}）`
                        : `ZIP（${formatBytesText(primaryFile.sizeBytes)}）`
                    }
                    className="tabular-nums"
                  >
                    附件（{formatBytesText(primaryFile.sizeBytes)}）
                  </a>
                </div>
              ) : !isHospital ? (
                <div className="itei-table-cell-sub">无附件</div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: '操作',
        key: 'actions',
        width: viewStatus === 'deleted' ? 244 : 164,
        render: (_: unknown, row: AdminSubmissionRow) => (
          <Space size={8} onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="itei-link-btn"
              onClick={(e) => {
                e.stopPropagation();
                setDrawerRow(row);
              }}
            >
              查看详情
            </button>
            {viewStatus === 'deleted' ? (
              <button
                type="button"
                className="itei-link-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleBulkStatusChange([row.seq], 'active');
                }}
              >
                恢复
              </button>
            ) : null}
            <Popconfirm
              title={row.status === 'deleted'
                ? `彻底删除第 ${row.seq} 条记录及其独有附件？此操作无法撤销。`
                : `将第 ${row.seq} 条记录移入回收站？`}
              okText={row.status === 'deleted' ? '彻底删除' : '移入回收站'}
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onOpenChange={setConfirmingDelete}
              onConfirm={() => handleBulkStatusChange([row.seq], row.status === 'deleted' ? 'purge' : 'deleted')}
            >
              <button type="button" className="itei-link-btn" style={{ color: 'var(--danger)' }}>
                {row.status === 'deleted' ? '彻底删除' : '删除'}
              </button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    [handleBulkStatusChange, viewStatus],
  );

  const renderQuotaRegionContent = (className: string) => (
    <section className={className} aria-label="项目附件容量">
      <div style={{ flex: '1 1 280px' }}>
        <div style={{ fontWeight: 'var(--font-bold)', color: 'var(--brand-navy)' }}>
          项目附件空间
          {quotaMetrics.isFull ? (
            <span style={{ marginLeft: 10, color: 'var(--brand-red)' }}>
              配额已满（无附件答卷仍可正常提交）
            </span>
          ) : quotaMetrics.isLow ? (
            <span style={{ marginLeft: 10, color: 'var(--warning)' }}>
              剩余空间不足 20%
            </span>
          ) : null}
        </div>
        <div className="tabular-nums" style={{ marginTop: 4 }}>
          剩余容量 {formatBytesText(quotaMetrics.remainingBytes)}
          {' · '}已用 {formatBytesText(quotaMetrics.usedBytes)}
          {quotaMetrics.reservedBytes > 0
            ? ` · 待回收 ${formatBytesText(quotaMetrics.reservedBytes)}`
            : ''}
          {' / '}总上限 {formatBytesText(quotaMetrics.quotaLimitBytes)}
        </div>
        <div className="itei-quota-bar__track" style={{ marginTop: 8 }}>
          <div
            className={`itei-quota-bar__fill${
              quotaMetrics.isFull
                ? ' itei-quota-bar__fill--danger'
                : quotaMetrics.isLow
                  ? ' itei-quota-bar__fill--warning'
                  : ''
            }`}
            style={{ width: `${quotaMetrics.percentUsed.toFixed(2)}%` }}
          />
        </div>
        <div
          style={{
            marginTop: 6,
            fontSize: 'var(--text-sm)',
            lineHeight: 'var(--leading-sm)',
            color: 'var(--ink-muted)',
          }}
        >
          单份 ZIP 上限 10 MB，总配额 5 GB。附件上传后超过 24 小时仍未随表单提交，系统会定时清理。
        </div>
        {!!overview?.pendingUploadCount && (
          <div role="status">
            已上传但尚未随表单提交的附件有 {overview.pendingUploadCount} 份
            {overview.latestPendingUploadAt && `，最近上传于 ${formatBeijingTime(overview.latestPendingUploadAt)}`}。
            替换或移除的附件也会计入，不能据此判断漏交人数。
          </div>
        )}
      </div>

      <div>
        <Button
          danger={orphanCount > 0}
          disabled={orphanCount === 0}
          loading={cleaningOrphans}
          onClick={() => void handleCleanupOrphans()}
        >
          清理过期未提交附件（{orphanCount}）
        </Button>
      </div>
    </section>
  );

  const exportMenuItems = [
    {
      key: 'whole',
      label: '导出整机侧',
      disabled: isAnyExportBusy,
    },
    {
      key: 'part',
      label: '导出部件侧',
      disabled: isAnyExportBusy,
    },
    {
      key: 'hospital',
      label: '导出医院侧',
      disabled: isAnyExportBusy,
    },
  ];

  const handleExportMenuClick = ({ key }: { key: string }) => {
    if (key === 'whole') {
      void handleExportWhole();
    } else if (key === 'part') {
      void handleExportPart();
    } else if (key === 'hospital') {
      void handleExportHospital();
    }
  };

  const totalForCurrentTab =
    viewStatus === 'active'
      ? (overview?.totalActive ?? rows.length)
      : (overview?.totalDeleted ?? rows.length);

  const collectingLabel = overview
    ? isCollectingOpen
      ? '收集中'
      : '已暂停'
    : '收集设置与二维码';

  const headerActions =
    authState === 'unauthenticated' || authState === 'forbidden' ? undefined : (
      <>
        <button
          type="button"
          className="itei-header-btn"
          onClick={() => setPublishOpen(true)}
          disabled={!overview}
        >
          <span
            className={
              isCollectingOpen
                ? 'itei-header-status-dot'
                : 'itei-header-status-dot itei-header-status-dot--paused'
            }
            aria-hidden="true"
          />
          <span>
            {overview
              ? `${collectingLabel} · 收集设置与二维码`
              : collectingLabel}
          </span>
        </button>
        <Popover
          open={quotaPopoverOpen}
          onOpenChange={setQuotaPopoverOpen}
          trigger="click"
          placement="bottomRight"
          content={renderQuotaRegionContent('itei-quota-panel')}
        >
          <button type="button" className="itei-header-btn">
            附件空间（已用 {formatBytesText(quotaMetrics.usedBytes)}）
          </button>
        </Popover>
        <button
          type="button"
          className="itei-header-btn"
          onClick={() =>
            void loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType)
          }
        >
          刷新
        </button>
        {adminEmail ? (
          <span className="itei-header-account" title={adminEmail}>
            {adminEmail}
          </span>
        ) : null}
        <button
          type="button"
          className="itei-header-btn"
          disabled={loggingOut}
          onClick={() => void handleLogout()}
        >
          {loggingOut ? '正在退出…' : '退出登录'}
        </button>
      </>
    );

  return (
    <AppShell
      title="高端医疗装备征集与需求调研 · 管理后台"
      variant="admin"
      headerActions={headerActions}
    >
      {authState === 'unauthenticated' ? (
        <div className="itei-admin-login-wrap">
          <section className="itei-admin-login" aria-labelledby="admin-login-title">
            <div>
              <h2 id="admin-login-title" className="itei-admin-login__title">
                管理后台登录
              </h2>
            </div>

            <a className="itei-admin-login__link itei-admin-login__secondary" href="/admin">
              {ACCESS_LABEL}
            </a>
            <div className="itei-admin-login__alternative">
              <h3 className="itei-admin-login__label" style={{ margin: 0 }}>{PASSWORD_LABEL}</h3>
              <p className="itei-admin-login__subtitle">请输入完整的管理员邮箱和登录密码。</p>
            </div>

            {loginError ? (
              <div
                className="itei-notice-bar itei-notice-bar--error itei-admin-login__alert"
                role="alert"
              >
                <span>{loginError}</span>
              </div>
            ) : null}

            <form
              className="itei-admin-login__form"
              onSubmit={(e) => void handleLoginSubmit(e)}
              noValidate
            >
              <div className="itei-admin-login__field">
                <label htmlFor="admin-login-email" className="itei-admin-login__label">
                  管理员邮箱
                </label>
                <input
                  id="admin-login-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  className="itei-admin-login__input"
                  placeholder="请输入授权管理员邮箱"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  disabled={loginSubmitting}
                />
              </div>

              <div className="itei-admin-login__field">
                <label htmlFor="admin-login-password" className="itei-admin-login__label">
                  登录密码
                </label>
                <div className="itei-admin-login__password-row">
                  <input
                    id="admin-login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    className="itei-admin-login__input"
                    placeholder="请输入登录密码"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    disabled={loginSubmitting}
                  />
                  <button
                    type="button"
                    className="itei-admin-login__toggle-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    disabled={loginSubmitting}
                  >
                    {showPassword ? '隐藏密码' : '显示密码'}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                className="itei-admin-login__submit"
                disabled={loginSubmitting || loggingOut}
              >
                {loginSubmitting ? '正在登录…' : '登录管理后台'}
              </button>
            </form>
          </section>
        </div>
      ) : authState === 'forbidden' || authError ? (
        <div className="itei-notice-bar itei-notice-bar--error itei-admin-auth-alert" role="alert">
          <div>
            <div>{authError || '错误：当前账号无管理后台访问权限'}</div>
            <div className="itei-admin-forbidden-actions">
              <Button disabled={loggingOut} onClick={() => void handleLogout()}>
                {loggingOut ? '正在切换…' : '切换账号重新登录'}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {shouldAutoShowQuotaAlert && !quotaPopoverOpen
            ? renderQuotaRegionContent('itei-quota-inline-alert')
            : null}

          {statusNotice && (
            <div
              className={`itei-notice-bar${
                statusNotice.startsWith('错误：') ? ' itei-notice-bar--error' : ''
              }`}
              role="status"
            >
              <span>{statusNotice}</span>
              <Button type="text" onClick={() => setStatusNotice(null)}>
                关闭
              </Button>
            </div>
          )}

          {/* 单行主次分明工作台工具栏 */}
          <div className="itei-admin-toolbar">
            <div className="itei-admin-toolbar__filters">
              <Radio.Group
                optionType="button"
                value={viewStatus}
                onChange={(e) => setViewStatus(e.target.value as SubmissionStatus)}
              >
                <Radio.Button value="active">
                  有效记录 ({overview?.totalActive ?? 0})
                </Radio.Button>
                <Radio.Button value="deleted">
                  回收站 ({overview?.totalDeleted ?? 0})
                </Radio.Button>
              </Radio.Group>

              <span className="itei-admin-today-badge">
                今日新增 {overview?.todayActive ?? 0}
              </span>

              <Radio.Group
                optionType="button"
                value={enterpriseType}
                onChange={(e) =>
                  setEnterpriseType(e.target.value as EnterpriseTypeFilter)
                }
              >
                <Radio.Button value="all">全部类型</Radio.Button>
                <Radio.Button value="whole">整机企业</Radio.Button>
                <Radio.Button value="part">零部件企业</Radio.Button>
                <Radio.Button value="hospital">医疗机构</Radio.Button>
              </Radio.Group>

              <Input.Search
                allowClear
                className="itei-admin-search"
                placeholder="搜索单位、科室、产品或回执号"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onSearch={(val) => setAppliedQuery(val.trim())}
                onClear={() => setAppliedQuery('')}
              />
            </div>

            <div className="itei-admin-toolbar__exports">
              {selectedSeqs.length > 0 && viewStatus === 'active' && (
                <Popconfirm
                  title={`确认将已选 ${selectedSeqs.length} 条记录移入回收站？`}
                  okText="确认移入"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() =>
                    void handleBulkStatusChange(selectedSeqs, 'deleted')
                  }
                >
                  <Button danger>
                    移入回收站（已选 {selectedSeqs.length} 条）
                  </Button>
                </Popconfirm>
              )}

              {selectedSeqs.length > 0 && viewStatus === 'deleted' && (
                <Button
                  type="primary"
                  onClick={() => void handleBulkStatusChange(selectedSeqs, 'active')}
                >
                  恢复（已选 {selectedSeqs.length} 条）
                </Button>
              )}

              {viewStatus === 'deleted' && selectedSeqs.length > 0 && (
                <Popconfirm
                  title={`彻底删除已选 ${selectedSeqs.length} 条记录及其独有附件？此操作无法撤销。`}
                  okText="彻底删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => handleBulkStatusChange(selectedSeqs, 'purge')}
                >
                  <Button danger>彻底删除（已选 {selectedSeqs.length} 条）</Button>
                </Popconfirm>
              )}

              <Dropdown
                trigger={['click']}
                menu={{
                  items: exportMenuItems,
                  onClick: handleExportMenuClick,
                }}
              >
                <Button
                  type="primary"
                  loading={exportingWhole || exportingPart || exportingHospital}
                >
                  导出 Excel ▾
                </Button>
              </Dropdown>

              {enterpriseType !== 'hospital' ? (
                <Button
                  loading={exportingZip}
                  disabled={isAnyExportBusy && !exportingZip}
                  onClick={() => void handleExportZip()}
                >
                  打包下载附件
                </Button>
              ) : null}


            </div>
          </div>

          {/* 严格只读零横向滚动 7 列在线汇总表 */}
          <div className="itei-table">
            <Table<AdminSubmissionRow>
              rowKey="seq"
              columns={columns}
              dataSource={rows}
              loading={loading}
              pagination={false}
              rowSelection={{
                selectedRowKeys: selectedSeqs,
                preserveSelectedRowKeys: true,
                onChange: (keys) => setSelectedSeqs(keys.map(Number)),
              }}
              onRow={(record) => ({
                onClick: () => setDrawerRow(record),
                style: { cursor: 'pointer' },
              })}
              locale={{
                emptyText: appliedQuery
                  ? '当前筛选与检索条件下无匹配记录'
                  : viewStatus === 'active'
                    ? '暂无有效提交记录'
                    : '回收站暂无记录',
              }}
            />
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginTop: 16,
              color: 'var(--ink-muted)',
              fontSize: 'var(--text-sm)',
            }}
          >
            <span className="tabular-nums">
              已显示 {rows.length} / 共 {Math.max(rows.length, totalForCurrentTab)} 条
            </span>
            {nextCursor !== null ? (
              <Button loading={loadingMore} onClick={() => void handleLoadMore()}>
                加载更多
              </Button>
            ) : null}
          </div>

          <PublishModal
            open={publishOpen}
            config={overview?.config ?? null}
            onClose={() => setPublishOpen(false)}
            onSaved={(updated) => {
              setOverview((prev) => (prev ? { ...prev, config: updated } : prev));
              setStatusNotice('收集设置已保存');
            }}
          />

          <AnswerDrawer
            open={drawerRow !== null}
            row={drawerRow}
            template={template}
            onClose={() => setDrawerRow(null)}
            onToggleStatus={(r) =>
              handleBulkStatusChange([r.seq], r.status === 'active' ? 'deleted' : 'active')
            }
          />
        </>
      )}
    </AppShell>
  );
}

export default AdminPage;
