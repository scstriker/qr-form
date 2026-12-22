import React, { useEffect, useRef, useState } from 'react';
import type { ScriptRange } from '../../shared/schema-types';

type EditorComponent = typeof import('./ScriptEditor').default;

export type ScriptCommand = 'sup' | 'sub' | 'clear';
export type InitialAction = {
  start: number;
  end: number;
  command: ScriptCommand | { html: string; event: ClipboardEvent };
};
export type ScriptFieldProps = {
  id: string;
  label: string;
  value: string;
  ranges?: ScriptRange[];
  placeholder?: string;
  rows?: number;
  disabled: boolean;
  onFocus: () => void;
  onChange: (text: string, ranges: ScriptRange[]) => void;
};

const RICH_SCRIPT_HTML_RE = /<(?:sub|sup)\b|vertical-align\s*:\s*(?:sub|super)\b|(?:^|[\s"'])Mso(?:Super|Sub)(?:[\s"']|$)/i;
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
  'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
  'SECTION', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL',
]);
const IGNORED_TAGS = new Set(['HEAD', 'META', 'LINK', 'STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'TITLE']);
const WORD_SUPER_CLASS_RE = /(?:^|\s)MsoSuper(?:\s|$)/i;
const WORD_SUB_CLASS_RE = /(?:^|\s)MsoSub(?:\s|$)/i;

function detectNodeScript(el: Element, inherited?: 'sup' | 'sub'): 'sup' | 'sub' | undefined {
  const tag = el.tagName.toUpperCase();
  if (tag === 'SUP') return 'sup';
  if (tag === 'SUB') return 'sub';
  const styleAttr = el.getAttribute('style') ?? '';
  if (/vertical-align\s*:\s*super\b/i.test(styleAttr)) return 'sup';
  if (/vertical-align\s*:\s*sub\b/i.test(styleAttr)) return 'sub';
  const className = el.getAttribute('class') ?? '';
  if (WORD_SUPER_CLASS_RE.test(className)) return 'sup';
  if (WORD_SUB_CLASS_RE.test(className)) return 'sub';
  return inherited;
}

const SINGLE_LINE_CTRL_RE = /[\u0000-\u001F\u007F]/;
const SINGLE_LINE_CTRL_FOLD_RE = /[\u0000-\u001F\u007F]+/g;
const SINGLE_LINE_PRE_HTML_RE = /<pre\b/i;
// Clipboard HTML wrappers commonly contain CR/LF; those markup newlines are not payload controls.
const SINGLE_LINE_HTML_PAYLOAD_CTRL_RE = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/;
const CLIPBOARD_FRAGMENT_START_RE = /<!--\s*StartFragment\s*-->/i;
const CLIPBOARD_FRAGMENT_END_RE = /<!--\s*EndFragment\s*-->/i;

function isSingleLineIllegalCtrl(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}

function foldPlainFallback(plainFallback: string, singleLine: boolean): string {
  if (singleLine) return plainFallback.replace(SINGLE_LINE_CTRL_FOLD_RE, ' ');
  return sanitizeMultilineScripts(plainFallback, []).text;
}

/** Strip Windows CF_HTML headers so Version/StartHTML lines never become field text. */
function extractClipboardHtml(html: string): string {
  if (!html) return html;
  const startMatch = CLIPBOARD_FRAGMENT_START_RE.exec(html);
  const endMatch = CLIPBOARD_FRAGMENT_END_RE.exec(html);
  if (startMatch && endMatch && endMatch.index > startMatch.index) {
    return html.slice(startMatch.index + startMatch[0].length, endMatch.index);
  }
  if (/^\s*Version:\d/i.test(html)) {
    const htmlTag = html.search(/<html[\s>]/i);
    if (htmlTag !== -1) return html.slice(htmlTag);
  }
  return html;
}

function leadingWhitespaceLength(text: string): number {
  return text.length - text.trimStart().length;
}

function remapShiftedRanges(
  ranges: ScriptRange[],
  delta: number,
  nextLength: number,
): ScriptRange[] {
  const nextRanges: ScriptRange[] = [];
  for (const [start, end, kind] of ranges) {
    const nextStart = Math.max(0, Math.min(nextLength, start + delta));
    const nextEnd = Math.max(0, Math.min(nextLength, end + delta));
    if (nextEnd <= nextStart) continue;
    const prev = nextRanges[nextRanges.length - 1];
    if (prev && prev[1] === nextStart && prev[2] === kind) prev[1] = nextEnd;
    else nextRanges.push([nextStart, nextEnd, kind]);
  }
  return nextRanges;
}

/** Drop wrapper-only edge spaces; keep the user's plain-text spaces when cores match. */
function reconcileSingleLineParsed(
  parsed: { text: string; ranges: ScriptRange[] },
  plainFallback: string,
): { text: string; ranges: ScriptRange[] } {
  const foldedPlain = foldPlainFallback(plainFallback, true);
  let nextText = parsed.text;
  if (foldedPlain) {
    if (parsed.text !== foldedPlain && parsed.text.trim() === foldedPlain.trim()) {
      nextText = foldedPlain;
    }
  } else if (parsed.text.trim() !== parsed.text) {
    nextText = parsed.text.trim();
  }
  if (nextText === parsed.text) return parsed;
  const delta = leadingWhitespaceLength(nextText) - leadingWhitespaceLength(parsed.text);
  return {
    text: nextText,
    ranges: remapShiftedRanges(parsed.ranges, delta, nextText.length),
  };
}

function singleLinePasteNeedsSanitize(html: string, plain: string): boolean {
  const fragment = extractClipboardHtml(html);
  return SINGLE_LINE_PRE_HTML_RE.test(fragment)
    || SINGLE_LINE_HTML_PAYLOAD_CTRL_RE.test(fragment)
    || SINGLE_LINE_CTRL_RE.test(plain);
}

function promoteWordScriptClasses(root: ParentNode): void {
  root.querySelectorAll('[class]').forEach((node) => {
    const el = node as HTMLElement;
    const className = el.getAttribute('class') ?? '';
    const style = el.getAttribute('style') ?? '';
    if (/vertical-align\s*:/i.test(style)) return;
    if (WORD_SUPER_CLASS_RE.test(className)) {
      el.setAttribute('style', `${style}${style && !style.trim().endsWith(';') ? ';' : ''}vertical-align:super`);
    } else if (WORD_SUB_CLASS_RE.test(className)) {
      el.setAttribute('style', `${style}${style && !style.trim().endsWith(';') ? ';' : ''}vertical-align:sub`);
    }
  });
}

function preserveConsecutiveHtmlSpaces(root: ParentNode): void {
  const doc = root.ownerDocument;
  if (!doc) return;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    nodes.push(current as Text);
  }
  for (const node of nodes) {
    const value = node.nodeValue ?? '';
    if (!/ {2,}/.test(value)) continue;
    node.nodeValue = value.replace(/ {2,}/g, (run) => '\u00a0'.repeat(run.length));
  }
}

/** Drop STYLE/SCRIPT/HEAD so pasted CSS or hidden markup cannot create marks. */
export function stripIgnoredClipboardMarkup(html: string): string {
  if (!html) return html;
  const extracted = extractClipboardHtml(html);
  if (typeof DOMParser === 'undefined') {
    return extracted
      .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
      .replace(/<(style|script|noscript|template|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(meta|link)\b[^>]*\/?>/gi, '');
  }
  const doc = new DOMParser().parseFromString(extracted, 'text/html');
  for (const tag of IGNORED_TAGS) {
    doc.querySelectorAll(tag).forEach((node) => node.remove());
  }
  return doc.body?.innerHTML ?? '';
}

/**
 * Sanitize clipboard HTML before TipTap/ProseMirror parses it.
 * Stylesheet rules must not become marks; consecutive ordinary spaces must survive HTML parsing.
 */
export function sanitizeEditorPasteHtml(html: string): string {
  if (!html) return html;
  const stripped = stripIgnoredClipboardMarkup(html);
  if (typeof DOMParser === 'undefined') return stripped;
  const doc = new DOMParser().parseFromString(stripped, 'text/html');
  if (!doc.body) return stripped;
  promoteWordScriptClasses(doc.body);
  preserveConsecutiveHtmlSpaces(doc.body);
  return doc.body.innerHTML;
}

/** True only when pasted content itself has super/sub elements or inline alignment. */
function clipboardHtmlHasScriptMarks(html: string): boolean {
  if (!html) return false;
  if (typeof DOMParser === 'undefined') {
    return RICH_SCRIPT_HTML_RE.test(stripIgnoredClipboardMarkup(html));
  }
  const doc = new DOMParser().parseFromString(extractClipboardHtml(html), 'text/html');
  const walk = (node: Node): boolean => {
    if (node.nodeType !== 1) return false;
    const el = node as Element;
    if (IGNORED_TAGS.has(el.tagName.toUpperCase())) return false;
    if (detectNodeScript(el)) return true;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (walk(child)) return true;
    }
    return false;
  };
  return Boolean(doc.body && walk(doc.body));
}

/** Keep intentional newlines/tabs; neutralize validator-illegal multiline controls. */
export function sanitizeMultilineScripts(
  text: string,
  ranges: ScriptRange[] = [],
): { text: string; ranges: ScriptRange[] } {
  const oldToNew = new Array<number>(text.length + 1);
  let out = '';
  for (let i = 0; i < text.length; ) {
    oldToNew[i] = out.length;
    const ch = text.charAt(i);
    if (ch === '\r') {
      if (text.charAt(i + 1) === '\n') {
        i += 1;
        oldToNew[i] = out.length;
        out += '\n';
        i += 1;
        continue;
      }
      out += '\n';
      i += 1;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code === 0x0b || code === 0x0c) {
      out += '\n';
      i += 1;
      continue;
    }
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) {
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  oldToNew[text.length] = out.length;

  const nextRanges: ScriptRange[] = [];
  for (const [start, end, kind] of ranges) {
    const nextStart = oldToNew[start] ?? 0;
    const nextEnd = oldToNew[end] ?? out.length;
    if (nextEnd <= nextStart) continue;
    const prev = nextRanges[nextRanges.length - 1];
    if (prev && prev[1] === nextStart && prev[2] === kind) prev[1] = nextEnd;
    else nextRanges.push([nextStart, nextEnd, kind]);
  }
  return { text: out, ranges: nextRanges };
}

/** Fold validator-illegal single-line controls the same way native paste does. */
export function sanitizeSingleLineScripts(
  text: string,
  ranges: ScriptRange[] = [],
): { text: string; ranges: ScriptRange[] } {
  return collapseSingleLineParsed(text, ranges);
}

export function foldSingleLineControls(text: string): string {
  return text.replace(SINGLE_LINE_CTRL_FOLD_RE, ' ');
}

function collapseSingleLineParsed(
  text: string,
  ranges: ScriptRange[],
): { text: string; ranges: ScriptRange[] } {
  const oldToNew = new Array<number>(text.length + 1);
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (isSingleLineIllegalCtrl(text.charAt(i))) {
      const start = i;
      while (i < text.length && isSingleLineIllegalCtrl(text.charAt(i))) i += 1;
      out += ' ';
      for (let k = start; k < i; k += 1) oldToNew[k] = out.length - 1;
      oldToNew[i] = out.length;
      continue;
    }
    oldToNew[i] = out.length;
    out += text.charAt(i);
    i += 1;
    oldToNew[i] = out.length;
  }
  const nextRanges: ScriptRange[] = [];
  for (const [start, end, kind] of ranges) {
    const nextStart = oldToNew[start] ?? 0;
    const nextEnd = oldToNew[end] ?? out.length;
    if (nextEnd <= nextStart) continue;
    const prev = nextRanges[nextRanges.length - 1];
    if (prev && prev[1] === nextStart && prev[2] === kind) prev[1] = nextEnd;
    else nextRanges.push([nextStart, nextEnd, kind]);
  }
  return { text: out, ranges: nextRanges };
}

function parsePastedRichHtml(
  html: string,
  plainFallback: string,
  singleLine: boolean,
): { text: string; ranges: ScriptRange[] } {
  if (typeof DOMParser === 'undefined') {
    return { text: foldPlainFallback(plainFallback, singleLine), ranges: [] };
  }

  const doc = new DOMParser().parseFromString(extractClipboardHtml(html), 'text/html');
  const sep = singleLine ? ' ' : '\n';
  let text = '';
  const ranges: ScriptRange[] = [];
  let pendingBlockBreak = false;

  const appendText = (chunk: string, script?: 'sup' | 'sub') => {
    if (!chunk) return;
    if (pendingBlockBreak && text.length > 0 && !text.endsWith(sep)) {
      text += sep;
    }
    pendingBlockBreak = false;
    const start = text.length;
    text += chunk;
    if (script) {
      const prev = ranges[ranges.length - 1];
      if (prev && prev[1] === start && prev[2] === script) {
        prev[1] = text.length;
      } else {
        ranges.push([start, text.length, script]);
      }
    }
  };

  const walk = (node: Node, script?: 'sup' | 'sub', inPre = false) => {
    if (node.nodeType === 3) {
      const raw = node.nodeValue ?? '';
      const normalized = singleLine
        ? raw.replace(SINGLE_LINE_CTRL_FOLD_RE, ' ')
        : inPre
          ? raw.replace(/\r\n?/g, '\n')
          : raw.replace(/[\r\n\t ]+/g, ' ');
      appendText(normalized, script);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (IGNORED_TAGS.has(tag)) return;
    if (tag === 'BR') {
      pendingBlockBreak = false;
      text += sep;
      return;
    }
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock && text.length > 0) {
      pendingBlockBreak = true;
    }
    const nextScript = detectNodeScript(el, script);
    const nextPre = inPre || tag === 'PRE';
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child, nextScript, nextPre);
    }
    if (isBlock && text.length > 0) {
      pendingBlockBreak = true;
    }
  };

  if (doc.body) {
    walk(doc.body, undefined, false);
  }

  if (!text && plainFallback) {
    return { text: foldPlainFallback(plainFallback, singleLine), ranges: [] };
  }
  return singleLine
    ? reconcileSingleLineParsed(collapseSingleLineParsed(text, ranges), plainFallback)
    : sanitizeMultilineScripts(text, ranges);
}

