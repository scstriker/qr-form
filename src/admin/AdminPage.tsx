import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Dropdown, Input, Popconfirm, Popover, Radio, Space, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type {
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

export function AdminPage(): React.ReactElement {
  const template = FORM_TEMPLATE;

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
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [selectedSeqs, setSelectedSeqs] = useState<number[]>([]);
  const [drawerRow, setDrawerRow] = useState<AdminSubmissionRow | null>(null);
  const [publishOpen, setPublishOpen] = useState<boolean>(false);
  const [quotaPopoverOpen, setQuotaPopoverOpen] = useState<boolean>(false);

  const [exportingWhole, setExportingWhole] = useState<boolean>(false);
  const [exportingPart, setExportingPart] = useState<boolean>(false);
  const [exportingHospital, setExportingHospital] = useState<boolean>(false);
  const [exportingZip, setExportingZip] = useState<boolean>(false);
  const [cleaningOrphans, setCleaningOrphans] = useState<boolean>(false);

  const requestSeqRef = useRef<number>(0);

  const loadOverviewAndFirstPage = useCallback(
    async (
      targetStatus: SubmissionStatus,
      targetQuery: string,
      targetEnterpriseType: EnterpriseTypeFilter,
    ) => {
      const token = ++requestSeqRef.current;
      setLoading(true);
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
          fetch('/admin/api/v1/overview', { credentials: 'same-origin' }),
          fetch(`/admin/api/v1/submissions?${params.toString()}`, {
            credentials: 'same-origin',
          }),
        ]);

        if (token !== requestSeqRef.current) return;

        if (
          ovRes.status === 401 ||
          ovRes.status === 403 ||
          listRes.status === 401 ||
          listRes.status === 403
        ) {
          const errBody = (await ovRes.json().catch(() => ({}))) as { error?: string };
          setAuthError(
            errBody.error || '错误：未检测到管理员权限，请通过 Cloudflare Access 登录授权邮箱',
          );
          setRows([]);
          setNextCursor(null);
          setPinnedMaxSeq(null);
          return;
        }

        if (!ovRes.ok || !listRes.ok) {
          const errBody = (
            await (!ovRes.ok ? ovRes : listRes).json().catch(() => ({}))
          ) as { error?: string };
          setStatusNotice(errBody.error || '错误：读取后台汇总数据失败，请刷新重试');
          return;
        }

        const ovData = (await ovRes.json()) as AdminOverviewResponse;
        const listData = (await listRes.json()) as AdminSubmissionsListResponse;

        if (token !== requestSeqRef.current) return;

        setOverview(ovData);
        setRows(listData.items ?? []);
        setNextCursor(listData.nextCursor ?? null);
        setPinnedMaxSeq(
          typeof listData.maxSeq === 'number' && Number.isFinite(listData.maxSeq)
            ? listData.maxSeq
            : null,
        );
        setSelectedSeqs([]);
      } catch {
        if (token === requestSeqRef.current) {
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
    void loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
  }, [appliedQuery, enterpriseType, loadOverviewAndFirstPage, viewStatus]);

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

      const res = await fetch(`/admin/api/v1/submissions?${params.toString()}`, {
        credentials: 'same-origin',
      });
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
    async (seqs: number[], nextStatus: SubmissionStatus) => {
      if (seqs.length === 0) return;
      try {
        const res = await fetch('/admin/api/v1/submissions/status', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seqs, status: nextStatus }),
        });

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setStatusNotice(err.error || '错误：更新记录状态失败');
          return;
        }

        setStatusNotice(
          nextStatus === 'deleted'
            ? `已将 ${seqs.length} 条记录移入回收站`
            : `已恢复 ${seqs.length} 条记录`,
        );
        if (drawerRow && seqs.includes(drawerRow.seq)) {
          setDrawerRow(null);
        }
        await loadOverviewAndFirstPage(viewStatus, appliedQuery, enterpriseType);
      } catch {
        setStatusNotice('错误：网络异常，更新记录状态失败');
      }
    },
    [appliedQuery, drawerRow, enterpriseType, loadOverviewAndFirstPage, viewStatus],
  );

  const handleCleanupOrphans = async () => {
    if (cleaningOrphans) return;
    setCleaningOrphans(true);
    try {
      const res = await fetch('/admin/api/v1/files/cleanup-orphans', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusNotice(err.error || '错误：清理超 24 小时未提交附件失败');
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
                    href={`/admin/api/v1/files/${encodeURIComponent(primaryFile.fileId)}?download=1`}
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
        width: viewStatus === 'deleted' ? 156 : 108,
        render: (_: unknown, row: AdminSubmissionRow) => (
          <Space size={12}>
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
          单份上限 50 MB（.zip），超 24 小时未提交的临时文件可清理
        </div>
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
    : '收集设置';

  return (
    <AppShell
      title="高端医疗装备征集与需求调研 · 管理后台"
      variant="admin"
      headerActions={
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
            <span>{collectingLabel} · 收集设置与二维码</span>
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
        </>
      }
    >
      {authError ? (
        <div className="itei-notice-bar itei-notice-bar--error" role="alert">
          <span>{authError}</span>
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
                placeholder="搜索单位、科室、产品或回执号"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onSearch={(val) => setAppliedQuery(val.trim())}
                onClear={() => setAppliedQuery('')}
                style={{ width: 296 }}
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
