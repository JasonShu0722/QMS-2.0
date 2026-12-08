import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { getConsoleContext } from '../console/console-api';
import type { ConsoleContext } from '../console/console-navigation';
import { publishSessionSignal } from '../features/auth/session-invalidation';
import { WorkbenchGraphDetail } from './WorkbenchGraphDetail';
import type { GraphNode } from './workbench-graph';

vi.mock('../console/console-api', () => ({ getConsoleContext: vi.fn() }));

it('retains a verified graph link on window resume and removes it on explicit revocation', async () => {
  const organization = { id: 'home', name: 'Home', code: 'H', type: 'INTERNAL', status: 'ACTIVE', configurationRequired: false } as const;
  const context: ConsoleContext = {
    actor: { id: 'admin', accountType: 'INTERNAL', homeOrganization: organization },
    organizations: [organization], targetOrganization: organization, hasPlatformAdministrator: false,
    modules: [{ key: 'api-ingestion', scope: 'TARGET', coverage: 'ORGANIZATION', organizationId: 'home', permissions: ['ingestion:read'] }],
  };
  const request = vi.mocked(getConsoleContext).mockResolvedValueOnce(context).mockResolvedValue({ ...context, modules: [] });
  const node: GraphNode = {
    id: 'ingestion', name: 'API 入库衔接', domain: '系统服务', entry: '/console/api-ingestion', aliases: [], status: 'live',
    statusUpdatedOn: '2026-12-08', statusVersion: 1, summary: '', plan: '',
    guide: { title: '', version: '', role: '', prerequisites: '', steps: [], result: '', exceptions: '' },
  };
  render(<MemoryRouter><WorkbenchGraphDetail node={node} nodes={new Map()} relations={[]} sessionScope="INTERNAL:home:admin"
    depth={1} headingRef={null} select={vi.fn()} setDepth={vi.fn()} close={vi.fn()} text={zh => zh} /></MemoryRouter>);
  const link = await screen.findByRole('link', { name: '打开入口' });
  link.focus();
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.focus(window); await vi.advanceTimersByTimeAsync(50); });
  } finally { vi.useRealTimers(); }
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link', { name: '打开入口' })).toBe(link);
  expect(link).toHaveFocus();
  await act(async () => publishSessionSignal('revalidate'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.getByText('当前账号无此入口权限')).toBeVisible();
});
