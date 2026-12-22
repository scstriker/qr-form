// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { ScriptRange } from '../shared/schema-types';
import { normalizeScripts } from '../shared/scripts';
import { FORM_TEMPLATE, MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import { validateSubmissionPayload } from '../shared/validator';
import { ScriptField, sanitizeEditorPasteHtml, sanitizeSingleLineScripts } from '../src/fill/ScriptField';

function shimEditorLayout(): void {
  const rect = {
    x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0,
    toJSON() { return this; },
  } as DOMRect;
  const rects = {
    length: 1,
    item: () => rect,
    0: rect,
    [Symbol.iterator]: function* () { yield rect; },
  } as unknown as DOMRectList;
  Range.prototype.getClientRects = () => rects;
  Range.prototype.getBoundingClientRect = () => rect;
  HTMLElement.prototype.getClientRects = () => rects;
}

beforeEach(shimEditorLayout);
afterEach(cleanup);

function Field({
  rows = 1,
  initial = '',
  initialRanges = [],
  mounted = true,
  onRecordChange,
}: {
  rows?: number;
  initial?: string;
  initialRanges?: ScriptRange[];
  mounted?: boolean;
  onRecordChange?: (text: string, ranges: ScriptRange[]) => void;
}) {
  const [value, setValue] = useState(initial);
  const [ranges, setRanges] = useState<ScriptRange[]>(initialRanges);
  return (
    <>
      {mounted ? (
        <ScriptField
          id="sample"
          label="技术参数"
          rows={rows}
          value={value}
          ranges={ranges}
          disabled={false}
          onFocus={() => {}}
          onChange={(text, marks) => {
            setValue(text);
            setRanges(marks);
            onRecordChange?.(text, marks);
          }}
        />
      ) : null}
      <output>{JSON.stringify({ value, ranges })}</output>
    </>
  );
}

function pasteHtml(target: Element, html: string, plain = ''): boolean {
  return fireEvent.paste(target, {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? html : type === 'text/plain' ? plain : '',
    },
  });
}

it('marks a multiline selection, replaces the other script, and clears without changing text', async () => {
  const initial = 'm2\nP额定';
  const { container } = render(<React.StrictMode><Field rows={4} initial={initial} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  input.setSelectionRange(4, 6);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('下标');
  await waitFor(() => expect(container.querySelector('sub')?.textContent).toBe('额定'));
  click('上标');
  expect(container.querySelector('sub')).toBeNull();
  expect(container.querySelector('sup')?.textContent).toBe('额定');
  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: initial, ranges: [[4, 6, 'sup']] }));
  click('清除上下标');
  expect(container.querySelector('sup,sub')).toBeNull();
  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: initial, ranges: [] }));
});

it('keeps supported clipboard marks and flattens multi-paragraph paste in a single-line field', async () => {
  const { container } = render(<React.StrictMode><Field /></React.StrictMode>);
  const html = '<p>H<sub>2</sub>O</p><p><b>m</b><span style="vertical-align:super">2</span></p>';
  fireEvent.paste(screen.getByRole('textbox'), {
    clipboardData: { getData: (type: string) => type === 'text/html' ? html : '' },
  });
  await waitFor(() => expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: 'H2O m2', ranges: [[1, 2, 'sub'], [5, 6, 'sup']] })));
  expect(container.querySelector('b,strong')).toBeNull();
});

it('commits rich pasted text and script ranges synchronously before editor chunk resolves so immediate unmount never loses data or duplicates text', () => {
  const changes: Array<{ text: string; ranges: ScriptRange[] }> = [];
  const { container, rerender } = render(
    <React.StrictMode>
      <Field
        rows={3}
        initial="灵敏度："
        mounted={true}
        onRecordChange={(text, ranges) => changes.push({ text, ranges })}
      />
    </React.StrictMode>,
  );

  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
  textarea.setSelectionRange(4, 4);
  const html = '<span>10<sup>−6</sup></span><br><span>Gd<sub>2</sub>O<sub>2</sub>S</span>';
  fireEvent.paste(textarea, {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? html : type === 'text/plain' ? '10−6\nGd2O2S' : '',
    },
  });

  expect(changes.length).toBeGreaterThanOrEqual(1);
  rerender(
    <React.StrictMode>
      <Field rows={3} initial="灵敏度：" mounted={false} />
    </React.StrictMode>,
  );

  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({
      value: '灵敏度：10−6\nGd2O2S',
      ranges: [
        [6, 8, 'sup'],
        [11, 12, 'sub'],
        [13, 14, 'sub'],
      ],
    }),
  );
});

