import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { DetailUpdateHistory, DetailUpdateHistoryTable } from './DetailUpdateHistory';

const entries = [
  { id: 'first', occurredAt: '2026-12-12T08:00:00+08:00', content: '登记客诉 · 退件待收件', actorName: '王工' },
  { id: 'second', occurredAt: '2026-12-12T01:00:00Z', summary: '同步物料', content: <a href="#source">关联单据 FA-123</a> },
];

it('keeps the newest summary first, expands each detail separately and resets on re-entry', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<DetailUpdateHistory key="one" entries={entries} />);
  await user.tab();
  expect(screen.getByRole('button', { name: '更新记录' })).toHaveFocus();
  await user.keyboard('{Enter}');
  const [, latest, first] = screen.getAllByRole('row');
  const toggle = within(latest).getByRole('button', { name: '同步物料', expanded: false });
  expect(latest).toHaveTextContent('未记录');
  expect(first).toHaveTextContent('王工');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(first).not.toHaveTextContent('退件待收件');
  toggle.focus();
  await user.keyboard(' ');
  expect(screen.getByRole('link', { name: '关联单据 FA-123' })).toBeVisible();
  await user.click(within(first).getByRole('button', { name: '登记客诉' }));
  expect(first).toHaveTextContent('退件待收件');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  rerender(<DetailUpdateHistory key="two" entries={[]} />);
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '更新记录' }));
  expect(screen.getByText('暂无更新记录')).toBeVisible();
});

it('keeps the first words of a full sentence when they happen to match the summary', async () => {
  render(<DetailUpdateHistory entries={[{ ...entries[0], summary: '登记', content: '登记人员已更新' }]} />);
  await userEvent.click(screen.getByRole('button', { name: '更新记录' }));
  await userEvent.click(screen.getByRole('button', { name: '登记' }));
  expect(screen.getByText('登记人员已更新')).toBeVisible();
});

it('shows complete standalone flow records in descending time order without toggles', () => {
  render(<DetailUpdateHistoryTable entries={entries} />);
  const [, latest, first] = screen.getAllByRole('row');
  expect(latest).toHaveTextContent('关联单据 FA-123');
  expect(first).toHaveTextContent('登记客诉 · 退件待收件');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
