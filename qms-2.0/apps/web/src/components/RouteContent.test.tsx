import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LanguageProvider } from '../i18n/Language';
import { lazyRoute, RouteContent } from './RouteContent';

it('keeps the shell available and offers manual recovery after a route import fails', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const load = vi.fn<() => Promise<{ default: () => null }>>();
    let rejectImport!: (error: Error) => void;
    load.mockReturnValue(new Promise((_, reject) => { rejectImport = reject; }));
    const Page = lazyRoute(load);
    const view = render(<LanguageProvider><nav>当前导航</nav><RouteContent key="failed"><Page /></RouteContent></LanguageProvider>);
    expect(screen.getByRole('status', { name: '加载中' }).querySelector('[data-qms-loading-mark]')).not.toBeNull();
    rejectImport(new Error('failed import details'));
    expect(await screen.findByRole('alert')).toHaveTextContent('页面资源加载失败');
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeVisible();
    expect(screen.queryByText(/failed import details/)).not.toBeInTheDocument();
    expect(screen.getByRole('navigation')).toBeVisible();
    expect(load).toHaveBeenCalledTimes(1);
    view.rerender(<LanguageProvider><nav>当前导航</nav><RouteContent key="next"><main>另一页面</main></RouteContent></LanguageProvider>);
    expect(screen.getByRole('main')).toHaveTextContent('另一页面');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  } finally {
    report.mockRestore();
  }
});
