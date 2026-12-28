import type { ReactNode } from 'react';
import './failure-material-row.css';

export function FailureMaterialRow({ summary, actions, children, separateActions }: { summary: ReactNode; actions?: ReactNode; children?: ReactNode; separateActions?: boolean }) {
  return <div className="qms-failure-material-row">
    <div className={separateActions ? 'qms-failure-material-row__header qms-failure-material-row__header--stacked' : 'qms-failure-material-row__header'}>
      <div className="qms-failure-material-row__summary">{summary}</div>
      {actions && <div className="qms-failure-material-row__actions">{actions}</div>}
    </div>
    {children && <div className="qms-failure-material-row__body">{children}</div>}
  </div>;
}