it('C1 folds Word/WPS dirty HTML, style/script text, and preformatted tabs in a single-line field before validation', () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  const html =
    '<head><style>p{vertical-align:super}</style></head><script>alert(1)</script><pre>A\tB<sup>2</sup></pre>';
  pasteHtml(input, html, 'A\tB2');

  const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value).toBe('A B2');
  expect(snapshot.value).not.toMatch(/[\u0000-\u001F\u007F]/);
  expect(snapshot.value).not.toMatch(/vertical-align|alert|style/i);
  expect(snapshot.ranges).toEqual([[3, 4, 'sup']]);

  const payload = {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '示例整机医疗装备有限公司',
      contactName: '王工',
      phone: '13800138000',
      productName: snapshot.value,
      productType: '短板产品',
      whole: {
        techItem: '示例整机',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      subforms: [],
      scripts: { productName: snapshot.ranges },
    },
    files: [],
  };
  const validated = validateSubmissionPayload(FORM_TEMPLATE, payload);
  expect(validated.success).toBe(true);
  if (validated.success && validated.data.answers.enterpriseType !== 'hospital') {
    expect(validated.data.answers.productName).toBe('A B2');
    expect(normalizeScripts(payload.answers, validated.data.answers)).toEqual({
      productName: [[3, 4, 'sup']],
    });
  }
});

it('C2 replaces a mid-selection paste over existing marks without doubling under StrictMode', async () => {
  const { container } = render(
    <React.StrictMode>
      <Field rows={1} initial="P额定=OLD" initialRanges={[[1, 3, 'sub']]} />
    </React.StrictMode>,
  );
  const input = screen.getByRole('textbox') as HTMLInputElement;
  input.setSelectionRange(4, 7);
  pasteHtml(input, '10<sup>−6</sup>', '10−6');

  const expected = JSON.stringify({
    value: 'P额定=10−6',
    ranges: [
      [1, 3, 'sub'],
      [6, 8, 'sup'],
    ],
  });
  expect(container.querySelector('output')?.textContent).toBe(expected);

  await waitFor(() => {
    expect(container.querySelector('[role="textbox"]')).toBeTruthy();
    expect(container.querySelector('output')?.textContent).toBe(expected);
  });
  expect(container.querySelector('sub')?.textContent).toBe('额定');
  expect(container.querySelector('sup')?.textContent).toBe('−6');
});

it('neutralizes VT/FF and other illegal controls in rows>1 paste without destroying intentional newlines', () => {
  const { container } = render(
    <React.StrictMode>
      <Field rows={2} />
    </React.StrictMode>,
  );
  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
  const plain = '机型A\u000b续行\u000c再一行\n保留换行\u0000尾';
  const prevented = !fireEvent.paste(textarea, {
    clipboardData: {
      getData: (type: string) => (type === 'text/plain' ? plain : ''),
    },
  });
  if (!prevented) {
    fireEvent.change(textarea, { target: { value: plain } });
  }

  const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value).toBe('机型A\n续行\n再一行\n保留换行尾');
  expect(snapshot.value).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/);
  expect(snapshot.value.includes('\n')).toBe(true);

  const payload = {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part' as const,
      enterprise: '示例零部件有限公司',
      contactName: '赵工',
      phone: '13900139000',
      productName: '探测器',
      category: '关键零部件',
      supportingMachine: snapshot.value,
      part: {
        techItem: '探测器',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      scripts: {},
    },
    files: [],
  };
  const validated = validateSubmissionPayload(FORM_TEMPLATE, payload);
  expect(validated.success).toBe(true);
  if (validated.success) {
    expect(validated.data.answers.enterpriseType).toBe('part');
    if (validated.data.answers.enterpriseType === 'part') {
      expect(validated.data.answers.supportingMachine).toBe(snapshot.value);
      expect(normalizeScripts(payload.answers, validated.data.answers)).toEqual({});
    }
  }
});

