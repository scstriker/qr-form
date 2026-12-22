import React from 'react';
import type { EnterpriseType } from '../../shared/schema-types';
import { blankTemplatesForSide } from '../../shared/pdf/catalog';

export interface TemplateDownloadBarProps {
  side: EnterpriseType | '';
}

const PdfFavicon: React.FC = () => (
  <svg
    className="itei-template-download__icon"
    viewBox="0 0 20 20"
    width="20"
    height="20"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M5 1.75h6.2L15.25 6v12.25H5V1.75Z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path
      d="M11.1 1.75V6h4.15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path
      d="M7.1 10.1h5.8M7.1 12.7h5.8M7.1 15.3h3.8"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
);

export const TemplateDownloadBar: React.FC<TemplateDownloadBarProps> = ({ side }) => {
  const templates = blankTemplatesForSide(side);
  if (templates.length === 0) return null;

  return (
    <div className="itei-template-downloads" data-testid="template-downloads">
      {templates.map((item) => (
        <a
          key={item.kind}
          className="itei-template-download"
          href={item.href}
          download={item.filename}
          aria-label={item.downloadLabel}
          title={item.downloadLabel}
        >
          <PdfFavicon />
          <span className="itei-template-download__text">如需打印填写，可下载空白模板。</span>
        </a>
      ))}
    </div>
  );
};

export default TemplateDownloadBar;