function insertedScriptKind(
  ranges: ScriptRange[] | undefined,
  index: number,
): 'sup' | 'sub' | undefined {
  for (const [start, end, kind] of ranges ?? []) {
    if (index > start && index < end) return kind;
  }
  return undefined;
}

/** Keep unaffected marks when native text changes, matching editor inclusive:false edges. */
function adjustRangesForNativeEdit(
  previousText: string,
  nextText: string,
  previousRanges: ScriptRange[] | undefined,
): ScriptRange[] {
  let prefix = 0;
  while (
    prefix < previousText.length &&
    prefix < nextText.length &&
    previousText.charAt(prefix) === nextText.charAt(prefix)
  ) {
    prefix += 1;
  }
  let previousEnd = previousText.length;
  let nextEnd = nextText.length;
  while (
    previousEnd > prefix &&
    nextEnd > prefix &&
    previousText.charAt(previousEnd - 1) === nextText.charAt(nextEnd - 1)
  ) {
    previousEnd -= 1;
    nextEnd -= 1;
  }
  const inserted = nextText.slice(prefix, nextEnd);
  const kind = inserted ? insertedScriptKind(previousRanges, prefix) : undefined;
  return spliceTextAndRanges(
    previousText,
    previousRanges,
    prefix,
    previousEnd,
    inserted,
    kind ? [[0, inserted.length, kind]] : [],
  ).ranges;
}