it('sanitizes rich multiline paste that contains VT while keeping superscript marks', () => {
  const { container } = render(
    <React.StrictMode>
      <Field rows={2} />
    </React.StrictMode>,
  );
  fireEvent.paste(screen.getByRole('textbox'), {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html'
          ? '机型<sup>A</sup>\u000b续行'
          : type === 'text/plain'
            ? '机型A\u000b续行'
            : '',
    },
  });
  const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value).toBe('机型A\n续行');
  expect(snapshot.ranges).toEqual([[2, 3, 'sup']]);

  const payload = {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part' as const,
      enterprise: '示例零部件有限公司',
      contactName: '赵工',
      phone: '13900139000',
      productName: '探测器',
      category: '关键零部件',
      supportingMachine: snapshot.value,
      part: {
        techItem: '探测器',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      scripts: { supportingMachine: snapshot.ranges },
    },
    files: [],
  };
  const validated = validateSubmissionPayload(FORM_TEMPLATE, payload);
  expect(validated.success).toBe(true);
  if (validated.success) {
    expect(normalizeScripts(payload.answers, validated.data.answers)).toEqual({
      supportingMachine: [[2, 3, 'sup']],
    });
  }
});

async function mountMarkedEditor(container: HTMLElement, rows: number) {
  fireEvent.paste(screen.getByRole('textbox'), {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? 'X<sup>2</sup>' : type === 'text/plain' ? 'X2' : '',
    },
  });
  await waitFor(() => {
    expect(container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(container.querySelector('output')?.textContent).toBe(
      JSON.stringify({ value: 'X2', ranges: [[1, 2, 'sup']] }),
    );
  });
  return container.querySelector('[contenteditable="true"]')!;
}

it('folds tab/VT/FF on rows=1 editor paste and onUpdate after marks exist', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const editor = await mountMarkedEditor(container, 1);

  pasteHtml(editor, '<pre>A\tB</pre>', 'A\tB');
  await waitFor(() => {
    const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
      value: string;
      ranges: ScriptRange[];
    };
    expect(snapshot.value).toBe('X2A B');
  });
  let snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value).not.toMatch(/[\u0000-\u001F\u007F]/);
  expect(snapshot.ranges).toEqual([[1, 2, 'sup']]);
  expect(validateSubmissionPayload(FORM_TEMPLATE, {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '示例整机医疗装备有限公司',
      contactName: '王工',
      phone: '13800138000',
      productName: snapshot.value,
      productType: '短板产品',
      whole: {
        techItem: '示例整机',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      subforms: [],
      scripts: { productName: snapshot.ranges },
    },
    files: [],
  }).success).toBe(true);

  pasteHtml(editor, 'C\u000bD\u000cE', 'C\u000bD\u000cE');
  await waitFor(() => {
    snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
      value: string;
      ranges: ScriptRange[];
    };
    expect(snapshot.value.includes('\u000b')).toBe(false);
    expect(snapshot.value.includes('\u000c')).toBe(false);
  });
  snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value).toBe('X2A BC D E');
  expect(snapshot.value).not.toMatch(/[\u0000-\u001F\u007F]/);
  expect(snapshot.ranges).toEqual([[1, 2, 'sup']]);
  expect(validateSubmissionPayload(FORM_TEMPLATE, {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '示例整机医疗装备有限公司',
      contactName: '王工',
      phone: '13800138000',
      productName: snapshot.value,
      productType: '短板产品',
      whole: {
        techItem: '示例整机',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      subforms: [],
      scripts: { productName: snapshot.ranges },
    },
    files: [],
  }).success).toBe(true);
});

it('keeps rows>1 editor paste converting VT to newline without dropping intentional newlines', async () => {
  const { container } = render(<React.StrictMode><Field rows={2} /></React.StrictMode>);
  const editor = await mountMarkedEditor(container, 2);
  pasteHtml(editor, '<pre>A\u000bB\nC</pre>', 'A\u000bB\nC');
  await waitFor(() => {
    const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
      value: string;
      ranges: ScriptRange[];
    };
    expect(snapshot.value).toBe('X2A\nB\nC');
  });
  const snapshot = JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
  expect(snapshot.value.includes('\u000b')).toBe(false);
  expect(snapshot.ranges).toEqual([[1, 2, 'sup']]);
});

function readSnapshot(container: HTMLElement) {
  return JSON.parse(container.querySelector('output')!.textContent!) as {
    value: string;
    ranges: ScriptRange[];
  };
}

