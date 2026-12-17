import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Input, Popover, Space, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type {
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
  FieldSchema,
  SubmissionStatus,
} from '../../shared/schema-types';
import { FORM_TEMPLATE } from '../../shared/template';
import { AppShell } from '../components/AppShell';
import { AnswerDrawer } from './AnswerDrawer';
import { PublishModal } from './PublishModal';
import { exportAttachmentsZip, exportWorkbookXlsx } from './exporters';
import { formatBeijingTime } from './utils/export-core';

const PAGE_LIMIT = 50;
const VISIBLE_COLS_KEY = `iteiform:v21:cols:${FORM_TEMPLATE.templateId}`;

function formatStorageBytes(bytes: number): { num: string; unit: string } {
  if (!Number.isFinite(bytes) || bytes <= 0) return { num: '0', unit: 'KB' };
  if (bytes < 1_000_000) return { num: (bytes / 1024).toFixed(1), unit: 'KB' };
  if (bytes < 1_000_000_000) return { num: (bytes / 1_000_000).toFixed(2), unit: 'MB' };
  return { num: (bytes / 1_000_000_000).toFixed(2), unit: 'GB' };
}

function formatCellText(field: FieldSchema, row: AdminSubmissionRow): string {
  if (field.type === 'file') {
    const count = (row.files ?? []).filter((f) => f.fieldId === field.id).length;
    return count > 0 ? `${count} 份附件` : '—';
  }
  const raw = row.answers[field.id];
  if (raw === null || raw === undefined || raw === '') return '—';

  if (field.type === 'number') {
    const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isFinite(num)) return '—';
    return typeof field.precision === 'number' ? num.toFixed(field.precision) : String(num);
  }

  if (field.type === 'checkbox') {
    if (!Array.isArray(raw) || raw.length === 0) return '—';
    return raw
      .map((item) => {
        const s = String(item);
        return field.options?.find((o) => o.value === s)?.label ?? s;
      })
      .join('、');
  }

  if (field.type === 'radio' || field.type === 'select') {
    const s = String(raw);
    return field.options?.find((o) => o.value === s)?.label ?? s;
  }

  return String(raw);
}

