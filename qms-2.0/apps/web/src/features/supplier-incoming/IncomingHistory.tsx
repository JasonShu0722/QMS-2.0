import type { components } from '@qms/contracts';
import { Link } from 'react-router-dom';
import { DetailUpdateHistory } from '../../ui/DetailUpdateHistory';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import type { FileResource } from '../attachments/attachments';
import { incomingUrl } from './incomingRoutes';

type Update = components['schemas']['IncomingUpdateRecordDto'];
type Reference = components['schemas']['IncomingAnalysisReferenceDto'];

export function IncomingHistory({ updates, references = [], resource, organizationId }: {
  updates?: Update[]; references?: Reference[]; resource: FileResource; organizationId?: string;
}) {
  const byNumber = new Map(references.map(item => [item.number, item.id]));
  return <DetailUpdateHistory key={resource.resourceId} entries={(updates ?? []).map(entry => {
    const attachments = entry.attachments ?? [];
    const active = attachments.flatMap(file => file.added && file.fileId ? [file.fileId] : []);
    const links = entry.syncNumbers?.filter(number => byNumber.has(number)) ?? [];
    if (!attachments.length && !links.length) return entry;
    return { ...entry, content: <div className="supplier-incoming-detail">
      {entry.content && <div>{entry.content}</div>}
      {links.length > 0 && <div>关联物料解析 {links.map(number => <Link key={number}
        to={incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: byNumber.get(number)! }))}>{number} </Link>)}</div>}
      {[true, false].map(added => {
        const group = attachments.filter(item => item.added === added);
        return group.length ? <div key={String(added)}>{added ? '新增' : '移除'}附件 {group.length} 个
          {group.filter(item => !item.fileId).map((item, index) => <div key={index}>{item.name}</div>)}
        </div> : null;
      })}
      {active.length > 0 && <AttachmentPanel readOnly resource={resource} heading="新增附件" fileIds={active} />}
    </div> };
  })} />;
}
