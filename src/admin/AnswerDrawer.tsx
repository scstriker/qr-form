import React, { useState } from 'react';
import { Button, Drawer, Space } from 'antd';
import type {
  AdminSubmissionRow,
  FieldSchema,
  FormTemplate,
  SubmissionAttachmentItem,
} from '../../shared/schema-types';
import { extractPrimaryLabel } from '../../shared/template';
import { formatBeijingTime } from './utils/export-core';

export interface AnswerDrawerProps {
  open: boolean;
  row: AdminSubmissionRow | null;
  template: FormTemplate;
  onClose: () => void;
  onToggleStatus?: (row: AdminSubmissionRow) => Promise<void> | void;
}

const TH_STYLE: React.CSSProperties = {
  width: 168,
  padding: '9px 12px',
  textAlign: 'left',
  verticalAlign: 'top',
  backgroundColor: 'var(--surface-sunken)',
  borderBottom: '1px solid var(--border)',
  color: 'var(--ink-muted)',
  fontWeight: 600,
  fontSize: 13,
};

const TD_STYLE: React.CSSProperties = {
  padding: '9px 12px',
  verticalAlign: 'top',
  backgroundColor: 'var(--surface)',
  borderBottom: '1px solid var(--border)',
  color: 'var(--ink)',
  fontSize: 14,
  wordBreak: 'break-word',
};

function formatAttachmentSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 KB';
  if (sizeBytes >= 1_000_000) return `${(sizeBytes / 1_000_000).toFixed(2)} MB`;
  return `${Math.max(0.1, Math.round((sizeBytes / 1024) * 10) / 10)} KB`;
}

function renderAttachment(att: SubmissionAttachmentItem): React.ReactElement {
  const mime = (att.mimeType || '').toLowerCase();
  const isImage = mime.startsWith('image/');
  const previewUrl = `/admin/api/v1/files/${att.fileId}`;
  const downloadUrl = `/admin/api/v1/files/${att.fileId}?download=1`;
  const sizeLabel = formatAttachmentSize(att.sizeBytes);

  return (
    <div
      key={att.fileId}
      style={{
        padding: '10px 12px',
        border: '1px solid var(--border)',
        backgroundColor: 'var(--surface-sunken)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span className="tabular-nums">
          {att.originalName}（{sizeLabel}）
        </span>
        <a
          href={downloadUrl}
          download={att.originalName}
          style={{ fontWeight: 600, fontSize: 13 }}
        >
          {isImage ? '下载原图' : '下载 PDF 查看'}
        </a>
      </div>

      {isImage && (
        <img
          src={previewUrl}
          alt={att.originalName}
          loading="lazy"
          style={{
            display: 'block',
            maxWidth: '100%',
            maxHeight: 280,
            marginTop: 8,
            border: '1px solid var(--border)',
            objectFit: 'contain',
            backgroundColor: '#ffffff',
          }}
        />
      )}
    </div>
  );
}

function renderFieldValue(field: FieldSchema, row: AdminSubmissionRow): React.ReactNode {
  if (field.type === 'file') {
    const files = (row.files ?? [])
      .filter((f) => f.fieldId === field.id)
      .sort((a, b) => a.ordinal - b.ordinal);
    if (files.length === 0) return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
    return <div style={{ display: 'grid', gap: 8 }}>{files.map(renderAttachment)}</div>;
  }

  const raw = row.answers[field.id];

  if (field.type === 'number') {
    if (raw === null || raw === undefined || raw === '') {
      return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
    }
    const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isFinite(num)) {
      return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
    }
    return (
      <span className="tabular-nums">
        {String(num)}
        {field.unit ? ` ${field.unit}` : ''}
      </span>
    );
  }

  if (field.type === 'checkbox') {
    if (!Array.isArray(raw) || raw.length === 0) {
      return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
    }
    const labels = raw.map((v) => {
      const s = String(v);
      return field.options?.find((o) => o.value === s)?.label ?? s;
    });
    return <span>{labels.join('、')}</span>;
  }

  if (field.type === 'radio' || field.type === 'select') {
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
    }
    const s = String(raw);
    return <span>{field.options?.find((o) => o.value === s)?.label ?? s}</span>;
  }

  if (raw === null || raw === undefined || String(raw) === '') {
    return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
  }

  return (
    <span style={field.type === 'textarea' ? { whiteSpace: 'pre-wrap' } : undefined}>
      {String(raw)}
    </span>
  );
}

/**
 * Read-only submission detail & attachment inspection drawer (works in both Active and Recycle Bin views).
 */
export function AnswerDrawer({
  open,
  row,
  template,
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

  const title = row
    ? `序号 ${row.seq} · ${extractPrimaryLabel(template, row.answers)}`
    : '填报详情';

  return (
    <Drawer
      open={open}
      width={640}
      placement="right"
      onClose={onClose}
      title={title}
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
                {isDeleted ? '恢复为有效' : '移入回收站'}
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
          <div className="itei-section-header">
            <h3 className="itei-section-title" style={{ fontSize: 16 }}>
              提交信息
            </h3>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 24 }}>
            <tbody>
              <tr>
                <th scope="row" style={TH_STYLE}>
                  序号
                </th>
                <td style={TD_STYLE} className="tabular-nums">
                  {row.seq}
                </td>
              </tr>
              <tr>
                <th scope="row" style={TH_STYLE}>
                  记录状态
                </th>
                <td style={TD_STYLE}>{isDeleted ? '回收站' : '有效记录'}</td>
              </tr>
              <tr>
                <th scope="row" style={TH_STYLE}>
                  提交时间（北京时间）
                </th>
                <td style={TD_STYLE} className="tabular-nums">
                  {formatBeijingTime(row.submittedAt)}
                </td>
              </tr>
              <tr>
                <th scope="row" style={TH_STYLE}>
                  回执号
                </th>
                <td style={TD_STYLE} className="code">
                  {row.receipt}
                </td>
              </tr>
              <tr>
                <th scope="row" style={TH_STYLE}>
                  自报前序回执
                </th>
                <td style={TD_STYLE} className="code">
                  {row.previousReceipt || '—'}
                </td>
              </tr>
            </tbody>
          </table>

          <div className="itei-section-header">
            <h3 className="itei-section-title" style={{ fontSize: 16 }}>
              填报内容
            </h3>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {template.fields.map((field) => (
                <tr key={field.id}>
                  <th scope="row" style={TH_STYLE}>
                    {field.label}
                  </th>
                  <td style={TD_STYLE}>{renderFieldValue(field, row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Drawer>
  );
}
