import { Button } from 'antd';
import { ChevronDown, ClipboardCheck, House, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { internalDomains } from '../features/navigation/navigation';
import { useInternalAccess } from '../features/navigation/InternalAccess';
import { internalEntryAccess } from '../features/navigation/internal-route-access';
import { useLanguage } from '../i18n/Language';

type InternalNavigationProps = {
  activePath?: string;
  isWorkbench: boolean;
  collapsed?: boolean;
  expandedDomains: string[];
  onToggleDomain: (path: string) => void;
  onToggleCollapsed?: () => void;
};

export function InternalNavigationHeading({ collapsed = false, onToggleCollapsed }: Pick<InternalNavigationProps, 'collapsed' | 'onToggleCollapsed'>) {
  const { t } = useLanguage();
  return <div className="qms-navigation-heading">
      <Link className="qms-brand" to="/app/workbench" aria-label="QMS 2.0"><span className="qms-brand-symbol">Q</span><span className={collapsed ? 'sr-only' : ''}>QMS <small>2.0</small></span></Link>
      {onToggleCollapsed && <Button type="text" icon={collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />} aria-label={t(collapsed ? '展开业务菜单' : '收起业务菜单')} title={t(collapsed ? '展开业务菜单' : '收起业务菜单')} onClick={onToggleCollapsed} />}
    </div>;
}

export function InternalNavigation({ activePath, isWorkbench, collapsed = false, expandedDomains, onToggleDomain }: InternalNavigationProps) {
  const { t } = useLanguage();
  const id = useId();
  const { snapshot } = useInternalAccess();
  const allowed = (path: string) => internalEntryAccess(path, snapshot) === 'allowed';
  const displaySnapshot = snapshot.status === 'loading' ? snapshot.previousSidebar ?? snapshot : snapshot;
  const isMyTasks = activePath === '/app/my-tasks';
  return <nav className="qms-domain-nav" aria-label={t(collapsed ? '内部领域图标导航' : '内部领域导航')}>
      <Link className={`qms-nav-item${isWorkbench ? ' active' : ''}`} to="/app/workbench" title={t('综合工作台')} aria-current={isWorkbench ? 'page' : undefined}><House size={19} aria-hidden="true" /><span className={collapsed ? 'sr-only' : ''}>{t('综合工作台')}</span></Link>
      {allowed('/app/my-tasks') && <Link className={`qms-nav-item${isMyTasks ? ' active' : ''}`} to="/app/my-tasks" title={t('我的待办')} aria-current={isMyTasks ? 'page' : undefined}><ClipboardCheck size={19} aria-hidden="true" /><span className={collapsed ? 'sr-only' : ''}>{t('我的待办')}</span></Link>}
      {internalDomains.map((domain, index) => {
        const children = domain.children.filter(entry => internalEntryAccess(entry.path, displaySnapshot) === 'allowed');
        if (!children.length) return null;
        const selected = children.some(entry => entry.path === activePath);
        const expanded = !collapsed && expandedDomains.includes(domain.path);
        const entriesId = `${id}-domain-${index}`;
        return <div className="qms-navigation-domain" key={domain.path}>
          <button type="button" className={`qms-nav-item qms-domain-toggle${selected ? ' active' : ''}`} title={t(domain.label)} aria-expanded={expanded} aria-controls={entriesId} disabled={!children.some(entry => allowed(entry.path))} onClick={() => onToggleDomain(domain.path)}>
            <domain.icon size={19} aria-hidden="true" /><span className={collapsed ? 'sr-only' : ''}>{t(domain.label)}</span>{!collapsed && <ChevronDown className="qms-domain-chevron" size={16} aria-hidden="true" />}
          </button>
          <nav id={entriesId} className="qms-domain-entries" aria-label={`${t(domain.label)} ${t('上下文菜单')}`} hidden={!expanded}>
            {children.map(entry => {
              const current = entry.path === activePath ? 'page' : undefined;
              return allowed(entry.path)
                ? <Link className="qms-context-link" key={entry.path} to={entry.path} aria-current={current}>{t(entry.label)}</Link>
                : <span className="qms-context-link" key={entry.path} role="link" aria-disabled="true" aria-current={current}>{t(entry.label)}</span>;
            })}
          </nav>
        </div>;
      })}
    </nav>;
}
