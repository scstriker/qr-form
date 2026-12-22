// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ScriptRange } from '../shared/schema-types';
import { ScriptField } from '../src/fill/ScriptField';

vi.mock('../src/fill/ScriptEditor', () => {
  throw new Error('ScriptEditor chunk failed');
});

afterEach(cleanup);

function Field() {
  const [value, setValue] = useState('');
  const [ranges, setRanges] = useState<ScriptRange[]>([]);
  return (
    <>
      <ScriptField
        id="sample"
        label="产品名称"
        rows={1}
        value={value}
        ranges={ranges}
        disabled={false}
        onFocus={() => {}}
        onChange={(text, marks) => {
          setValue(text);
          setRanges(marks);
        }}
      />
      <output>{JSON.stringify({ value, ranges })}</output>
    </>
  );
}

it('C3 keeps synchronously pasted superscript text editable after ScriptEditor chunk load failure and does not swallow a second paste', async () => {
  const { container } = render(
    <React.StrictMode>
      <Field />
    </React.StrictMode>,
  );
  const input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.paste(input, {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? '10<sup>−6</sup>' : type === 'text/plain' ? '10−6' : '',
    },
  });

  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: '10−6', ranges: [[2, 4, 'sup']] }),
  );

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toMatch(/上下标编辑器加载失败/);
  });

  const recovered = screen.getByRole('textbox') as HTMLInputElement;
  expect(recovered.readOnly).toBe(false);
  fireEvent.change(recovered, { target: { value: '10−6X' } });
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('10−6X');

  const second = fireEvent.paste(screen.getByRole('textbox'), {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? 'Y<sup>2</sup>' : type === 'text/plain' ? 'Y2' : '',
    },
  });
  expect(second).toBe(true);
});

it('keeps the original superscript when appending text after ScriptEditor chunk load failure', async () => {
  const { container } = render(
    <React.StrictMode>
      <Field />
    </React.StrictMode>,
  );
  const input = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.paste(input, {
    clipboardData: {
      getData: (type: string) =>
        type === 'text/html' ? '10<sup>−6</sup>' : type === 'text/plain' ? '10−6' : '',
    },
  });

  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: '10−6', ranges: [[2, 4, 'sup']] }),
  );

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toMatch(/上下标编辑器加载失败/);
  });

  const recovered = screen.getByRole('textbox') as HTMLInputElement;
  expect(recovered.readOnly).toBe(false);
  fireEvent.change(recovered, { target: { value: '10−6X' } });
  expect(container.querySelector('output')?.textContent).toBe(
    JSON.stringify({ value: '10−6X', ranges: [[2, 4, 'sup']] }),
  );
});