function editorView(container: HTMLElement): EditorView {
  const dom = container.querySelector('.ProseMirror') as HTMLElement & {
    editor?: { view: EditorView };
  };
  if (!dom.editor?.view) throw new Error('missing editor view');
  return dom.editor.view;
}

function setEditorCaret(view: EditorView, pos: number) {
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
}

async function mountMarkedField(
  rows: number,
  initial: string,
  start: number,
  end: number,
  kind: 'sup' | 'sub',
) {
  const rendered = render(
    <React.StrictMode>
      <Field rows={rows} initial={initial} />
    </React.StrictMode>,
  );
  const input = screen.getByRole('textbox') as HTMLInputElement | HTMLTextAreaElement;
  input.setSelectionRange(start, end);
  fireEvent.click(screen.getByRole('button', { name: kind === 'sup' ? '上标' : '下标' }));
  await waitFor(() => {
    expect(rendered.container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(rendered.container)).toEqual({
      value: initial,
      ranges: [[start, end, kind]],
    });
  });
  return rendered;
}

it('does not extend a trailing superscript or subscript when typing or pasting plain text', async () => {
  for (const rows of [1, 4] as const) {
    for (const kind of ['sup', 'sub'] as const) {
      cleanup();
      const typed = await mountMarkedField(rows, 'X2', 1, 2, kind);
      const typedView = editorView(typed.container);
      await act(async () => {
        setEditorCaret(typedView, typedView.state.doc.content.size - 1);
        typedView.dispatch(typedView.state.tr.insertText('Q'));
      });
      await waitFor(() => {
        expect(readSnapshot(typed.container)).toEqual({
          value: 'X2Q',
          ranges: [[1, 2, kind]],
        });
      });
      expect(typed.container.querySelector(kind)?.textContent).toBe('2');

      cleanup();
      const pasted = await mountMarkedField(rows, 'X2', 1, 2, kind);
      const pastedView = editorView(pasted.container);
      await act(async () => {
        setEditorCaret(pastedView, pastedView.state.doc.content.size - 1);
        fireEvent.paste(pastedView.dom, {
          clipboardData: {
            getData: (type: string) => (type === 'text/plain' ? 'AB' : ''),
          },
        });
      });
      await waitFor(() => {
        expect(readSnapshot(pasted.container)).toEqual({
          value: 'X2AB',
          ranges: [[1, 2, kind]],
        });
      });
      expect(pasted.container.querySelector(kind)?.textContent).toBe('2');
    }
  }
});

it('still applies an existing script mark when the caret is inside the marked run', async () => {
  const { container } = await mountMarkedField(1, 'X额定', 1, 3, 'sub');
  const view = editorView(container);
  await act(async () => {
    setEditorCaret(view, 3);
    view.dispatch(view.state.tr.insertText('Z'));
  });
  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({
      value: 'X额Z定',
      ranges: [[1, 4, 'sub']],
    });
  });
  expect(container.querySelector('sub')?.textContent).toBe('额Z定');
});

it('preserves ordinary spaces in rows=1 sanitization and keeps the editor document aligned with React state', async () => {
  expect(sanitizeSingleLineScripts('P  额定', [])).toEqual({ text: 'P  额定', ranges: [] });
  expect(sanitizeSingleLineScripts(' P额定 ', [])).toEqual({ text: ' P额定 ', ranges: [] });
  expect(sanitizeSingleLineScripts('A\tB2', [])).toEqual({ text: 'A B2', ranges: [] });

  const native = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'P  额定' } });
  expect(readSnapshot(native.container).value).toBe('P  额定');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' P额定 ' } });
  expect(readSnapshot(native.container).value).toBe(' P额定 ');

  cleanup();
  const { container } = render(
    <React.StrictMode>
      <Field rows={1} initial="X2" initialRanges={[[1, 2, 'sup']]} />
    </React.StrictMode>,
  );
  await waitFor(() => expect(container.querySelector('[contenteditable="true"]')).toBeTruthy());
  const view = editorView(container);
  await act(async () => {
    setEditorCaret(view, view.state.doc.content.size - 1);
    fireEvent.paste(view.dom, {
      clipboardData: {
        getData: (type: string) => (type === 'text/plain' ? 'P  额定' : ''),
      },
    });
  });
  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({
      value: 'X2P  额定',
      ranges: [[1, 2, 'sup']],
    });
  });
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('X2P  额定');

  const viewAfterPaste = editorView(container);
  await act(async () => {
    setEditorCaret(viewAfterPaste, viewAfterPaste.state.doc.content.size - 1);
    viewAfterPaste.dispatch(viewAfterPaste.state.tr.insertText('  '));
  });
  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({
      value: 'X2P  额定  ',
      ranges: [[1, 2, 'sup']],
    });
  });
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('X2P  额定  ');
});

