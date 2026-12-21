// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import * as zipStructureModule from '../shared/zip-structure';
import {
  ZipFileUpload,
  purgeLegacyFillCaches,
  type ZipUploadItemState,
} from '../src/fill/ZipFileUpload';
import { ReceiptView } from '../src/fill/ReceiptView';

interface MockXhrRecord {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  aborted: boolean;
  status: number;
  responseText: string;
  upload: {
    onprogress: ((ev: ProgressEvent<EventTarget>) => void) | null;
    onload: (() => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
  triggerProgress: (loaded: number, total: number) => void;
  triggerResponse: (status: number, jsonBody: unknown) => void;
}

function installMockXhr() {
  const instances: MockXhrRecord[] = [];
  const sendSpy = vi.fn();
  const abortSpy = vi.fn();

  class FakeXMLHttpRequest {
    public method = '';
    public url = '';
    public headers: Record<string, string> = {};
    public body: unknown = null;
    public aborted = false;
    public status = 0;
    public responseText = '';
    public timeout = 0;

    public upload = {
      onprogress: null as ((ev: ProgressEvent<EventTarget>) => void) | null,
      onload: null as (() => void) | null,
    };

    public onload: (() => void) | null = null;
    public onerror: (() => void) | null = null;
    public ontimeout: (() => void) | null = null;
    public onabort: (() => void) | null = null;

    private record: MockXhrRecord;

    constructor() {
      const self = this;
      this.record = {
        get method() {
          return self.method;
        },
        get url() {
          return self.url;
        },
        get headers() {
          return self.headers;
        },
        get body() {
          return self.body;
        },
        get aborted() {
          return self.aborted;
        },
        set status(v: number) {
          self.status = v;
        },
        get status() {
          return self.status;
        },
        set responseText(v: string) {
          self.responseText = v;
        },
        get responseText() {
          return self.responseText;
        },
        upload: self.upload,
        get onload() {
          return self.onload;
        },
        get onerror() {
          return self.onerror;
        },
        get ontimeout() {
          return self.ontimeout;
        },
        get onabort() {
          return self.onabort;
        },
        triggerProgress(loaded: number, total: number) {
          act(() => {
            self.upload.onprogress?.({
              lengthComputable: true,
              loaded,
              total,
            } as ProgressEvent<EventTarget>);
            if (loaded >= total) {
              self.upload.onload?.();
            }
          });
        },
        triggerResponse(status: number, jsonBody: unknown) {
          act(() => {
            self.status = status;
            self.responseText =
              typeof jsonBody === 'string' ? jsonBody : JSON.stringify(jsonBody);
            self.onload?.();
          });
        },
      };
      instances.push(this.record);
    }

    open(method: string, url: string): void {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name: string, value: string): void {
      this.headers[name] = value;
    }

    send(body?: unknown): void {
      this.body = body;
      sendSpy(body);
    }

    abort(): void {
      this.aborted = true;
      abortSpy();
      this.onabort?.();
    }
  }

  vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);
  return { instances, sendSpy, abortSpy };
}

function createValidZipFile(fileName = '证明材料.zip'): File {
  const zipBytes = zipSync({
    '注册证.pdf': strToU8('%PDF-1.7\nmedical certificate sample'),
    '检验报告.txt': strToU8('inspection data'),
  });
  return new File([zipBytes], fileName, { type: 'application/zip' });
}

function ControlledUploadHarness(props: {
  slug?: string;
  generationKey?: number;
  quotaCanUpload?: boolean;
  onStateObserved?: (item: ZipUploadItemState | null) => void;
}) {
  const [item, setItem] = useState<ZipUploadItemState | null>(null);
  return (
    <div>
      <ZipFileUpload
        slug={props.slug ?? 'med-2026'}
        generationKey={props.generationKey ?? 0}
        quotaCanUpload={props.quotaCanUpload ?? true}
        item={item}
        onChange={(next) => {
          setItem(next);
          props.onStateObserved?.(next);
        }}
      />
      <span data-testid="observed-status">{item ? item.status : 'empty'}</span>
      <span data-testid="observed-file-id">{item?.fileId ?? ''}</span>
    </div>
  );
}

describe('Batch 2-C: ZipFileUpload, ReceiptView & purgeLegacyFillCaches', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('Test 1: purgeLegacyFillCaches removes legacy fill keys across localStorage/sessionStorage & IndexedDB while preserving admin keys', () => {
    window.localStorage.setItem('iteiform:draft:med:v1', '{"a":1}');
    window.localStorage.setItem('iteiform:snap:med:v1', '{"r":"F1"}');
    window.localStorage.setItem('iteiform_draft_old', '1');
    window.localStorage.setItem('iteiform_snapshot_old', '2');
    window.localStorage.setItem('medequip.survey.v2.form', '{"step":2}');
    window.localStorage.setItem('iteiform:v21:demo:tpl:draft', '{"savedAt":1}');
    window.localStorage.setItem('iteiform:v21:demo:tpl:snapshot', '{"seq":1}');
    // Must strictly preserve admin preferences and unrelated site keys
    window.localStorage.setItem('iteiform:admin:columns', '["seq","enterprise"]');
    window.localStorage.setItem('iteiform:admin:theme', 'light');
    window.localStorage.setItem('other_app_token', 'keep-me');

    window.sessionStorage.setItem('medequip.survey.session', 'temp');
    window.sessionStorage.setItem('iteiform:draft:session', 'temp2');
    window.sessionStorage.setItem('iteiform:admin:tab', 'active');

    const deleteDatabaseSpy = vi.fn();
    vi.stubGlobal('indexedDB', { deleteDatabase: deleteDatabaseSpy });

    purgeLegacyFillCaches();

    expect(window.localStorage.getItem('iteiform:draft:med:v1')).toBeNull();
    expect(window.localStorage.getItem('iteiform:snap:med:v1')).toBeNull();
    expect(window.localStorage.getItem('iteiform_draft_old')).toBeNull();
    expect(window.localStorage.getItem('iteiform_snapshot_old')).toBeNull();
    expect(window.localStorage.getItem('medequip.survey.v2.form')).toBeNull();
    expect(window.localStorage.getItem('iteiform:v21:demo:tpl:draft')).toBeNull();
    expect(window.localStorage.getItem('iteiform:v21:demo:tpl:snapshot')).toBeNull();

    expect(window.localStorage.getItem('iteiform:admin:columns')).toBe('["seq","enterprise"]');
    expect(window.localStorage.getItem('iteiform:admin:theme')).toBe('light');
    expect(window.localStorage.getItem('other_app_token')).toBe('keep-me');

    expect(window.sessionStorage.getItem('medequip.survey.session')).toBeNull();
    expect(window.sessionStorage.getItem('iteiform:draft:session')).toBeNull();
    expect(window.sessionStorage.getItem('iteiform:admin:tab')).toBe('active');

    expect(deleteDatabaseSpy).toHaveBeenCalledWith('medequip-survey-files');
  });

  it('Test 2: renders single-file input (no multiple) with exact button copy, and blocks >1 files, disguised PDF, and 22-byte empty ZIP with 0 XHR sends', async () => {
    const { sendSpy } = installMockXhr();
    const { container } = render(<ControlledUploadHarness />);

    const triggerBtn = screen.getByRole('button', {
      name: '选择 ZIP 压缩包',
    });
    expect(triggerBtn).toBeTruthy();

    const fileInputs = container.querySelectorAll('input[type="file"]');
    expect(fileInputs.length).toBe(1);
    const input = fileInputs[0] as HTMLInputElement;
    expect(input.hasAttribute('multiple')).toBe(false);
    expect(input.getAttribute('accept')).toBe(
      '.zip,application/zip,application/x-zip-compressed',
    );

    // 2a. Multi-file selection (> 1 file) -> immediate error, 0 XHR
    const valid1 = createValidZipFile('one.zip');
    const valid2 = createValidZipFile('two.zip');
    fireEvent.change(input, { target: { files: [valid1, valid2] } });

    await waitFor(() => {
      expect(screen.getByTestId('observed-status').textContent).toBe('error');
    });
    expect(screen.getByRole('alert').textContent).toContain(
      '错误：整份答卷最多只能上传 1 个 ZIP 文件',
    );
    expect(sendSpy).toHaveBeenCalledTimes(0);

    // 2b. Disguised PDF renamed to fake.zip -> caught by validateZipBlob, 0 XHR
    const fakePdfZip = new File(
      [strToU8('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF')],
      'fake.zip',
      { type: 'application/zip' },
    );
    fireEvent.change(input, { target: { files: [fakePdfZip] } });

    await waitFor(() => {
      expect(screen.getByTestId('observed-status').textContent).toBe('error');
      expect(screen.getByRole('alert').textContent).toMatch(/^错误：/);
    });
    expect(sendSpy).toHaveBeenCalledTimes(0);

    // 2c. 22-byte empty ZIP (PK\x05\x06 with 0 entries) -> caught by validateZipBlob, 0 XHR
    const emptyZipBytes = new Uint8Array(22);
    new DataView(emptyZipBytes.buffer).setUint32(0, 0x06054b50, true);
    const emptyZipFile = new File([emptyZipBytes], 'empty.zip', { type: 'application/zip' });
    fireEvent.change(input, { target: { files: [emptyZipFile] } });

    await waitFor(() => {
      expect(screen.getByTestId('observed-status').textContent).toBe('error');
      expect(screen.getByRole('alert').textContent).toMatch(/^错误：/);
    });
    expect(sendSpy).toHaveBeenCalledTimes(0);

    // 2d. 10,000,001-byte file is rejected by the fill-page precheck, 0 XHR
    const oversize = new File([new Uint8Array(10_000_001)], 'oversize.zip', {
      type: 'application/zip',
    });
    fireEvent.change(input, { target: { files: [oversize] } });
    await waitFor(() => {
      expect(screen.getByTestId('observed-status').textContent).toBe('error');
    });
    expect(screen.getByRole('alert').textContent).toContain('不能超过 10 MB');
    expect(sendSpy).toHaveBeenCalledTimes(0);
  });

  it('Test 3: streams valid ZIP via XHR.send(file), gates done on HTTP 201 (100% progress stays verifying without fileId), aborts & isolates late callbacks on generationKey bump or replace, and clears to null on 移除', async () => {
    const { instances, sendSpy, abortSpy } = installMockXhr();

    function ResettableHarness() {
      const [gen, setGen] = useState(1);
      const [item, setItem] = useState<ZipUploadItemState | null>(null);
      return (
        <div>
          <button
            type="button"
            data-testid="bump-gen"
            onClick={() => {
              setGen((g) => g + 1);
              setItem(null);
            }}
          >
            重置代数
          </button>
          <ZipFileUpload
            slug="medical-2026"
            generationKey={gen}
            item={item}
            onChange={(next) => {
              setItem(next);
            }}
          />
          <span data-testid="status">{item ? item.status : 'empty'}</span>
          <span data-testid="file-id">{item?.fileId ?? ''}</span>
        </div>
      );
    }

    const { container } = render(<ResettableHarness />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const validZip = createValidZipFile('高端医疗装备证明材料.zip');

    // Step A: Upload valid ZIP through full 201 gate
    fireEvent.change(input, { target: { files: [validZip] } });

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    const xhr1 = instances[0]!;
    expect(xhr1.method).toBe('POST');
    expect(xhr1.url).toBe('/api/v1/files');
    expect(xhr1.headers['Content-Type']).toBe('application/octet-stream');
    expect(xhr1.headers['X-Form-Slug']).toBe('medical-2026');
    expect(xhr1.headers['X-Field-Id']).toBe('evidenceZip');
    expect(xhr1.headers['X-File-Name']).toBe(encodeURIComponent('高端医疗装备证明材料.zip'));
    expect(xhr1.body).toBe(validZip);

    // Partial progress -> uploading (0..99), no fileId
    xhr1.triggerProgress(50, 100);
    expect(screen.getByTestId('status').textContent).toBe('uploading');
    expect(screen.getByTestId('file-id').textContent).toBe('');

    // 100% upload bytes sent BEFORE server responds -> verifying ("服务端校验中…"), STILL no fileId!
    xhr1.triggerProgress(100, 100);
    expect(screen.getByTestId('status').textContent).toBe('verifying');
    expect(screen.getByTestId('file-id').textContent).toBe('');
    expect(container.textContent).toContain('服务端校验中…');

    // Server responds 201 Created with fileId -> transitions to done with fileId
    xhr1.triggerResponse(201, {
      fileId: 'f_zip_001',
      originalName: '高端医疗装备证明材料.zip',
      sizeBytes: validZip.size,
      mimeType: 'application/zip',
    });

    expect(screen.getByTestId('status').textContent).toBe('done');
    expect(screen.getByTestId('file-id').textContent).toBe('f_zip_001');

    // Clicking "移除" clears item back to null
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(screen.getByTestId('status').textContent).toBe('empty');
    expect(screen.getByTestId('file-id').textContent).toBe('');

    // Step B: Start a second upload, then increment generationKey mid-flight -> aborts XHR and ignores late 201 response!
    const secondZip = createValidZipFile('第二份材料.zip');
    fireEvent.change(input, { target: { files: [secondZip] } });

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(2);
    });
    const xhr2 = instances[1]!;

    fireEvent.click(screen.getByTestId('bump-gen'));
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(xhr2.aborted).toBe(true);
    expect(screen.getByTestId('status').textContent).toBe('empty');

    // Simulate a late onload callback firing anyway after abort/reset -> must NOT pollute blank state
    xhr2.triggerResponse(201, { fileId: 'f_late_ghost' });
    expect(screen.getByTestId('status').textContent).toBe('empty');
    expect(screen.getByTestId('file-id').textContent).toBe('');

    // Step C: Simulate 507 PROJECT_QUOTA_EXCEEDED -> sets status: 'error' while keeping "移除" clickable
    const thirdZip = createValidZipFile('第三份材料.zip');
    fireEvent.change(input, { target: { files: [thirdZip] } });
    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(3);
    });
    const xhr3 = instances[2]!;
    xhr3.triggerResponse(507, {
      code: 'PROJECT_QUOTA_EXCEEDED',
      error: '错误：当前征集项目附件总容量已满，请移除附件后继续提交文字答卷',
    });
    expect(screen.getByTestId('status').textContent).toBe('error');
    expect(screen.getByRole('alert').textContent).toContain('总容量已满');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(screen.getByTestId('status').textContent).toBe('empty');

