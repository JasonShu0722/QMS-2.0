import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { IncomingFilters } from './IncomingFilters';

it('anchors a column filter to its button and preserves unrelated URL parameters', () => {
  const onApply = vi.fn();
  const applied = new URLSearchParams({ batch: 'B-1', search: 'existing' });
  render(<IncomingFilters<{ materialCode: string; batch: string }> fields={[{ key: 'materialCode', label: '物料编码' }, { key: 'batch', label: '批次' }]} applied={applied} onApply={onApply}>
    {({ control, header }) => <>{control}{header('materialCode')}{header('batch')}</>}
  </IncomingFilters>);
  const button = screen.getByRole('button', { name: '按物料编码筛选' });
  fireEvent.click(button);
  const panel = within(screen.getByRole('dialog', { name: '台账筛选' }));
  expect(panel.queryByText('批次')).not.toBeInTheDocument();
  fireEvent.change(panel.getByRole('textbox'), { target: { value: ' M-2 ' } });
  fireEvent.click(panel.getByRole('button', { name: '应用筛选' }));
  expect(onApply.mock.calls[0][0].toString()).toBe('batch=B-1&search=existing&materialCode=M-2');
  expect(button).toHaveFocus();
});