it('folds rows=1 native pre/tab/VT/FF paste even without superscript or subscript marks', () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  const prevented = !pasteHtml(input, '<pre>A\tB2</pre>', 'A\tB2');
  expect(prevented).toBe(true);
  const snapshot = readSnapshot(container);
  expect(snapshot.value).toBe('A B2');
  expect(snapshot.value).not.toMatch(/[\u0000-\u001F\u007F]/);
  expect(snapshot.ranges).toEqual([]);
  expect(container.querySelector('[contenteditable="true"]')).toBeNull();

  const payload = {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole' as const,
      enterprise: '示例整机医疗装备有限公司',
      contactName: '王工',
      phone: '13800138000',
      productName: snapshot.value,
      productType: '短板产品',
      whole: {
        techItem: '示例整机',
        indicator: '指标',
        intl: '国际',
        domestic: '国内',
        goal2030: '目标2030',
        goal2035: '目标2035',
        evidence: '',
      },
      subforms: [],
    },
    files: [],
  };
  expect(validateSubmissionPayload(FORM_TEMPLATE, payload).success).toBe(true);

  cleanup();
  const vt = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const vtPrevented = !pasteHtml(
    screen.getByRole('textbox'),
    '<pre>A\u000bB\u000cC</pre>',
    'A\u000bB\u000cC',
  );
  expect(vtPrevented).toBe(true);
  expect(readSnapshot(vt.container).value).toBe('A B C');

  cleanup();
  const plain = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const ordinary = pasteHtml(screen.getByRole('textbox'), '', 'P  额定');
  expect(ordinary).toBe(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'P  额定' } });
  expect(readSnapshot(plain.container).value).toBe('P  额定');
});

const CHROME_WRAPPED_HTML = [
  '<html>',
  '<body>',
  '<!--StartFragment--><span>hello world</span><!--EndFragment-->',
  '</body>',
  '</html>',
].join('\r\n');

const WINDOWS_CF_HTML = [
  'Version:0.9',
  'StartHTML:0000000105',
  'EndHTML:0000000195',
  'StartFragment:0000000141',
  'EndFragment:0000000159',
  '<html>',
  '<body>',
  '<!--StartFragment-->hello world<!--EndFragment-->',
  '</body>',
  '</html>',
].join('\r\n');

function applyNativePasteIfNeeded(
  target: HTMLInputElement | HTMLTextAreaElement,
  prevented: boolean,
  plain: string,
) {
  if (!prevented) fireEvent.change(target, { target: { value: plain } });
}

it('keeps ordinary rows=1 paste unchanged when clipboard HTML only wraps the text with newlines', () => {
  const cases = [
    { html: CHROME_WRAPPED_HTML, plain: 'hello world' },
    { html: CHROME_WRAPPED_HTML.replace('hello world', 'P  额定'), plain: 'P  额定' },
    { html: WINDOWS_CF_HTML, plain: 'hello world' },
    { html: "<meta charset='utf-8'><span>hello world</span>", plain: 'hello world' },
  ];

  for (const { html, plain } of cases) {
    cleanup();
    const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    const prevented = !pasteHtml(input, html, plain);
    expect(readSnapshot(container).value).not.toBe(` ${plain} `);
    expect(readSnapshot(container).value).not.toMatch(/Version:|StartHTML|StartFragment/);
    applyNativePasteIfNeeded(input, prevented, plain);
    expect(readSnapshot(container).value).toBe(plain);
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe(plain);
  }
});

