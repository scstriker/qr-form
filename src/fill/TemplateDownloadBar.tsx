import React from 'react';
import type { EnterpriseType } from '../../shared/schema-types';
import { blankTemplatesForSide } from '../../shared/pdf/catalog';

export interface TemplateDownloadBarProps {
  side: EnterpriseType | '';
}

export const TemplateDownloadBar: React.FC<TemplateDownloadBarProps> = ({ side }) => {
  const templates = blankTemplatesForSide(side);
  if (templates.length === 0) return null;

  return (
    <div className="itei-template-downloads" data-testid="template-downloads">
      <p className="itei-template-downloads__hint">
        可先下载空白模板，便于打印或分配填写任务。下载不会提交或清空当前填写内容。
      </p>
      <div className="itei-template-downloads__actions">
        {templates.map((item) => (
          <a
            key={item.kind}
            className="itei-upload-btn"
            href={item.href}
            download={item.filename}
          >
            {item.downloadLabel}
          </a>
        ))}
      </div>
    </div>
  );
};

export default TemplateDownloadBar;
