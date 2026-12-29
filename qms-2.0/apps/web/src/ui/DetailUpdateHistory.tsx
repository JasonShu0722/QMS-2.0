import { Tooltip, Typography } from 'antd';
import { ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import './detail-fields.css';

const timeZone = 'Asia/Shanghai';
const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

type HistoryEntry = { id: string; occurredAt: string; content: ReactNode; actorName?: string | null };
const defaultLabels = { table: '更新记录', date: '时间', content: '更新内容', actor: '更新人', missing: '未记录', empty: '暂无更新记录' };

export function DetailUpdateHistoryTable({ entries, labels = defaultLabels }: { entries: readonly HistoryEntry[]; labels?: typeof defaultLabels }) {
  return <table className="qms-detail-table qms-detail-history__table" aria-label={labels.table}>
    <colgroup><col className="qms-detail-history__date" /><col /><col className="qms-detail-history__actor" /></colgroup>
    <thead><tr><th scope="col">{labels.date}</th><th scope="col">{labels.content}</th><th scope="col">{labels.actor}</th></tr></thead>
    <tbody>{entries.length ? entries.map(entry => {
      const date = new Date(entry.occurredAt);
      return <tr key={entry.id}>
        <td>{Number.isFinite(date.getTime()) ? <Tooltip trigger={['hover', 'focus']} title={timeFormatter.format(date)}>
          <time dateTime={entry.occurredAt} tabIndex={0}>{dateFormatter.format(date)}</time>
        </Tooltip> : '—'}</td>
        <td>{entry.content}</td><td>{entry.actorName || labels.missing}</td>
      </tr>;
    }) : <tr><td colSpan={3}>{labels.empty}</td></tr>}</tbody>
  </table>;
}

export function DetailUpdateHistory({ entries, label = '更新记录', note }: { entries: readonly HistoryEntry[]; label?: string; note?: ReactNode }) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  return <section className="process-quality-detail-section qms-detail-history" aria-label={label}>
    <Typography.Title level={5}>
      <button type="button" className="qms-detail-history__toggle" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}>
        <ChevronRight size={16} aria-hidden="true" />更新记录
      </button>
    </Typography.Title>
    <div id={contentId} hidden={!expanded}>
      {expanded && <>{note}<DetailUpdateHistoryTable entries={entries} /></>}
    </div>
  </section>;
}