it('still folds rows=1 tab/VT paste wrapped in Chrome HTML and keeps superscript marks aligned', () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  const chromeTabHtml = CHROME_WRAPPED_HTML.replace('hello world', 'A\tB2');
  expect(pasteHtml(input, chromeTabHtml, 'A\tB2')).toBe(false);
  expect(readSnapshot(container).value).toBe('A B2');
  expect(readSnapshot(container).value).not.toMatch(/[\u0000-\u001F\u007F]/);

  cleanup();
  const vt = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const chromeVtHtml = CHROME_WRAPPED_HTML.replace('hello world', 'A\u000bB\u000cC');
  expect(pasteHtml(screen.getByRole('textbox'), chromeVtHtml, 'A\u000bB\u000cC')).toBe(false);
  expect(readSnapshot(vt.container).value).toBe('A B C');

  cleanup();
  const rich = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const richHtml = CHROME_WRAPPED_HTML.replace('hello world', 'H<sub>2</sub>O');
  pasteHtml(screen.getByRole('textbox'), richHtml, 'H2O');
  expect(readSnapshot(rich.container)).toEqual({
    value: 'H2O',
    ranges: [[1, 2, 'sub']],
  });

  cleanup();
  const richTab = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const richTabHtml = [
    '<html>',
    '<body>',
    '<!--StartFragment--><pre>A\tB<sup>2</sup></pre><!--EndFragment-->',
    '</body>',
    '</html>',
  ].join('\r\n');
  pasteHtml(screen.getByRole('textbox'), richTabHtml, 'A\tB2');
  expect(readSnapshot(richTab.container)).toEqual({
    value: 'A B2',
    ranges: [[3, 4, 'sup']],
  });
  expect(readSnapshot(richTab.container).value).not.toMatch(/[\u0000-\u001F\u007F]/);
});

it('inserts HTML-only ordinary paste visible text and still folds illegal controls', () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  expect(pasteHtml(input, '<span>hello world</span>', '')).toBe(false);
  expect(readSnapshot(container)).toEqual({ value: 'hello world', ranges: [] });
  expect(input.value).toBe('hello world');

  cleanup();
  const folded = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  expect(pasteHtml(screen.getByRole('textbox'), '<span>A\tB</span>', '')).toBe(false);
  expect(readSnapshot(folded.container).value).toBe('A B');
  expect(readSnapshot(folded.container).value).not.toMatch(/[\u0000-\u001F\u007F]/);

  cleanup();
  const rich = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  pasteHtml(screen.getByRole('textbox'), 'H<sub>2</sub>O', '');
  expect(readSnapshot(rich.container)).toEqual({
    value: 'H2O',
    ranges: [[1, 2, 'sub']],
  });
});

it('does not swallow a second paste while the rich editor chunk is loading', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  pasteHtml(input, '10<sup>−6</sup>', '10−6');
  expect(readSnapshot(container)).toEqual({
    value: '10−6',
    ranges: [[2, 4, 'sup']],
  });
  expect(screen.getByText('正在载入上下标编辑器…')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLInputElement).readOnly).toBe(true);

  pasteHtml(screen.getByRole('textbox'), '', 'MORE');
  expect(readSnapshot(container)).toEqual({
    value: '10−6MORE',
    ranges: [[2, 4, 'sup']],
  });

  await waitFor(() => {
    expect(container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(container)).toEqual({
      value: '10−6MORE',
      ranges: [[2, 4, 'sup']],
    });
  });
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('10−6MORE');
  expect(container.querySelector('sup')?.textContent).toBe('−6');
  expect(readSnapshot(container).value).not.toBe('10−610−6MORE');
});

it('keeps a replacement paste made while the rich editor chunk is loading', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const input = screen.getByRole('textbox') as HTMLInputElement;
  pasteHtml(input, 'X<sup>2</sup>', 'X2');
  expect(readSnapshot(container)).toEqual({
    value: 'X2',
    ranges: [[1, 2, 'sup']],
  });
  expect(screen.getByText('正在载入上下标编辑器…')).toBeTruthy();

  const loadingInput = screen.getByRole('textbox') as HTMLInputElement;
  loadingInput.setSelectionRange(0, loadingInput.value.length);
  pasteHtml(loadingInput, '', 'Y3');
  expect(readSnapshot(container)).toEqual({
    value: 'Y3',
    ranges: [],
  });

  await waitFor(() => {
    expect(container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(container)).toEqual({
      value: 'Y3',
      ranges: [],
    });
  });
  expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('Y3');
  expect(container.querySelector('sup,sub')).toBeNull();
  expect(readSnapshot(container).value).not.toBe('X2');
});