export function AdminPage(): React.ReactElement {
  const template = FORM_TEMPLATE;

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [statusTab, setStatusTab] = useState<SubmissionStatus>('active');
  const [searchInput, setSearchInput] = useState<string>('');
  const [appliedQuery, setAppliedQuery] = useState<string>('');

  const [rows, setRows] = useState<AdminSubmissionRow[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [selectedSeqs, setSelectedSeqs] = useState<number[]>([]);
  const [drawerRow, setDrawerRow] = useState<AdminSubmissionRow | null>(null);
  const [publishOpen, setPublishOpen] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);

  const [visibleFieldIds, setVisibleFieldIds] = useState<string[]>(() => {
    const allIds = template.fields.map((f) => f.id);
    try {
      const saved = globalThis.localStorage?.getItem(VISIBLE_COLS_KEY);
      if (!saved) return allIds;
      const parsed = JSON.parse(saved) as unknown;
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((id): id is string => typeof id === 'string' && allIds.includes(id));
        if (valid.length > 0) return valid;
      }
    } catch {
      // Ignore storage error
    }
    return allIds;
  });

  const loadOverviewAndFirstPage = useCallback(
    async (targetStatus: SubmissionStatus, targetQuery: string) => {
      setLoading(true);
      setAuthError(null);

      try {
        const params = new URLSearchParams();
        params.set('status', targetStatus);
        params.set('limit', String(PAGE_LIMIT));
        if (targetQuery.trim()) params.set('q', targetQuery.trim());

        const [ovRes, listRes] = await Promise.all([
          fetch('/admin/api/v1/overview', { credentials: 'same-origin' }),
          fetch(`/admin/api/v1/submissions?${params.toString()}`, { credentials: 'same-origin' }),
        ]);

        if (ovRes.status === 401 || ovRes.status === 403 || listRes.status === 401 || listRes.status === 403) {
          const errBody = (await ovRes.json().catch(() => ({}))) as { error?: string };
          setAuthError(
            errBody.error || '错误：未检测到管理员权限，请通过 Cloudflare Access 登录授权邮箱',
          );
          setLoading(false);
          return;
        }

        if (!ovRes.ok || !listRes.ok) {
          setStatusNotice('错误：读取后台汇总数据失败，请刷新重试');
          setLoading(false);
          return;
        }

        const ovData = (await ovRes.json()) as AdminOverviewResponse;
        const listData = (await listRes.json()) as AdminSubmissionsListResponse;

        setOverview(ovData);
        setRows(listData.items ?? []);
        setNextCursor(listData.nextCursor);
        setSelectedSeqs([]);
      } catch {
        setStatusNotice('错误：网络连接异常，无法访问管理后台接口');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadOverviewAndFirstPage(statusTab, appliedQuery);
  }, [appliedQuery, loadOverviewAndFirstPage, statusTab]);

  const handleLoadMore = async () => {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams();
      params.set('status', statusTab);
      params.set('limit', String(PAGE_LIMIT));
      params.set('cursor', String(nextCursor));
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());

      const res = await fetch(`/admin/api/v1/submissions?${params.toString()}`, {
        credentials: 'same-origin',
      });
      if (res.ok) {
        const data = (await res.json()) as AdminSubmissionsListResponse;
        setRows((prev) => [...prev, ...(data.items ?? [])]);
        setNextCursor(data.nextCursor);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleBulkStatusChange = useCallback(
    async (seqs: number[], nextStatus: SubmissionStatus) => {
      if (seqs.length === 0) return;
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
      await loadOverviewAndFirstPage(statusTab, appliedQuery);
    },
    [appliedQuery, drawerRow, loadOverviewAndFirstPage, statusTab],
  );

  const handleCleanupOrphans = async () => {
    const res = await fetch('/admin/api/v1/files/cleanup-orphans', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (!res.ok) {
      setStatusNotice('错误：清理孤儿附件失败');
      return;
    }
    const body = (await res.json()) as { deletedCount: number; freedBytes: number };
    const formatted = formatStorageBytes(body.freedBytes);
    setStatusNotice(
      `已清理 ${body.deletedCount} 个满 48 小时未绑定附件，释放 ${formatted.num} ${formatted.unit}`,
    );
    await loadOverviewAndFirstPage(statusTab, appliedQuery);
  };

  const handleExportExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const slug = overview?.config.slug ?? template.defaultSlug;
      const result = await exportWorkbookXlsx({
        template,
        slug,
        query: appliedQuery,
        onProgress: (msg) => setStatusNotice(msg),
      });
      setStatusNotice(`导出完成：${result.fileName}（${result.rowCount} 条记录，${result.attachmentCount} 份附件索引）`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：导出 Excel 失败');
    } finally {
      setExporting(false);
    }
  };

  const handleExportZip = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const slug = overview?.config.slug ?? template.defaultSlug;
      const result = await exportAttachmentsZip({
        template,
        slug,
        query: appliedQuery,
        onProgress: (msg) => setStatusNotice(msg),
      });
      if (result.fileCount === 0) {
        setStatusNotice('当前有效记录中没有可打包下载的附件');
      } else {
        setStatusNotice(`附件打包完成：共 ${result.volumeCount} 卷，${result.fileCount} 份文件`);
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : '错误：打包下载附件失败');
    } finally {
      setExporting(false);
    }
  };

  const handleVisibleColsChange = (checkedValues: string[]) => {
    const next = checkedValues.length > 0 ? checkedValues : [template.fields[0]!.id];
    setVisibleFieldIds(next);
    try {
      globalThis.localStorage?.setItem(VISIBLE_COLS_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const columns: ColumnsType<AdminSubmissionRow> = useMemo(() => {
    const visibleSet = new Set(visibleFieldIds);

    const baseLeft: ColumnsType<AdminSubmissionRow> = [
      {
        title: '序号',
        dataIndex: 'seq',
        key: 'seq',
        width: 72,
        fixed: 'left',
        align: 'right',
        render: (seq: number) => <span className="tabular-nums">{seq}</span>,
      },
      {
        title: '提交时间',
        dataIndex: 'submittedAt',
        key: 'submittedAt',
        width: 172,
        render: (ts: number) => <span className="tabular-nums">{formatBeijingTime(ts)}</span>,
      },
      {
        title: '回执号',
        dataIndex: 'receipt',
        key: 'receipt',
        width: 176,
        render: (val: string) => <span className="code">{val}</span>,
      },
      {
        title: '前序回执',
        dataIndex: 'previousReceipt',
        key: 'previousReceipt',
        width: 176,
        render: (val: string | null) =>
          val ? <span className="code">{val}</span> : <span style={{ color: 'var(--ink-muted)' }}>—</span>,
      },
    ];

    const dynamicCols: ColumnsType<AdminSubmissionRow> = template.fields
      .filter((f) => visibleSet.has(f.id))
      .map((field) => ({
        title: field.excelColumn,
        key: field.id,
        width: field.type === 'textarea' ? 240 : 180,
        align: field.type === 'number' ? ('right' as const) : ('left' as const),
        ellipsis: true,
        render: (_: unknown, record: AdminSubmissionRow) => (
          <span className={field.type === 'number' ? 'tabular-nums' : undefined}>
            {formatCellText(field, record)}
          </span>
        ),
      }));

    const actionCol: ColumnsType<AdminSubmissionRow> = [
      {
        title: '操作',
        key: '_actions',
        width: 156,
        fixed: 'right',
        render: (_: unknown, record: AdminSubmissionRow) => (
          <Space size={8} onClick={(e) => e.stopPropagation()}>
            <Button size="small" type="link" onClick={() => setDrawerRow(record)}>
              详情
            </Button>
            <Button
              size="small"
              type="link"
              danger={record.status === 'active'}
              onClick={() =>
                void handleBulkStatusChange(
                  [record.seq],
                  record.status === 'active' ? 'deleted' : 'active',
                )
              }
            >
              {record.status === 'active' ? '移入回收站' : '恢复'}
            </Button>
          </Space>
        ),
      },
    ];

    return [...baseLeft, ...dynamicCols, ...actionCol];
  }, [handleBulkStatusChange, template.fields, visibleFieldIds]);

  const storageFmt = formatStorageBytes(overview?.totalFileBytes ?? 0);

  return (
    <AppShell
      title={overview?.config.title ?? template.title}
      variant="admin"
      showBanner={true}
      navItems={[
        {
          key: 'active',
          label: `有效汇总（${overview?.totalActive ?? 0}）`,
          active: statusTab === 'active',
          onClick: () => setStatusTab('active'),
        },
        {
          key: 'deleted',
          label: `回收站（${overview?.totalDeleted ?? 0}）`,
          active: statusTab === 'deleted',
          onClick: () => setStatusTab('deleted'),
        },
      ]}
      headerActions={
        <>
          <button
            type="button"
            className="itei-header-btn"
            onClick={() => setPublishOpen(true)}
            disabled={!overview}
          >
            投放与二维码
          </button>
          <button
            type="button"
            className="itei-header-btn"
            onClick={() => void loadOverviewAndFirstPage(statusTab, appliedQuery)}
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
          <div className="itei-kpi-grid">
            <div className="itei-kpi-tile">
              <div className="itei-kpi-tile__label">有效收集</div>
              <div className="itei-kpi-tile__value">
                {overview?.totalActive ?? 0}
                <span className="itei-kpi-tile__unit">份</span>
              </div>
            </div>

            <div className="itei-kpi-tile">
              <div className="itei-kpi-tile__label">今日新增</div>
              <div className="itei-kpi-tile__value">
                {overview?.todayActive ?? 0}
                <span className="itei-kpi-tile__unit">份</span>
              </div>
            </div>

            <div className="itei-kpi-tile">
              <div className="itei-kpi-tile__label">附件存储占用</div>
              <div className="itei-kpi-tile__value">
                {storageFmt.num}
                <span className="itei-kpi-tile__unit">{storageFmt.unit}</span>
              </div>
            </div>

            <div
              className={`itei-kpi-tile${overview && !overview.config.isOpen ? ' itei-kpi-tile--highlight' : ''}`}
            >
              <div className="itei-kpi-tile__label">收集状态</div>
              <div
                className="itei-kpi-tile__value"
                style={{
                  fontSize: 20,
                  color: overview?.config.isOpen ? 'var(--success)' : 'var(--brand-red)',
                }}
              >
                {overview?.config.isOpen ? '收集中' : '已暂停'}
                <span className="itei-kpi-tile__unit">
                  · 回收站 {overview?.totalDeleted ?? 0} 份
                </span>
              </div>
            </div>
          </div>

          {statusNotice && (
            <div
              className={`itei-notice-bar${statusNotice.startsWith('错误：') ? ' itei-notice-bar--error' : ''}`}
              style={{ marginBottom: 16 }}
              role="status"
            >
              <span>{statusNotice}</span>
              <Button size="small" type="text" onClick={() => setStatusNotice(null)}>
                关闭
              </Button>
            </div>
          )}

          <div className="itei-toolbar">
            <div className="itei-toolbar__group">
              <Input.Search
                allowClear
                placeholder="检索企业名称、填报内容或回执号"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onSearch={(val) => setAppliedQuery(val.trim())}
                style={{ width: 300 }}
              />

              <Popover
                trigger="click"
                placement="bottomLeft"
                content={
                  <Checkbox.Group
                    value={visibleFieldIds}
                    onChange={(vals) => handleVisibleColsChange(vals as string[])}
                    style={{ display: 'grid', gap: 8, maxWidth: 260 }}
                  >
                    {template.fields.map((f) => (
                      <Checkbox key={f.id} value={f.id}>
                        {f.excelColumn}
                      </Checkbox>
                    ))}
                  </Checkbox.Group>
                }
              >
                <Button>列显隐（{visibleFieldIds.length}/{template.fields.length}）</Button>
              </Popover>
            </div>

            <div className="itei-toolbar__group">
              {selectedSeqs.length > 0 && statusTab === 'active' && (
                <Button
                  danger
                  onClick={() => void handleBulkStatusChange(selectedSeqs, 'deleted')}
                >
                  移入回收站（已选 {selectedSeqs.length} 条）
                </Button>
              )}

              {selectedSeqs.length > 0 && statusTab === 'deleted' && (
                <Button
                  type="primary"
                  onClick={() => void handleBulkStatusChange(selectedSeqs, 'active')}
                >
                  恢复为有效（已选 {selectedSeqs.length} 条）
                </Button>
              )}

              {statusTab === 'active' && (
                <>
                  <Button
                    type="primary"
                    loading={exporting}
                    onClick={() => void handleExportExcel()}
                  >
                    导出 Excel
                  </Button>
                  <Button loading={exporting} onClick={() => void handleExportZip()}>
                    打包下载附件 ZIP
                  </Button>
                </>
              )}

              {(overview?.orphanCandidateCount ?? 0) > 0 && (
                <Button onClick={() => void handleCleanupOrphans()}>
                  清理过期未绑定附件（{overview!.orphanCandidateCount}）
                </Button>
              )}
            </div>
          </div>

          <div className="itei-table">
            <Table<AdminSubmissionRow>
              rowKey="seq"
              columns={columns}
              dataSource={rows}
              loading={loading}
              pagination={false}
              scroll={{ x: 'max-content' }}
              rowSelection={{
                selectedRowKeys: selectedSeqs,
                preserveSelectedRowKeys: true,
                onChange: (keys) => setSelectedSeqs(keys.map(Number)),
              }}
              onRow={(record) => ({
                onClick: () => setDrawerRow(record),
                style: { cursor: 'pointer' },
              })}
            />
          </div>

          {nextCursor !== null && (
            <div style={{ textAlign: 'center', marginTop: 16 }}>
              <Button loading={loadingMore} onClick={() => void handleLoadMore()}>
                加载更多记录
              </Button>
            </div>
          )}

          <PublishModal
            open={publishOpen}
            config={overview?.config ?? null}
            onClose={() => setPublishOpen(false)}
            onSaved={(updated) => {
              setOverview((prev) => (prev ? { ...prev, config: updated } : prev));
              setStatusNotice('收集投放设置已更新');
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
