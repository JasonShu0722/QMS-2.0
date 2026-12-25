import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { InternalLayout } from '../../layouts/InternalLayout';
import { SupplierLayout } from '../../layouts/SupplierLayout';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { activeInternalDomain, internalDomains, internalNavigation } from './navigation';
import { internalEntryAccess } from './internal-route-access';
import { LanguageProvider } from '../../i18n/Language';

vi.setConfig({ testTimeout: 15_000 });

const hiddenSupplierEntries = [
  ['/app/supplier-concession', 'supplier-concession:requests:read'],
  ['/app/supplier-admission', 'supplier-admission:documents:read'],
  ['/app/supplier-pcn', 'supplier-pcn:requests:read'],
  ['/app/supplier-performance', 'supplier-performance:cards:read'],
  ['/app/supplier-audit', 'supplier-audit:records:read'],
  ['/app/supplier-quality-targets', 'supplier-quality:targets:read'],
  ['/app/supplier-ppap', 'supplier-ppap:read'],
  ['/app/supplier-asn', 'supplier-asn:read'],
] as const;
const supplierSidebarPaths = ['/app/material-defects', '/app/supplier-incoming/defects', '/app/supplier-incoming/problems', '/app/material-analysis', '/app/supplier-incoming', '/app/supplier-incoming/key-materials', '/app/site-scanning'];