    // Step D: Simulate generationKey bump while validateZipBlob Promise is still pending -> late resolution never sends XHR!
    let resolveDeferredValidation!: (res: zipStructureModule.ZipStructureCheckResult) => void;
    const validateSpy = vi.spyOn(zipStructureModule, 'validateZipBlob').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeferredValidation = resolve;
        }),
    );

    const fourthZip = createValidZipFile('迟到校验.zip');
    fireEvent.change(input, { target: { files: [fourthZip] } });
    expect(screen.getByTestId('status').textContent).toBe('validating');

    fireEvent.click(screen.getByTestId('bump-gen'));
    expect(screen.getByTestId('status').textContent).toBe('empty');

    await act(async () => {
      resolveDeferredValidation({ valid: true, entryCount: 1 });
    });
    expect(sendSpy).toHaveBeenCalledTimes(3); // No 4th XHR sent!
    expect(screen.getByTestId('status').textContent).toBe('empty');
    validateSpy.mockRestore();
  });

  it('Test 4: ReceiptView renders strictly minimal elements ("提交成功", receipt code, "复制回执号", "重新填报") and invokes onReset', async () => {
    const onReset = vi.fn();
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextSpy },
      configurable: true,
    });

    const { container } = render(
      <ReceiptView
        receipt="F261217-8K4M2P9Q7V"
        seq={18}
        submittedAt={1797472800}
        onReset={onReset}
      />,
    );

    expect(screen.getByRole('heading', { name: '提交成功' })).toBeTruthy();
    expect(screen.getByText('F261217-8K4M2P9Q7V')).toBeTruthy();

    expect(screen.getByRole('button', { name: '下载回执及完整表单（PDF）' })).toBeTruthy();
    expect(screen.getByText('请填报人务必下载！')).toBeTruthy();
    expect(container.textContent).not.toContain('快照');
    expect(container.textContent).not.toContain('清空本机缓存');
    expect(container.textContent).not.toContain('凭回执号查询');

    const copyBtn = screen.getByRole('button', { name: '复制回执号' });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith('F261217-8K4M2P9Q7V');
      expect(screen.getByText('已复制')).toBeTruthy();
    });

    const resetBtn = screen.getByRole('button', { name: '重新填报' });
    fireEvent.click(resetBtn);
    expect(onReset).toHaveBeenCalledTimes(0);
    fireEvent.click(screen.getByRole('button', { name: /确认重新填报/ }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('Test 5: disables new upload trigger and shows notice when quotaCanUpload is false without blocking text submission', () => {
    render(<ControlledUploadHarness quotaCanUpload={false} />);
    const btn = screen.getByRole('button', {
      name: '选择 ZIP 压缩包',
    }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('继续填报并提交文字答卷');
  });
});
