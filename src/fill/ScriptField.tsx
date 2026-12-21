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

/** Use a native control until this field needs marked text. */
export function ScriptField(props: ScriptFieldProps) {
  const { id, label, value, disabled, rows = 1, onFocus, onChange, placeholder } = props;
  const [Editor, setEditor] = useState<EditorComponent>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const initial = useRef<InitialAction>();
  const [active, setActive] = useState<ScriptCommand>();
  const apply = useRef<((command: ScriptCommand) => void) | null>(null);
  const hasMarks = Boolean(props.ranges?.length);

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

  function begin(command: InitialAction['command']) {
    if (disabled || loading) return;
    if (Editor) {
      if (typeof command === 'string') apply.current?.(command);
      return;
    }
    const field = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;
    initial.current = { start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0, command };
    setFailed(false);
    setLoading(true);
  }

  const native = {
    id, disabled, value, placeholder, onFocus, readOnly: loading || hasMarks,
    'data-guide-control': 'true',
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(event.target.value, []),
    onPaste: (event: React.ClipboardEvent) => {
      const html = event.clipboardData.getData('text/html');
      if (/<(?:sub|sup)\b|vertical-align\s*:\s*(?:sub|super)\b/i.test(html)) {
        event.preventDefault();
        begin({ html, event: event.nativeEvent });
      }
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