describe('portal navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useWorkTabsStore.getState().reset();
    useWorkTabsStore.getState().bindSession('INTERNAL:org:actor');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ organizationId: 'org', items: [], total: 0, permissions: [
      'problem-index:read', 'supplier-quality:problems:read', 'supplier-quality:issues:read',
      'supplier-incoming:inspections:read', 'supplier-incoming:key-materials:read', 'supplier-incoming:defects:read',
      'material-defects:ledger:read', 'material-analysis:requests:read',
      ...hiddenSupplierEntries.map(([, grant]) => grant),
      'supplier-barcode:read', 'supplier-barcode:scan', 'process-quality:defects:read', 'customer-quality:complaints:read',
      'new-product-quality:projects:read', 'audit-management:read', 'coordinate-inspection:read',
    ] })));
  });
  afterEach(() => vi.unstubAllGlobals());

  function LocationProbe() {
    return <output aria-label="current path">{useLocation().pathname}</output>;
  }

  it('lists the approved business entries under exactly one parent domain', () => {
    const sidebarExclusions = new Set(['/app/documents', '/app/my-tasks', ...hiddenSupplierEntries.map(([path]) => path)]);
    const childPaths = internalDomains.flatMap((domain) => domain.children.map((entry) => entry.path));
    expect([...childPaths].sort()).toEqual(internalNavigation.filter((entry) => !sidebarExclusions.has(entry.path)).map((entry) => entry.path).sort());
    expect(internalDomains[0]?.children.map(entry => entry.path)).toEqual(['/app/quality-data', '/app/problem-center', '/app/task-statistics', '/app/risk-dashboard']);
    expect(internalDomains.find((domain) => domain.label === '供应商质量')?.children.map((entry) => entry.path)).toEqual(supplierSidebarPaths);
    expect(internalDomains.find((domain) => domain.label === '制程质量')?.children.map((entry) => entry.path)).toEqual(['/app/process-quality', '/app/process-quality/problems', '/app/process-quality/shipment-reports']);
    expect(internalDomains.find((domain) => domain.label === '客户质量')?.children.map((entry) => entry.label)).toEqual(['客诉台账', '客诉解析清单', '客诉问题跟进']);
  });

  it('scopes the customer analysis entry to the complaint read grant', () => {
    const route = '/app/customer-quality/analyses';
    expect(internalEntryAccess(route, { status: 'ready', grants: new Set(['customer-quality:complaints:read']) }, 'route')).toBe('allowed');
    expect(internalEntryAccess(route, { status: 'ready', grants: new Set(['problem-index:read']) }, 'route')).toBe('denied');
  });

  it('retires standalone supplier ledger routes while preserving authorized detail routes', () => {
    const authorized = { status: 'ready', grants: new Set(['supplier-quality:problems:read', 'supplier-quality:problems:write', 'supplier-quality:issues:read']) } as const;
    for (const path of ['/app/supplier-quality', '/app/supplier-quality/new', '/app/supplier-quality/profiles']) {
      expect(internalEntryAccess(path, authorized, 'route')).toBe('unknown');
      expect(activeInternalDomain(path)).toBeUndefined();
    }
    for (const path of ['/app/supplier-quality/problems/11111111-1111-4111-8111-111111111111', '/app/supplier-quality/eight-d/11111111-1111-4111-8111-111111111111']) {
      expect(internalEntryAccess(path, authorized, 'route')).toBe('allowed');
      expect(internalEntryAccess(path, { status: 'ready', grants: new Set() }, 'route')).toBe('denied');
    }
  });

  it.each(hiddenSupplierEntries)('preserves route access and work tab metadata for %s', (path, grant) => {
    expect(activeInternalDomain(path)?.path).toBe(path);
    expect(internalEntryAccess(path, { status: 'ready', grants: new Set([grant]) }, 'route')).toBe('allowed');
    expect(internalEntryAccess(path, { status: 'ready', grants: new Set() }, 'route')).toBe('denied');
  });

  it.each([
    ['/app/material-defects', '物料不良一元表', 'material-defects:ledger:read'],
    ['/app/material-analysis', '物料解析', 'material-analysis:requests:read'],
  ])('protects the supplier quality entry %s with its own grant', (path, label, grant) => {
    const supplierDomain = internalDomains.find(domain => domain.label === '供应商质量');
    expect(supplierDomain?.children.find(entry => entry.path === path)?.label).toBe(label);
    const authorized = { status: 'ready', grants: new Set([grant]) } as const;
    const unrelated = { status: 'ready', grants: new Set(['supplier-incoming:defects:read']) } as const;
    expect(internalEntryAccess(path, authorized, 'route')).toBe('allowed');
    expect(internalEntryAccess(path, authorized, 'link')).toBe('allowed');
    expect(internalEntryAccess(path, unrelated, 'route')).toBe('denied');
    expect(internalEntryAccess(path, unrelated, 'link')).toBe('denied');
  });

  it('shows the internal workbench with full domain navigation', async () => {
    render(
      <MemoryRouter initialEntries={['/app/workbench']}>
        <InternalLayout />
      </MemoryRouter>,
    );

    const navigation = within(screen.getByRole('navigation', { name: '内部领域导航' }));
    for (const label of ['质量数据', '供应商质量', '制程质量', '客户质量', '新品质量', '审核管理', '检测管理', '系统服务']) {
      expect(await navigation.findByRole('button', { name: label })).toHaveAttribute('aria-expanded', 'false');
    }
    for (const label of ['问题与改进', '流程设计', '供应商 PPAP', '供应商 ASN', '审计管理', '体系文件', '知识与公告', '知识与文件', '个人账号', '风险看板']) {
      expect(navigation.queryByRole('link', { name: label })).not.toBeInTheDocument();
    }
    expect(await screen.findByText('个人待办')).toBeInTheDocument();
    expect(screen.getByText('待审批')).toBeInTheDocument();
    expect(screen.getByText('即将逾期')).toBeInTheDocument();
    expect(screen.getByText('高风险')).toBeInTheDocument();
    expect(screen.getByText('关键指标')).toBeInTheDocument();
    expect(screen.getAllByText('待接入')).toHaveLength(5);
    expect(screen.queryByText('12')).not.toBeInTheDocument();
    expect(screen.queryByText('5')).not.toBeInTheDocument();
    expect(screen.queryByText('98.6%')).not.toBeInTheDocument();
  });

  it('expands the active domain inline and exposes its context menu', async () => {
    await import('../problem-center/ProblemCenterPage');
    render(
      <MemoryRouter initialEntries={['/app/problem-center']}>
        <InternalLayout />
      </MemoryRouter>,
    );

    const context = within(await screen.findByRole('navigation', { name: '质量数据 上下文菜单' }));
    expect(screen.getByRole('button', { name: '质量数据' })).toHaveAttribute('aria-expanded', 'true');
    expect(context.getByRole('link', { name: '问题管理面板' })).toHaveAttribute('href', '/app/problem-center');
    expect(context.queryByRole('link', { name: '我的待办' })).not.toBeInTheDocument();
    expect(context.queryByRole('link', { name: '流程设计' })).not.toBeInTheDocument();
    expect(context.getByRole('link', { name: '问题管理面板' })).toBeVisible();
    expect(await within(document.getElementById('main-content')!).findByRole('heading', { name: '问题管理面板' })).toBeInTheDocument();
  });

  it('does not mount the unmapped documents deep link', () => {
    render(<MemoryRouter initialEntries={['/app/documents']}><InternalLayout /></MemoryRouter>);
    expect(screen.getByText('页面不存在')).toBeVisible();
    expect(screen.queryByRole('link', { name: '体系文件' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '知识与文件' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '知识与公告' })).not.toBeInTheDocument();
  });

  it('retains the barcode URL under supplier quality with matching names', async () => {
    render(<MemoryRouter initialEntries={['/app/site-scanning']}><InternalLayout /></MemoryRouter>);
    const menu = within(await screen.findByRole('navigation', { name: '供应商质量 上下文菜单' }));
    expect(menu.getByRole('link', { name: '关键件条码校验' })).toHaveAttribute('aria-current', 'page');
    expect(menu.getByRole('link', { name: '关键件条码校验' })).toHaveAttribute('href', '/app/site-scanning');
    expect(useWorkTabsStore.getState().tabs.find(tab => tab.id === '/app/site-scanning')).toMatchObject({ title: '关键件条码校验' });
  });

  it.each([['zh-CN', '制程质量', '不良品台账', '上下文菜单'], ['en-US', 'Process quality', 'Defect ledger', 'Context menu']])('names the process ledger consistently in %s', async (locale, domain, ledger, context) => {
    await import('../process-quality/ProcessDefectLedgerPage');
    localStorage.setItem('qms:locale:v1', locale);
    await act(async () => {
      render(<MemoryRouter initialEntries={['/app/process-quality']}><LanguageProvider><InternalLayout /></LanguageProvider></MemoryRouter>);
    });
    const menu = within(await screen.findByRole('navigation', { name: `${domain} ${context}` }));
    expect(menu.getByRole('link', { name: ledger })).toHaveAttribute('href', '/app/process-quality');
    expect(menu.getByRole('link', { name: ledger })).toHaveAttribute('aria-current', 'page');
    expect(menu.queryByRole('link', { name: domain })).not.toBeInTheDocument();
    expect(menu.queryByRole('link', { name: '关键件条码校验' })).not.toBeInTheDocument();
    expect(document.querySelector('.qms-topbar-location')).not.toBeInTheDocument();
    expect(document.querySelector('.qms-topbar .qms-work-tab-manager')).toBeInTheDocument();
    expect(await within(document.getElementById('main-content')!).findByRole('heading', { name: '不良品台账' })).toBeInTheDocument();
    expect(useWorkTabsStore.getState().tabs.find(tab => tab.id === '/app/process-quality')).toMatchObject({ title: '不良品台账' });
  });

  it('opens a direct PCN link in a work tab and keeps the supplier sidebar focused on the approved entries', async () => {
    render(
      <MemoryRouter initialEntries={['/app/supplier-pcn']}>
        <InternalLayout />
      </MemoryRouter>,
    );

    const navigation = within(screen.getByRole('navigation', { name: '内部领域导航' }));
    const supplier = await navigation.findByRole('button', { name: '供应商质量' });
    if (supplier.getAttribute('aria-expanded') === 'false') await userEvent.click(supplier);
    const context = within(navigation.getByRole('navigation', { name: '供应商质量 上下文菜单' }));
    expect(context.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(supplierSidebarPaths);
    expect(await within(document.getElementById('main-content')!).findByRole('region', { name: 'PCN 变更台账' })).toBeVisible();
    expect(useWorkTabsStore.getState().tabs.find((tab) => tab.path === '/app/supplier-pcn')).toMatchObject({ title: 'PCN 变更' });
  });

  it('opens the supplier leaf entries from the mobile domain menu', async () => {
    render(
      <MemoryRouter initialEntries={['/app/workbench']}>
        <InternalLayout />
        <Routes><Route path="*" element={<LocationProbe />} /></Routes>
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '打开导航' }));
    const drawer = within(screen.getByRole('dialog'));
    const supplier = await drawer.findByRole('button', { name: '供应商质量' });
    await user.click(supplier);
    expect(supplier).toHaveAttribute('aria-expanded', 'true');
    const context = within(drawer.getByRole('navigation', { name: '供应商质量 上下文菜单' }));
    expect(context.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(supplierSidebarPaths);
    expect(drawer.queryByRole('link', { name: '体系文件' })).not.toBeInTheDocument();
    await user.click(context.getByRole('link', { name: '关键件条码校验' }));
    expect(screen.getByLabelText('current path')).toHaveTextContent('/app/site-scanning');
  });

  it('uses an independent supplier portal entry set', () => {
    useWorkTabsStore.getState().reset();
    render(
      <MemoryRouter initialEntries={['/supplier/inbox']}>
        <SupplierLayout />
      </MemoryRouter>,
    );

    for (const label of ['待办', '整改', '资料', 'PCN 变更', '绩效', '账号']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: '问题中心' })).not.toBeInTheDocument();
  });

  it('registers internal domain navigation as an active work tab', async () => {
    render(
      <MemoryRouter initialEntries={['/app/workbench']}>
        <InternalLayout />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '质量数据' }));
    await user.click(await within(screen.getByRole('navigation', { name: '质量数据 上下文菜单' })).findByRole('link', { name: '问题管理面板' }));

    const state = useWorkTabsStore.getState();
    expect(screen.getByLabelText('current path')).toHaveTextContent('/app/problem-center');
    expect(state.activeTabId).toBe('/app/problem-center');
    expect(state.recentTabIds[0]).toBe('/app/problem-center');
    expect(state.tabs.filter((tab) => tab.id === '/app/problem-center')).toHaveLength(1);
    expect(state.tabs.find((tab) => tab.id === '/app/problem-center')).toMatchObject({
      title: '问题管理面板',
      path: '/app/problem-center',
    });
  }, 30_000);

  it('registers supplier navigation entries consistently', async () => {
    useWorkTabsStore.getState().reset();
    render(
      <MemoryRouter initialEntries={['/supplier/inbox']}>
        <SupplierLayout />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    await userEvent.click(within(screen.getByRole('navigation', { name: '供应商导航' })).getByRole('link', { name: '整改' }));
    await userEvent.click(within(screen.getByRole('navigation', { name: '供应商导航' })).getByRole('link', { name: '整改' }));

    const state = useWorkTabsStore.getState();
    expect(screen.getByLabelText('current path')).toHaveTextContent('/supplier/corrections');
    expect(state.activeTabId).toBe('/supplier/corrections');
    expect(state.recentTabIds[0]).toBe('/supplier/corrections');
    expect(state.tabs.filter((tab) => tab.id === '/supplier/corrections')).toHaveLength(1);
    expect(state.tabs.find((tab) => tab.id === '/supplier/corrections')).toMatchObject({
      title: '整改',
      path: '/supplier/corrections',
    });
  });
});
