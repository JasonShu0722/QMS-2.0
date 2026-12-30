import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { components } from '@qms/contracts';
import { LanguageProvider } from '../../i18n/Language';
import { EightDSourcePicker } from './EightDSourcePicker';

it('never labels a missing description with the source identifier', () => {
  const report = { organizationId: 'org', problemId: 'problem', version: 1, sources: [{ defectId: 'private-id', primary: true, snapshot: {} }] } as unknown as components['schemas']['ProcessEightDReportDto'];
  render(<LanguageProvider><EightDSourcePicker report={report} read={vi.fn()} disabled={false} onChange={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole('radio', { name: '主来源 来源描述未记录' })).toBeChecked();
});

it('searches only on submission and keeps selected process sources without version labels', async () => {
  const report = { organizationId: 'org', problemId: 'problem', version: 1, sources: [{ defectId: 'current', primary: true, snapshot: { description: '既有来源' } }] } as unknown as components['schemas']['ProcessEightDReportDto'];
  const read = vi.fn().mockResolvedValueOnce({ items: [{ id: 'candidate', description: '台账划伤', traceCode: 'TRACE-1', version: 6 }], total: 21 })
    .mockResolvedValueOnce({ items: [{ id: 'other', description: '第二页来源', version: 1 }], total: 21 })
    .mockResolvedValueOnce({ items: [], total: 0 }).mockRejectedValueOnce(new Error('preview failed'))
    .mockResolvedValueOnce([{ defectId: 'candidate', relatedProblems: [], hasHiddenRelations: false }]);
  const onChange = vi.fn();
  render(<LanguageProvider><EightDSourcePicker report={report} read={read} disabled={false} onChange={onChange} /></LanguageProvider>);
  expect(read).not.toHaveBeenCalled();
  const input = screen.getByLabelText('搜索来源台账');
  fireEvent.change(input, { target: { value: ' 划伤 ' } });
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  const candidate = await screen.findByRole('checkbox', { name: '台账划伤 · TRACE-1' });
  fireEvent.click(candidate);
  expect(screen.getAllByText('台账划伤 · TRACE-1')).toHaveLength(1);
  expect(within(screen.getByRole('group', { name: '当前来源 / 主来源' })).queryByText('台账划伤 · TRACE-1')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTitle('2'));
  await screen.findByRole('checkbox', { name: '第二页来源 · —' });
  fireEvent.click(screen.getByRole('checkbox', { name: '仅看已选（1）' }));
  expect(screen.getByRole('checkbox', { name: '台账划伤 · TRACE-1' })).toBeChecked();
  fireEvent.change(input, { target: { value: '其他' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  await screen.findByText('无匹配台账');
  expect(screen.queryByText(/v6/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: '仅看已选（1）' }));
  expect(screen.getByRole('checkbox', { name: '台账划伤 · TRACE-1' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: '主来源 台账划伤 · TRACE-1' }));
  fireEvent.click(screen.getByRole('button', { name: '预览并核对来源关联' }));
  await screen.findByText('来源预览失败，请重新核对');
  expect(onChange).toHaveBeenLastCalledWith(undefined);
  fireEvent.click(screen.getByRole('button', { name: '预览并核对来源关联' }));
  const summary = await screen.findByText('已核对 1 条，未发现其他关联');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ add: [{ defectId: 'candidate', expectedVersion: 6 }], primaryDefectId: 'candidate' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '台账划伤 · TRACE-1' }));
  expect(onChange).toHaveBeenLastCalledWith(undefined);
  expect(screen.getByRole('radio', { name: '主来源 既有来源' })).toBeChecked();
});
