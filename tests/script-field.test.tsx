// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ScriptRange } from '../shared/schema-types';
import { ScriptField } from '../src/fill/ScriptField';

afterEach(cleanup);

function Field({ rows = 1, initial = '' }: { rows?: number; initial?: string }) {
  const [value, setValue] = useState(initial);
  const [ranges, setRanges] = useState<ScriptRange[]>([]);
  return (
    <>
      <ScriptField id="sample" label="技术参数" rows={rows} value={value} ranges={ranges}
        disabled={false} onFocus={() => {}} onChange={(text, marks) => {
          setValue(text);
          setRanges(marks);
        }}
      />
      <output>{JSON.stringify({ value, ranges })}</output>
    </>
  );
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
