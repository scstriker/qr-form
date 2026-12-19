import React, { useState } from 'react';
import { Button, Drawer, Space } from 'antd';
import type {
  AdminSubmissionRow,
  FormTemplate,
  HospitalDemandItem,
  SubmissionAttachmentItem,
  TechnicalFields,
} from '../../shared/schema-types';
import {
  FORM_TEMPLATE,
  HOSPITAL_DEMAND_FIELD_DEFS,
  TECHNICAL_FIELD_DEFS,
  extractPrimaryLabel,
  isMedicalSubmissionAnswers,
} from '../../shared/template';
import { formatBeijingTime } from './utils/export-core';

export interface AnswerDrawerProps {
  open: boolean;
  row: AdminSubmissionRow | null;
  template?: FormTemplate;
  onClose: () => void;
  onToggleStatus?: (row: AdminSubmissionRow) => Promise<void> | void;
}

function formatAttachmentBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 B';
  if (sizeBytes < 1024) return `${Math.trunc(sizeBytes)} B`;
  if (sizeBytes < 1_000_000) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / 1_000_000).toFixed(2)} MB`;
}

function renderTextValue(value: string | undefined | null): React.ReactNode {
  if (value === undefined || value === null || value.trim() === '') {
    return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
  }
  return value;
}

function formatLegacyUnknownValue(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') {
    return '—';
  }
  if (typeof raw === 'string') {
    return raw.trim() === '' ? '—' : raw;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return '—';
    return raw
      .map((item) => (typeof item === 'object' ? JSON.stringify(item) : String(item)))
      .join('、');
  }
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

function renderTechnicalRows(tech: TechnicalFields): React.ReactNode {
  return TECHNICAL_FIELD_DEFS.map((def) => (
    <tr key={def.key}>
      <th scope="row">{def.label}</th>
      <td>{renderTextValue(tech[def.key])}</td>
    </tr>
  ));
}

function renderHospitalDemandRows(item: HospitalDemandItem): React.ReactNode {
  return HOSPITAL_DEMAND_FIELD_DEFS.map((def) => (
    <tr key={def.key}>
      <th scope="row">{def.label}</th>
      <td>{renderTextValue(item[def.key])}</td>
    </tr>
  ));
}

function renderAttachmentRow(att: SubmissionAttachmentItem): React.ReactElement {
  const downloadUrl = `/admin/api/v1/files/${encodeURIComponent(att.fileId)}?download=1`;
  const sizeLabel = formatAttachmentBytes(att.sizeBytes);
  const displayName = att.originalName?.trim() || `${att.fileId}.zip`;

  return (
    <div
      key={att.fileId}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px 16px',
        padding: '10px 14px',
        border: '1px solid var(--border)',
        backgroundColor: 'var(--surface-sunken)',
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 240px' }}>
        <div
          style={{
            fontWeight: 600,
            fontSize: 14,
            color: 'var(--ink)',
            wordBreak: 'break-word',
          }}
        >
          {displayName}
        </div>
        <div className="tabular-nums" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
          {sizeLabel}（{att.sizeBytes} 字节）
        </div>
      </div>

      <a
        href={downloadUrl}
        download={displayName}
        className="ant-btn ant-btn-default ant-btn-sm"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: 32,
          padding: '0 12px',
          border: '1px solid var(--brand-navy)',
          borderRadius: 2,
          backgroundColor: 'var(--surface)',
          color: 'var(--brand-navy)',
          fontSize: 13,
          fontWeight: 600,
          textDecoration: 'none',
        }}
      >
        下载附件
      </a>
    </div>
  );
}

/**
 * Strictly read-only submission detail drawer:
 * - Pure text rendering (`white-space: pre-wrap`), zero HTML injection
 * - Full nested presentation for whole enterprise, independent part enterprise, and hospital clinical demand survey
 * - Graceful key-value fallback for legacy historical records
 */
export function AnswerDrawer({
  open,
  row,
  template = FORM_TEMPLATE,
  onClose,
  onToggleStatus,
}: AnswerDrawerProps): React.ReactElement {
  const [toggling, setToggling] = useState(false);
  const isDeleted = row?.status === 'deleted';

  const handleToggle = async () => {
    if (!row || !onToggleStatus || toggling) return;
    setToggling(true);
    try {
      await onToggleStatus(row);
    } finally {
      setToggling(false);
    }
  };

  const drawerUnitLabel = row
    ? isMedicalSubmissionAnswers(row.answers)
      ? row.answers.enterpriseType === 'hospital'
        ? row.answers.hospitalName
        : row.answers.enterprise
      : extractPrimaryLabel(template, row.answers)
    : '';

  const drawerTitle = row ? `提交编号 ${row.seq} · ${drawerUnitLabel}` : '填报详情';

  const sortedFiles = row
    ? [...(row.files ?? [])].sort((a, b) => a.ordinal - b.ordinal)
    : [];

  return (
    <Drawer
      open={open}
      width={680}
      placement="right"
      onClose={onClose}
      title={drawerTitle}
      extra={
        row ? (
          <Space size={8}>
            {onToggleStatus && (
              <Button
                size="small"
                danger={!isDeleted}
                loading={toggling}
                onClick={() => void handleToggle()}
              >
                {isDeleted ? '恢复' : '移入回收站'}
              </Button>
            )}
            <Button size="small" onClick={onClose}>
              关闭
            </Button>
          </Space>
        ) : null
      }
    >
      {row && (
        <div>
          {/* 1. 提交元信息 */}
          <div className="itei-review-group">
            <div className="itei-review-group__head">
              <h3 className="itei-review-group__title">提交元信息</h3>
            </div>
            <table className="itei-review-table">
              <tbody>
                <tr>
                  <th scope="row">提交编号</th>
                  <td className="tabular-nums">{row.seq}</td>
                </tr>
                <tr>
                  <th scope="row">回执号</th>
                  <td className="code">{row.receipt}</td>
                </tr>
                <tr>
                  <th scope="row">提交时间</th>
                  <td className="tabular-nums">{formatBeijingTime(row.submittedAt)}</td>
                </tr>
                <tr>
                  <th scope="row">状态</th>
                  <td>{isDeleted ? '回收站' : '有效记录'}</td>
                </tr>
                {row.previousReceipt ? (
                  <tr>
                    <th scope="row">前序回执号</th>
                    <td className="code">{row.previousReceipt}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {/* 2. 业务内容：整机企业 / 零部件企业 / 医疗机构 vs 旧库历史数据平铺兜底 */}
          {isMedicalSubmissionAnswers(row.answers) ? (
            row.answers.enterpriseType === 'hospital' ? (
              <>
                <div className="itei-review-group">
                  <div className="itei-review-group__head">
                    <h3 className="itei-review-group__title">填报专家信息</h3>
                  </div>
                  <table className="itei-review-table">
                    <tbody>
                      <tr>
                        <th scope="row">填报主体</th>
                        <td>医疗机构</td>
                      </tr>
                      <tr>
                        <th scope="row">所在单位</th>
                        <td>{row.answers.hospitalName}</td>
                      </tr>
                      <tr>
                        <th scope="row">临床科室</th>
                        <td>{row.answers.department}</td>
                      </tr>
                      <tr>
                        <th scope="row">专家姓名</th>
                        <td>{row.answers.expertName}</td>
                      </tr>
                      <tr>
                        <th scope="row">职务职称</th>
                        <td>{row.answers.title}</td>
                      </tr>
                      <tr>
                        <th scope="row">联系电话</th>
                        <td className="tabular-nums">{row.answers.phone}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {row.answers.demands.map((demand, index) => (
                  <div key={`demand_${index}`} className="itei-review-group">
                    <div className="itei-review-group__head">
                      <h3 className="itei-review-group__title">
                        攻关装备需求 {index + 1} · {demand.equipmentName}
                      </h3>
                    </div>
                    <table className="itei-review-table">
                      <tbody>{renderHospitalDemandRows(demand)}</tbody>
                    </table>
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="itei-review-group">
                  <div className="itei-review-group__head">
                    <h3 className="itei-review-group__title">填报信息</h3>
                  </div>
                  <table className="itei-review-table">
                    <tbody>
                      <tr>
                        <th scope="row">填报主体</th>
                        <td>
                          {row.answers.enterpriseType === 'whole'
                            ? '整机企业'
                            : '零部件企业'}
                        </td>
                      </tr>
                      <tr>
                        <th scope="row">企业名称</th>
                        <td>{row.answers.enterprise}</td>
                      </tr>
                      <tr>
                        <th scope="row">填报人姓名</th>
                        <td>{row.answers.contactName}</td>
                      </tr>
                      <tr>
                        <th scope="row">手机号</th>
                        <td className="tabular-nums">{row.answers.phone}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {row.answers.enterpriseType === 'whole' ? (
                  <>
                    <div className="itei-review-group">
                      <div className="itei-review-group__head">
                        <h3 className="itei-review-group__title">主产品信息</h3>
                      </div>
                      <table className="itei-review-table">
                        <tbody>
                          <tr>
                            <th scope="row">产品名称</th>
                            <td>{row.answers.productName}</td>
                          </tr>
                          <tr>
                            <th scope="row">产品类型</th>
                            <td>{row.answers.productType}</td>
                          </tr>
                          <tr>
                            <th scope="row">所属环节</th>
                            <td>整机</td>
                          </tr>
                          {renderTechnicalRows(row.answers.whole)}
                        </tbody>
                      </table>
                    </div>

                    {row.answers.subforms.length > 0 ? (
                      row.answers.subforms.map((sub, index) => (
                        <div key={`subform_${index}`} className="itei-review-group">
                          <div className="itei-review-group__head">
                            <h3 className="itei-review-group__title">
                              配套部件 {index + 1} · {sub.category}
                            </h3>
                          </div>
                          <table className="itei-review-table">
                            <tbody>
                              <tr>
                                <th scope="row">所属环节</th>
                                <td>{sub.category}</td>
                              </tr>
                              {renderTechnicalRows(sub)}
                            </tbody>
                          </table>
                        </div>
                      ))
                    ) : (
                      <div className="itei-review-group">
                        <table className="itei-review-table">
                          <tbody>
                            <tr>
                              <th scope="row">配套部件</th>
                              <td>
                                <span style={{ color: 'var(--ink-muted)' }}>
                                  无配套部件
                                </span>
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="itei-review-group">
                    <div className="itei-review-group__head">
                      <h3 className="itei-review-group__title">主产品信息</h3>
                    </div>
                    <table className="itei-review-table">
                      <tbody>
                        <tr>
                          <th scope="row">产品名称</th>
                          <td>{row.answers.productName}</td>
                        </tr>
                        <tr>
                          <th scope="row">所属环节</th>
                          <td>{row.answers.category}</td>
                        </tr>
                        <tr>
                          <th scope="row">配套整机</th>
                          <td>{renderTextValue(row.answers.supportingMachine)}</td>
                        </tr>
                        {renderTechnicalRows(row.answers.part)}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )
          ) : (
            <div className="itei-review-group">
              <div className="itei-review-group__head">
                <h3 className="itei-review-group__title">历史记录内容</h3>
              </div>
              <table className="itei-review-table">
                <tbody>
                  {Object.entries(row.answers).length > 0 ? (
                    Object.entries(row.answers).map(([key, val]) => {
                      const fieldLabel =
                        template.fields.find((f) => f.id === key)?.label ?? key;
                      const formatted = formatLegacyUnknownValue(val);
                      return (
                        <tr key={key}>
                          <th scope="row">{fieldLabel}</th>
                          <td>
                            {formatted === '—' ? (
                              <span style={{ color: 'var(--ink-muted)' }}>—</span>
                            ) : (
                              formatted
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <th scope="row">填报数据</th>
                      <td>
                        <span style={{ color: 'var(--ink-muted)' }}>无字段内容</span>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* 3. 附件区域（仅企业侧或含历史附件时展示） */}
          {(!isMedicalSubmissionAnswers(row.answers) ||
            row.answers.enterpriseType !== 'hospital' ||
            sortedFiles.length > 0) && (
            <div className="itei-review-group" style={{ marginBottom: 0 }}>
              <div className="itei-review-group__head">
                <h3 className="itei-review-group__title">证明材料附件</h3>
              </div>
              <div style={{ padding: 14 }}>
                {sortedFiles.length > 0 ? (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {sortedFiles.map(renderAttachmentRow)}
                  </div>
                ) : (
                  <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>无</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default AnswerDrawer;