function spliceTextAndRanges(
  baseText: string,
  baseRanges: ScriptRange[] | undefined,
  selStart: number,
  selEnd: number,
  insertedText: string,
  insertedRanges: ScriptRange[],
): { text: string; ranges: ScriptRange[] } {
  const nextText = baseText.slice(0, selStart) + insertedText + baseText.slice(selEnd);
  const delta = insertedText.length - (selEnd - selStart);
  const merged: ScriptRange[] = [];

  const pushRange = (start: number, end: number, kind: 'sup' | 'sub') => {
    if (end <= start) return;
    const prev = merged[merged.length - 1];
    if (prev && prev[1] === start && prev[2] === kind) {
      prev[1] = end;
    } else {
      merged.push([start, end, kind]);
    }
  };

  for (const [s, e, kind] of baseRanges ?? []) {
    if (e <= selStart) {
      pushRange(s, e, kind);
    } else if (s < selStart) {
      pushRange(s, selStart, kind);
    }
  }
  for (const [s, e, kind] of insertedRanges) {
    pushRange(selStart + s, selStart + e, kind);
  }
  for (const [s, e, kind] of baseRanges ?? []) {
    if (s >= selEnd) {
      pushRange(s + delta, e + delta, kind);
    } else if (e > selEnd) {
      pushRange(selEnd + delta, e + delta, kind);
    }
  }

  return { text: nextText, ranges: merged };
}

