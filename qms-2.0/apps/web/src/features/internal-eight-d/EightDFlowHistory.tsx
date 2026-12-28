import { Alert, Button, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { components } from '@qms/contracts';
import { DetailUpdateHistoryTable } from '../../ui/DetailUpdateHistory';
import { useEightDText, type EightDRead } from '../process-eight-d/eight-d';

type FlowRecord = components['schemas']['ProcessEightDFlowRecordDto'];
const technicalValue = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|\*+)$/i;

export function businessName(value?: string | null) {
  const name = value?.trim();
  return name && !technicalValue.test(name) ? name : undefined;
}

export function EightDFlowHistory({ endpoint, read }: { endpoint: string; read: EightDRead }) {
  const text = useEightDText();
  const [records, setRecords] = useState<FlowRecord[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setRecords(undefined);
    setFailed(false);
    read<FlowRecord[]>(endpoint, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setRecords(value);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [endpoint, read, retry]);

  if (failed) return <Alert type="error" title={text('流程记录加载失败', 'Flow records could not be loaded')}
    action={<Button onClick={() => setRetry(value => value + 1)}>{text('重试', 'Retry')}</Button>} />;
  if (!records) return <Spin aria-label={text('正在加载流程记录', 'Loading flow records')} />;
  return <DetailUpdateHistoryTable labels={{ table: text('流程记录', 'Flow records'), date: text('时间', 'Date'),
    content: text('更新内容', 'Update'), actor: text('更新人', 'Updated by'), missing: text('未记录', 'Not recorded'), empty: text('暂无更新记录', 'No updates yet') }}
    entries={[...records].sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt)).map((record, index) => ({
      id: `${record.occurredAt}:${index}`, occurredAt: record.occurredAt, actorName: businessName(record.person),
      content: businessName(record.content) || text('历史操作未识别', 'Unrecognized historical action'),
    }))} />;
}
