import { scriptText } from '../components/ScriptText';
import { adminApiBase } from './api';
import React, { useState } from 'react';
import { Button, Drawer, Popconfirm } from 'antd';
import type {
  AdminSubmissionRow,
  FormTemplate,
  HospitalDemandItem,
  ScriptMap,
  ScriptRange,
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

function renderTextValue(value: string | undefined | null, ranges?: ScriptRange[]): React.ReactNode {
  if (value === undefined || value === null || value.trim() === '') {
    return <span style={{ color: 'var(--ink-muted)' }}>未填写</span>;
  }
  return scriptText(value, ranges);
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

function renderTechnicalRows(tech: TechnicalFields, prefix: string, scripts?: ScriptMap): React.ReactNode {
  return TECHNICAL_FIELD_DEFS.map((def) => (
    <tr key={def.key}>
      <th scope="row">{def.label}</th>
      <td>{renderTextValue(tech[def.key], scripts?.[prefix + '.' + def.key])}</td>
    </tr>
  ));
}

function renderHospitalDemandRows(item: HospitalDemandItem, index: number, scripts?: ScriptMap): React.ReactNode {
  return HOSPITAL_DEMAND_FIELD_DEFS.map((def) => (
    <tr key={def.key}>
      <th scope="row">{def.label}</th>
      <td>{renderTextValue(item[def.key], scripts?.['demands.' + index + '.' + def.key])}</td>
    </tr>
  ));
}

function renderAttachmentRow(att: SubmissionAttachmentItem): React.ReactElement {
  const downloadUrl = `${adminApiBase()}/files/${encodeURIComponent(att.fileId)}?download=1`;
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
        gap: '10px 16px',
        padding: '12px 16px',
        border: '1px solid var(--border-strong)',
        backgroundColor: 'var(--surface-sunken)',
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <div
          style={{
            fontWeight: 'var(--font-bold)',
            fontSize: 'var(--text-base)',
            lineHeight: 'var(--leading-base)',
            color: 'var(--ink)',
            wordBreak: 'break-word',
          }}
        >
          {displayName}
        </div>
        <div
          className="tabular-nums"
          style={{
            fontSize: 'var(--text-base)',
            lineHeight: 'var(--leading-base)',
            color: 'var(--ink-muted)',
          }}
        >
          {sizeLabel}（{att.sizeBytes} 字节）
        </div>
      </div>

      <a
        href={downloadUrl}
        download={displayName}
        className="itei-upload-btn"
        style={{ textDecoration: 'none' }}
      >
        下载附件
      </a>
    </div>
  );
}

/**
 * GOV.UK Frontend v6.0 aligned read-only submission detail drawer:
 * - Minimum 16px type floor (#6417), zero compact-size controls
 * - Borderless high-contrast status & entity tags (#6646)
 * - Safe top-right "关闭" button; destructive "移入回收站" isolated in bottom footer with Popconfirm
 */
export function AnswerDrawer({
  open,
  row,
  template = FORM_TEMPLATE,
  onClose,
  onToggleStatus,
}: AnswerDrawerProps): React.ReactElement {
  const scripts = row && isMedicalSubmissionAnswers(row.answers) ? row.answers.scripts : undefined;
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
      width={760}
      placement="right"
      onClose={onClose}
      title={drawerTitle}
      extra={row ? <Button onClick={onClose}>关闭</Button> : null}
      footer={
        row && onToggleStatus ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            {isDeleted ? (
              <Button
                type="primary"
                loading={toggling}
                onClick={() => void handleToggle()}
              >
                恢复记录
              </Button>
            ) : (
              <Popconfirm
                title="确认将该条记录移入回收站？"
                okText="确认移入"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleToggle()}
              >
                <Button danger loading={toggling}>
                  移入回收站
                </Button>
              </Popconfirm>
            )}
            <Button onClick={onClose}>关闭详情</Button>
          </div>
        ) : null
      }
    >
      {row && (
        <div>
          {/* 1. 提交元信息 */}
          <div className="itei-review-group">
            <div className="itei-review-group__head">
              <h3 className="itei-review-group__title">提交元信息</h3>
              <span
                className={
                  isDeleted
                    ? 'itei-tag itei-tag--lg itei-tag--danger'
                    : 'itei-tag itei-tag--lg itei-tag--active'
                }
              >
                {isDeleted ? '回收站' : '有效记录'}
              </span>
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
                {row.previousReceipt ? (
                  <tr>
                    <th scope="row">前序回执号</th>
                    <td className="code">{row.previousReceipt}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {/* 2. 业务内容 */}
          {isMedicalSubmissionAnswers(row.answers) ? (
            row.answers.enterpriseType === 'hospital' ? (
              <>
                <div className="itei-review-group">
                  <div className="itei-review-group__head">
                    <h3 className="itei-review-group__title">填报专家信息</h3>
                    <span className="itei-tag itei-tag--lg itei-tag--active">
                      医疗机构
                    </span>
                  </div>
                  <table className="itei-review-table">
                    <tbody>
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
                        攻关装备需求 {index + 1} · {scriptText(demand.equipmentName, scripts?.['demands.' + index + '.equipmentName'])}
                      </h3>
                    </div>
                    <table className="itei-review-table">
                      <tbody>{renderHospitalDemandRows(demand, index, scripts)}</tbody>
                    </table>
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="itei-review-group">
                  <div className="itei-review-group__head">
                    <h3 className="itei-review-group__title">填报信息</h3>
                    <span className="itei-tag itei-tag--lg itei-tag--info">
                      {row.answers.enterpriseType === 'whole'
                        ? '整机企业'
                        : '零部件企业'}
                    </span>
                  </div>
                  <table className="itei-review-table">
                    <tbody>
                      <tr>
                        <th scope="row">企业名称</th>
                        <td>{row.answers.enterprise}</td>
                      </tr>
                      <tr>
                        <th scope="row">填报人姓名</th>
                        <td>{row.answers.contactName}</td>
                      </tr>
                      <tr>
                        <th scope="row">联系电话</th>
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
                            <td>{scriptText(row.answers.productName, scripts?.productName)}</td>
                          </tr>
                          <tr>
                            <th scope="row">产品类型</th>
                            <td>{row.answers.productType}</td>
                          </tr>
                          <tr>
                            <th scope="row">所属环节</th>
                            <td>整机</td>
                          </tr>
                          {renderTechnicalRows(row.answers.whole, 'whole', scripts)}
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
                              {renderTechnicalRows(sub, 'subforms.' + index, scripts)}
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
                          <td>{scriptText(row.answers.productName, scripts?.productName)}</td>
                        </tr>
                        <tr>
                          <th scope="row">所属环节</th>
                          <td>{row.answers.category}</td>
                        </tr>
                        <tr>
                          <th scope="row">配套整机</th>
                          <td>{renderTextValue(row.answers.supportingMachine, scripts?.supportingMachine)}</td>
                        </tr>
                        {renderTechnicalRows(row.answers.part, 'part', scripts)}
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
                <span className="itei-tag itei-tag--lg itei-tag--neutral">
                  历史记录
                </span>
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

          {/* 3. 附件区域 */}
          {(!isMedicalSubmissionAnswers(row.answers) ||
            row.answers.enterpriseType !== 'hospital' ||
            sortedFiles.length > 0) && (
            <div className="itei-review-group" style={{ marginBottom: 0 }}>
              <div className="itei-review-group__head">
                <h3 className="itei-review-group__title">证明材料附件</h3>
              </div>
              <div style={{ padding: 16 }}>
                {sortedFiles.length > 0 ? (
                  <div style={{ display: 'grid', gap: 12 }}>
                    {sortedFiles.map(renderAttachmentRow)}
                  </div>
                ) : (
                  <div style={{ fontSize: 'var(--text-base)', color: 'var(--ink-muted)' }}>
                    无附件
                  </div>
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
