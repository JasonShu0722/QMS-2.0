import { Alert, Button, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { components } from '@qms/contracts';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { DetailUpdateHistoryTable } from '../../ui/DetailUpdateHistory';
import { useEightDText, type EightDRead } from '../process-eight-d/eight-d';

type FlowRecord = components['schemas']['ProcessEightDFlowRecordDto'];
const technicalValue = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|\*+)$/i;

export function businessName(value?: string | null) {
  const name = value?.trim();
  return name && !technicalValue.test(name) ? name : undefined;
}

function FlowContent({ record, resourceId }: { record: FlowRecord; resourceId: string }) {
  const text = useEightDText();
  const attachments = record.attachments ?? [];
  const previews = new Map<string, string[]>();
  for (const file of attachments) {
    if (file.added && file.fileId && file.resourceType) previews.set(file.resourceType, [...(previews.get(file.resourceType) ?? []), file.fileId]);
  }
  return <>
    <div>{businessName(record.content) || text('历史操作未识别', 'Unrecognized historical action')}</div>
    {record.details?.map((detail, index) => <div key={index}>{detail}</div>)}
    {[true, false].map(added => {
      const group = attachments.filter(file => file.added === added);
      if (!group.length) return null;
      return <div key={String(added)}>
        <div>{added ? text('新增附件 ' + group.length + ' 个', 'Attachments added ' + group.length)
          : text('移除附件 ' + group.length + ' 个', 'Attachments removed ' + group.length)}</div>
        {group.filter(file => !file.added || !file.fileId || !file.resourceType).map((file, index) => <div key={index}>{file.name}</div>)}
        {added && [...previews].map(([resourceType, fileIds]) => <AttachmentPanel key={resourceType} readOnly
          resource={{ resourceType, resourceId }} fileIds={fileIds} heading={text('新增附件', 'Attachments added')} />)}
      </div>;
    })}
  </>;
}

export function EightDFlowHistory({ endpoint, resourceId, read }: { endpoint: string; resourceId: string; read: EightDRead }) {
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
    entries={records.map((record, index) => ({
      id: `${record.occurredAt}:${index}`, occurredAt: record.occurredAt, actorName: businessName(record.person),
      content: <FlowContent record={record} resourceId={resourceId} />,
    }))} />;
}