/** Use a native control until this field needs marked text. */
export function ScriptField(props: ScriptFieldProps) {
  const { id, label, value, disabled, rows = 1, onFocus, onChange, placeholder } = props;
  const [Editor, setEditor] = useState<EditorComponent>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const initial = useRef<InitialAction>();
  const [active, setActive] = useState<ScriptCommand>();
  const apply = useRef<((command: ScriptCommand) => void) | null>(null);
  const live = useRef({ text: value, ranges: props.ranges ?? [] as ScriptRange[] });
  live.current = { text: value, ranges: props.ranges ?? [] };
  const hasMarks = Boolean(props.ranges?.length);

  const commit = (text: string, ranges: ScriptRange[]) => {
    live.current = { text, ranges };
    onChange(text, ranges);
  };

  // A failed chunk request must not unmount the form and lose the answers.
  useEffect(() => {
    if (Editor) {
      initial.current = undefined;
      return;
    }
    if (!loading && (!hasMarks || failed)) return;
    let cancelled = false;
    import('./ScriptEditor').then(
      (module) => {
        if (cancelled) return;
        setEditor(() => module.default);
        setLoading(false);
      },
      () => {
        if (cancelled) return;
        initial.current = undefined;
        setFailed(true);
        setLoading(false);
      },
    );
    return () => { cancelled = true; };
  }, [Editor, loading, hasMarks, failed]);

  function begin(command: InitialAction['command'], explicitRange?: { start: number; end: number }) {
    if (disabled || loading) return;
    if (Editor) {
      if (typeof command === 'string') apply.current?.(command);
      return;
    }
    const field = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
    const start = explicitRange?.start ?? field?.selectionStart ?? value.length;
    const end = explicitRange?.end ?? field?.selectionEnd ?? start;
    initial.current = { start, end, command };
    setFailed(false);
    setLoading(true);
  }

  const native = {
    id, disabled, value, placeholder, onFocus, readOnly: loading || (hasMarks && !failed),
    'data-guide-control': 'true',
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const nextValue = event.target.value;
      const current = live.current;
      const adjusted = adjustRangesForNativeEdit(current.text, nextValue, current.ranges);
      const sanitized = rows > 1
        ? sanitizeMultilineScripts(nextValue, adjusted)
        : sanitizeSingleLineScripts(nextValue, adjusted);
      commit(sanitized.text, sanitized.ranges);
    },
    onPaste: (event: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (disabled || failed) return;
      const html = extractClipboardHtml(event.clipboardData.getData('text/html'));
      const plain = event.clipboardData.getData('text/plain');
      const rich = clipboardHtmlHasScriptMarks(html);
      const htmlOnly = Boolean(html) && !plain;
      const current = live.current;
      if (!rich && rows === 1) {
        if (!loading && !htmlOnly && !singleLinePasteNeedsSanitize(html, plain)) return;
        event.preventDefault();
        const target = event.currentTarget;
        const selStart = target.selectionStart ?? current.text.length;
        const selEnd = target.selectionEnd ?? selStart;
        const inserted = plain
          ? foldSingleLineControls(plain)
          : parsePastedRichHtml(html, plain, true).text;
        const spliced = spliceTextAndRanges(
          current.text,
          current.ranges,
          selStart,
          selEnd,
          inserted,
          [],
        );
        commit(spliced.text, spliced.ranges);
        return;
      }
      if (!rich && rows > 1) {
        const source = plain || (htmlOnly ? parsePastedRichHtml(html, plain, false).text : plain);
        const sanitized = sanitizeMultilineScripts(source, []).text;
        if (!loading && !htmlOnly && sanitized === plain) return;
        event.preventDefault();
        const target = event.currentTarget;
        const selStart = target.selectionStart ?? current.text.length;
        const selEnd = target.selectionEnd ?? selStart;
        const spliced = spliceTextAndRanges(
          current.text,
          current.ranges,
          selStart,
          selEnd,
          sanitized,
          [],
        );
        commit(spliced.text, spliced.ranges);
        return;
      }
      event.preventDefault();
      const target = event.currentTarget;
      const selStart = target.selectionStart ?? current.text.length;
      const selEnd = target.selectionEnd ?? selStart;
      const parsed = parsePastedRichHtml(html, plain, rows === 1);
      const spliced = spliceTextAndRanges(
        current.text,
        current.ranges,
        selStart,
        selEnd,
        parsed.text,
        parsed.ranges,
      );
      // Commit pasted text & marks synchronously so fast card collapse, step switch,
      // or chunk failure never drops the user's pasted content.
      commit(spliced.text, spliced.ranges);
      if (loading) return;
      begin(
        { html: stripIgnoredClipboardMarkup(html) || html, event: event.nativeEvent },
        { start: selStart, end: selStart + parsed.text.length },
      );
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey)) return;
      if (event.key === '.' || event.key === ',') {
        event.preventDefault();
        begin(event.key === '.' ? 'sup' : 'sub');
      }
    },
  };

  return (
    <>
      {Editor ? (
        <Editor {...props} initial={initial.current} apply={apply} setActive={setActive} />
      ) : rows > 1 ? <textarea {...native} rows={rows} /> : <input {...native} type="text" />}
      {loading && <span role="status">正在载入上下标编辑器…</span>}
      {failed && <span role="alert">上下标编辑器加载失败，原文已保留。请重试。</span>}
      <div className="itei-script-tools" role="group" aria-label={label + '上下标'}>
        {(['sup', 'sub', 'clear'] as const).map((cmd) => (
          <button
            key={cmd}
            type="button"
            disabled={disabled || loading || (cmd === 'clear' && !Editor)}
            aria-pressed={cmd === 'clear' ? undefined : active === cmd}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => begin(cmd)}
          >
            {cmd === 'sup' && <><span aria-hidden="true">x²</span> 上标</>}
            {cmd === 'sub' && <><span aria-hidden="true">x₂</span> 下标</>}
            {cmd === 'clear' && '清除上下标'}
          </button>
        ))}
      </div>
    </>
  );
}