it('never turns pasted stylesheet CSS into superscript or subscript marks', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const styleInput = screen.getByRole('textbox') as HTMLInputElement;
  const stylePrevented = !pasteHtml(
    styleInput,
    '<head><style>p{vertical-align:super}</style></head><p>hello</p>',
    'hello',
  );
  applyNativePasteIfNeeded(styleInput, stylePrevented, 'hello');
  expect(readSnapshot(container)).toEqual({ value: 'hello', ranges: [] });
  expect(container.querySelector('sup,sub')).toBeNull();

  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({ value: 'hello', ranges: [] });
    const editor = container.querySelector('[contenteditable="true"]');
    if (editor) expect(editor.querySelector('sup,sub')).toBeNull();
  });
  expect(container.querySelector('sup,sub')).toBeNull();
  expect(container.textContent).not.toMatch(/vertical-align|stylesheet/i);

  cleanup();
  const c1 = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  pasteHtml(
    screen.getByRole('textbox'),
    '<head><style>p{vertical-align:super}</style></head><script>alert(1)</script><pre>A\tB<sup>2</sup></pre>',
    'A\tB2',
  );
  expect(readSnapshot(c1.container)).toEqual({
    value: 'A B2',
    ranges: [[3, 4, 'sup']],
  });
  await waitFor(() => {
    expect(c1.container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(c1.container)).toEqual({
      value: 'A B2',
      ranges: [[3, 4, 'sup']],
    });
  });
  expect(c1.container.querySelector('sup')?.textContent).toBe('2');
  expect(c1.container.querySelector('p')?.textContent).toBe('A B2');
  expect(c1.container.textContent).not.toMatch(/vertical-align|alert\(1\)/i);
});

async function clearMountedEditor(container: HTMLElement) {
  const view = editorView(container);
  await act(async () => {
    const { doc } = view.state;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(doc, 1, Math.max(1, doc.content.size - 1)))
        .deleteSelection(),
    );
  });
  await waitFor(() => {
    expect(readSnapshot(container).value).toBe('');
  });
}

it('strips pasted stylesheets and keeps consecutive spaces in editor clipboard HTML', () => {
  const stripped = sanitizeEditorPasteHtml(
    '<head><style>p{vertical-align:super}</style></head><script>alert(1)</script><p>hello</p>',
  );
  expect(stripped).toMatch(/hello/);
  expect(stripped).not.toMatch(/vertical-align|alert\(1\)|<style|<script|<head/i);

  const spaced = sanitizeEditorPasteHtml('<span>P  额定</span>');
  expect(spaced.includes('P  额定')).toBe(false);
  expect(spaced.replace(/\u00a0/g, ' ').replace(/&nbsp;/gi, ' ')).toContain('P  额定');

  const word = sanitizeEditorPasteHtml(
    '<style>.MsoSuper{vertical-align:super}</style>H<span class="MsoSuper">2</span>O',
  );
  expect(word).toMatch(/vertical-align:\s*super/i);
  expect(word).not.toMatch(/<style/i);
});

it('after editor load, stylesheet CSS must not mark ordinary pasted text', async () => {
  for (const rows of [1, 2] as const) {
    cleanup();
    const { container } = render(<React.StrictMode><Field rows={rows} /></React.StrictMode>);
    await mountMarkedEditor(container, rows);
    await clearMountedEditor(container);
    const editor = container.querySelector('[contenteditable="true"]')!;

    pasteHtml(
      editor,
      '<head><style>p{vertical-align:super}</style></head><p>hello</p>',
      'hello',
    );
    await waitFor(() => {
      expect(readSnapshot(container)).toEqual({ value: 'hello', ranges: [] });
    });
    expect(container.querySelector('sup,sub')).toBeNull();

    await clearMountedEditor(container);
    pasteHtml(editor, '<style>span{vertical-align:sub}</style><span>hello</span>', 'hello');
    await waitFor(() => {
      expect(readSnapshot(container)).toEqual({ value: 'hello', ranges: [] });
    });
    expect(container.querySelector('sup,sub')).toBeNull();

    await clearMountedEditor(container);
    pasteHtml(
      editor,
      '<style>*{vertical-align:super}</style><pre>A\tB<sup>2</sup></pre>',
      'A\tB2',
    );
    await waitFor(() => {
      expect(readSnapshot(container)).toEqual({
        value: rows === 1 ? 'A B2' : 'A\tB2',
        ranges: rows === 1 ? [[3, 4, 'sup']] : [[3, 4, 'sup']],
      });
    });
    expect(container.querySelector('sup')?.textContent).toBe('2');
    expect(container.querySelector('p')?.textContent).toBe(rows === 1 ? 'A B2' : 'A\tB2');
  }
});

