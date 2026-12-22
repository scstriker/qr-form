import React, { useLayoutEffect, useRef } from 'react';
import { Editor, type JSONContent } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import HardBreak from '@tiptap/extension-hard-break';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { UndoRedo } from '@tiptap/extensions';
import { Fragment, Slice, type Node } from '@tiptap/pm/model';
import type { ScriptRange } from '../../shared/schema-types';
import { textRuns } from '../../shared/scripts';
import {
  foldSingleLineControls,
  sanitizeEditorPasteHtml,
  sanitizeMultilineScripts,
  sanitizeSingleLineScripts,
  type InitialAction,
  type ScriptCommand,
  type ScriptFieldProps,
} from './ScriptField';

type Props = ScriptFieldProps & {
  initial?: InitialAction;
  apply: React.MutableRefObject<((cmd: ScriptCommand) => void) | null>;
  setActive: (cmd?: ScriptCommand) => void;
};

const excludes = 'superscript subscript';
const extensions = [
  Document, Paragraph, Text, HardBreak, UndoRedo,
  Superscript.extend({ excludes, inclusive: false }),
  Subscript.extend({ excludes, inclusive: false }),
];

// Each hard break occupies one ProseMirror position, just like a textarea newline.
function contentFor(value: string, ranges?: ScriptRange[]): JSONContent {
  const content: JSONContent[] = [];
  for (const { text, script } of textRuns(value, ranges)) {
    text.split('\n').forEach((line, i) => {
      if (i) content.push({ type: 'hardBreak' });
      if (line) content.push({
        type: 'text', text: line,
        marks: script ? [{ type: script === 'sup' ? 'superscript' : 'subscript' }] : [],
      });
    });
  }
  return { type: 'doc', content: [{ type: 'paragraph', content }] };
}

function readContent(doc: Node) {
  let text = '';
  const ranges: ScriptRange[] = [];
  doc.forEach((block, _, index) => {
    if (index) text += '\n';
    block.forEach((node) => {
      const start = text.length;
      text += node.text ?? '\n';
      if (node.isText && node.marks.length) {
        ranges.push([start, text.length, node.marks[0].type.name === 'superscript' ? 'sup' : 'sub']);
      }
    });
  });
  return { text, ranges };
}

function restoreOrdinarySpaces(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

function singleLine(slice: Slice): Slice {
  const nodes: Node[] = [];
  slice.content.descendants((node) => {
    if (node.isText && node.text) {
      const folded = foldSingleLineControls(restoreOrdinarySpaces(node.text));
      if (folded) nodes.push(node.type.schema.text(folded, node.marks));
    } else if (node.type.name === 'hardBreak' || (node.isBlock && nodes.length)) {
      nodes.push(node.type.schema.text(' '));
    }
  });
  return new Slice(Fragment.fromArray(nodes), 0, 0);
}

function sanitizeMultilineSlice(slice: Slice): Slice {
  const rewrite = (node: Node): Node | null => {
    if (node.isText && node.text) {
      const next = sanitizeMultilineScripts(restoreOrdinarySpaces(node.text), []).text;
      if (!next) return null;
      return next === node.text ? node : node.type.schema.text(next, node.marks);
    }
    if (node.content.size === 0) return node;
    const children: Node[] = [];
    node.content.forEach((child) => {
      const rewritten = rewrite(child);
      if (rewritten) children.push(rewritten);
    });
    return node.copy(Fragment.fromArray(children));
  };
  const nodes: Node[] = [];
  slice.content.forEach((node) => {
    const rewritten = rewrite(node);
    if (rewritten) nodes.push(rewritten);
  });
  return new Slice(Fragment.fromArray(nodes), slice.openStart, slice.openEnd);
}

export default function ScriptEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const { id, label, rows = 1, apply, disabled, setActive } = props;

  useLayoutEffect(() => {
    const { initial } = latest.current;
    const instance = new Editor({
      element: host.current!,
      editable: !latest.current.disabled,
      extensions,
      injectCSS: false,
      content: contentFor(latest.current.value, latest.current.ranges),
      editorProps: {
        attributes: {
          id, role: 'textbox', 'aria-label': label, 'aria-multiline': String(rows > 1),
          'data-guide-control': 'true', 'data-placeholder': latest.current.placeholder ?? '',
        },
        handleKeyDown: (_, event) => rows === 1 && event.key === 'Enter' && !event.isComposing,
        handleDOMEvents: {
          beforeinput: (_, event) => {
            if (rows > 1 || !['insertParagraph', 'insertLineBreak'].includes(event.inputType)) return false;
            event.preventDefault();
            return true;
          },
        },
        transformPastedHTML: (html) => sanitizeEditorPasteHtml(html),
        transformPasted: rows === 1 ? singleLine : sanitizeMultilineSlice,
      },
      onFocus: () => latest.current.onFocus(),
      onUpdate: ({ editor }) => {
        const raw = readContent(editor.state.doc);
        const next = rows > 1
          ? sanitizeMultilineScripts(raw.text, raw.ranges)
          : sanitizeSingleLineScripts(raw.text, raw.ranges);
        latest.current.onChange(next.text, next.ranges);
      },
      onTransaction: ({ editor }) => {
        editor.view.dom.classList.toggle('is-empty', editor.isEmpty);
        setActive(editor.isActive('superscript') ? 'sup' :
          editor.isActive('subscript') ? 'sub' : undefined);
      },
    });
    editor.current = instance;
    instance.view.dom.classList.toggle('is-empty', instance.isEmpty);
    apply.current = (cmd) => {
      if (!instance.isEditable || instance.view.composing) return;
      const chain = instance.chain();
      if (cmd === 'sup') chain.unsetSubscript().toggleSuperscript();
      else if (cmd === 'sub') chain.unsetSuperscript().toggleSubscript();
      else chain.unsetSuperscript().unsetSubscript();
      chain.run();
      instance.view.focus();
    };
    if (initial) {
      const max = instance.state.doc.content.size;
      const from = Math.max(1, Math.min(initial.start + 1, Math.max(1, max - 1)));
      const to = Math.max(from, Math.min(initial.end + 1, Math.max(from, max - 1)));
      if (typeof initial.command === 'string') {
        instance.commands.setTextSelection({ from, to });
        apply.current(initial.command);
      } else {
        instance.commands.setTextSelection(to);
        instance.view.focus();
      }
    }
    return () => {
      apply.current = null;
      editor.current = null;
      instance.destroy();
    };
  }, [id, label, rows, apply, setActive]);

  useLayoutEffect(() => {
    editor.current?.setEditable(!disabled, false);
  }, [disabled]);

  return <div className="itei-script-editor" ref={host} data-lines={rows} />;
}
