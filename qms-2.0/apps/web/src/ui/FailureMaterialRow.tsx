import type { ReactNode } from 'react';
import './failure-material-row.css';

export function FailureMaterialRow({ summary, actions, children }: { summary: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return <div className="qms-failure-material-row">
    <div className="qms-failure-material-row__header">
      <div className="qms-failure-material-row__summary">{summary}</div>
      {actions && <div className="qms-failure-material-row__actions">{actions}</div>}
    </div>
    {children && <div className="qms-failure-material-row__body">{children}</div>}
  </div>;
}
