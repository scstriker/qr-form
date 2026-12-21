import React from 'react';
import type { ScriptRange } from '../../shared/schema-types';
import { textRuns } from '../../shared/scripts';

export function scriptText(value: string, ranges?: ScriptRange[]): React.ReactNode {
  if (!ranges?.length) return value;
  return textRuns(value, ranges).map(({ text, script }, i) =>
    script ? React.createElement(script, { key: i }, text) : text);
}