it('after editor load, HTML paste preserves consecutive ordinary spaces', async () => {
  for (const rows of [1, 2] as const) {
    cleanup();
    const { container } = render(<React.StrictMode><Field rows={rows} /></React.StrictMode>);
    await mountMarkedEditor(container, rows);
    await clearMountedEditor(container);
    const editor = container.querySelector('[contenteditable="true"]')!;

    pasteHtml(editor, '<span>P  额定</span>', 'P  额定');
    await waitFor(() => {
      expect(readSnapshot(container)).toEqual({ value: 'P  额定', ranges: [] });
    });
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toBe('P  额定');

    await clearMountedEditor(container);
    pasteHtml(editor, '', 'P  额定');
    await waitFor(() => {
      expect(readSnapshot(container).value).toBe('P  额定');
    });
  }
});

it('first paste of Word MsoSuper and MsoSub marks the encoded run even after the stylesheet is stripped', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  pasteHtml(
    screen.getByRole('textbox'),
    '<style>.MsoSuper{vertical-align:super}</style>H<span class="MsoSuper">2</span>O',
    'H2O',
  );
  expect(readSnapshot(container)).toEqual({
    value: 'H2O',
    ranges: [[1, 2, 'sup']],
  });
  await waitFor(() => {
    expect(container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(container)).toEqual({
      value: 'H2O',
      ranges: [[1, 2, 'sup']],
    });
  });
  expect(container.querySelector('sup')?.textContent).toBe('2');

  cleanup();
  const sub = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  pasteHtml(
    screen.getByRole('textbox'),
    'H<span class="MsoSub">2</span>O',
    'H2O',
  );
  expect(readSnapshot(sub.container)).toEqual({
    value: 'H2O',
    ranges: [[1, 2, 'sub']],
  });
  await waitFor(() => {
    expect(sub.container.querySelector('[contenteditable="true"]')).toBeTruthy();
    expect(readSnapshot(sub.container)).toEqual({
      value: 'H2O',
      ranges: [[1, 2, 'sub']],
    });
  });
  expect(sub.container.querySelector('sub')?.textContent).toBe('2');

  cleanup();
  const styleOnly = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  const styleInput = screen.getByRole('textbox') as HTMLInputElement;
  const stylePrevented = !pasteHtml(
    styleInput,
    '<head><style>.MsoSuper{vertical-align:super}</style></head><p>hello</p>',
    'hello',
  );
  applyNativePasteIfNeeded(styleInput, stylePrevented, 'hello');
  expect(readSnapshot(styleOnly.container)).toEqual({ value: 'hello', ranges: [] });
  expect(styleOnly.container.querySelector('sup,sub')).toBeNull();
});

it('after editor load, Word MsoSuper marks only the encoded run and C1 stays A B2', async () => {
  const { container } = render(<React.StrictMode><Field rows={1} /></React.StrictMode>);
  await mountMarkedEditor(container, 1);
  await clearMountedEditor(container);
  const editor = container.querySelector('[contenteditable="true"]')!;

  pasteHtml(
    editor,
    '<style>.MsoSuper{vertical-align:super}</style>H<span class="MsoSuper">2</span>O',
    'H2O',
  );
  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({ value: 'H2O', ranges: [[1, 2, 'sup']] });
  });
  expect(container.querySelector('sup')?.textContent).toBe('2');

  await clearMountedEditor(container);
  pasteHtml(
    editor,
    '<head><style>p{vertical-align:super}</style></head><script>alert(1)</script><pre>A\tB<sup>2</sup></pre>',
    'A\tB2',
  );
  await waitFor(() => {
    expect(readSnapshot(container)).toEqual({
      value: 'A B2',
      ranges: [[3, 4, 'sup']],
    });
  });
  expect(container.querySelector('sup')?.textContent).toBe('2');
  expect(container.querySelector('p')?.textContent).toBe('A B2');
});
