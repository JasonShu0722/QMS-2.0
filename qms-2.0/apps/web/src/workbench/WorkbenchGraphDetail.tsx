import { Button, Tag } from 'antd';
import { ArrowRight, ExternalLink, X } from 'lucide-react';
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { QmsLoading } from '../components/QmsLoading';
import { getConsoleContext } from '../console/console-api';
import { consoleRoute } from '../console/console-navigation';
import { subscribeSessionSignals } from '../features/auth/session-invalidation';
import { supplierNavigation } from '../features/navigation/navigation';
import { useInternalAccess } from '../features/navigation/InternalAccess';
import { internalEntryAccess, type EntryAccess } from '../features/navigation/internal-route-access';
import { nodeStatuses, relationKinds, relationStatuses, type GraphNode, type GraphRelation, type GraphSelection, type GraphText } from './workbench-graph';

function useConsoleEntryAccess(entry: string, sessionScope: string, enabled: boolean): EntryAccess {
  const [access, setAccess] = useState<EntryAccess>('loading');
  useEffect(() => {
    if (!enabled) return;
    let request: AbortController | undefined;
    let invalidated = false;
    function check() {
      if (invalidated) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setAccess('loading');
      void getConsoleContext(undefined, controller.signal).then(context => {
        if (controller.signal.aborted) return;
        const route = consoleRoute(entry, context);
        const sameSession = sessionScope === `INTERNAL:${context.actor.homeOrganization.id}:${context.actor.id}`;
        setAccess(sameSession && route.status === 'allowed' && route.item?.path === entry ? 'allowed' : 'denied');
      }).catch(error => {
        if (!controller.signal.aborted) setAccess(error instanceof ApiError && [401, 403].includes(error.status ?? 0) ? 'denied' : 'unavailable');
      });
    }
    const unsubscribe = subscribeSessionSignals(signal => {
      if (signal === 'revalidate') check();
      else { invalidated = true; request?.abort(); setAccess('unavailable'); }
    });
    check();
    return () => { unsubscribe(); request?.abort(); };
  }, [entry, enabled, sessionScope]);
  return access;
}

function GraphEntry({ node, sessionScope, text }: { node: GraphNode; sessionScope: string; text: GraphText }) {
  const { entry } = node;
  const isConsole = /^\/console(?:\/[a-z-]+)*$/.test(entry);
  const isSupplier = supplierNavigation.some(item => item.path === entry);
  const { snapshot } = useInternalAccess();
  const consoleAccess = useConsoleEntryAccess(entry, sessionScope, isConsole);
  const access = isConsole ? consoleAccess : internalEntryAccess(entry, snapshot, 'graph');
  const explanation = isSupplier ? text('供应商门户入口，须使用供应商账号', 'Supplier portal entry; a supplier account is required')
    : access === 'denied' ? text('当前账号无此入口权限', 'Your account cannot access this entry')
    : access === 'unavailable' ? text('暂时无法核验入口权限', 'Entry access could not be verified')
    : text('暂无可打开的入口', 'No entry is available');
  return <div className="qms-workbench-graph__entry">
    {access === 'allowed' ? <Link to={entry}>{text('打开入口', 'Open entry')} <ExternalLink size={14} aria-hidden="true" /></Link>
      : access === 'loading' ? <QmsLoading label={text('正在核验入口权限…', 'Checking entry access…')} />
      : <span>{explanation}</span>}
  </div>;
}

type DetailProps = {
  node?: GraphNode;
  relation?: GraphRelation;
  nodes: Map<string, GraphNode>;
  relations: GraphRelation[];
  sessionScope: string;
  depth: 0 | 1 | 2;
  headingRef: Ref<HTMLHeadingElement>;
  statusControl?: ReactNode;
  select: (selection: GraphSelection) => void;
  setDepth: (depth: 1 | 2) => void;
  close: () => void;
  text: GraphText;
};

export function WorkbenchGraphDetail({ node, relation, nodes, relations, sessionScope, depth, headingRef, statusControl, select, setDepth, close, text }: DetailProps) {
  const nodeName = (id: string) => nodes.get(id)?.name ?? id;
  const upstream = node ? relations.filter(item => item.to === node.id) : [];
  const downstream = node ? relations.filter(item => item.from === node.id) : [];
  const neighbors = new Set([...upstream.map(item => item.from), ...downstream.map(item => item.to)]);
  const secondHop = node ? relations.filter(item => item.from !== node.id && item.to !== node.id && (neighbors.has(item.from) || neighbors.has(item.to))) : [];
  const renderRelations = (heading: string, items: GraphRelation[]) => <section>
    <h4>{heading}</h4>
    {items.length === 0 ? <p>{text('暂无联动', 'No relations')}</p> : <ul className="qms-workbench-graph__linked" aria-label={heading}>
      {items.map(item => <li key={item.id}>
        <button type="button" aria-label={item.name} onClick={() => select({ type: 'relation', id: item.id })}>
          <strong>{item.name}</strong>
          <small>{nodeName(item.from)} → {nodeName(item.to)}</small>
        </button>
      </li>)}
    </ul>}
  </section>;

  return <aside className="qms-workbench-graph__detail" aria-labelledby="workbench-graph-detail-heading">
    <header>
      <div className="qms-workbench-graph__detail-title">
        <div>
          <small>{node ? node.domain : relation && text(...relationKinds[relation.kind])}</small>
          <h3 id="workbench-graph-detail-heading" tabIndex={-1} ref={headingRef}>{node?.name ?? relation?.name}</h3>
        </div>
        <Button type="text" icon={<X size={16} aria-hidden="true" />} aria-label={text('关闭详情', 'Close details')} onClick={close} />
      </div>
      {node && <div className="qms-workbench-graph__detail-status">
        <Tag color={node.status === 'live' ? 'success' : node.status === 'development' ? 'warning' : 'default'}>{text(...nodeStatuses[node.status])}</Tag>
        {statusControl}
      </div>}
    </header>
    <div className="qms-workbench-graph__detail-body" key={node ? `node:${node.id}` : `relation:${relation?.id}`}>
    {node && <>
      <p>{node.summary}</p>
      <GraphEntry key={node.id} node={node} sessionScope={sessionScope} text={text} />
      <details className="qms-workbench-graph__guide">
        <summary>{text('使用指南', 'Guide')}</summary>
        <dl>
          <dt>{text('适用岗位', 'Applicable roles')}</dt><dd>{node.guide.role}</dd>
          {node.guide.prerequisites && <><dt>{text('配置前置', 'Prerequisites')}</dt><dd>{node.guide.prerequisites}</dd></>}
          {!!node.guide.steps.length && <><dt>{text('操作步骤', 'Steps')}</dt><dd><ol>{node.guide.steps.map((item, index) => <li key={index}>{item}</li>)}</ol></dd></>}
          <dt>{text('操作结果', 'Result')}</dt><dd>{node.guide.result}</dd>
          {node.guide.exceptions && <><dt>{text('常见异常', 'Exceptions')}</dt><dd>{node.guide.exceptions}</dd></>}
        </dl>
        {['internal-account', 'workbench-capability-graph', 'process-defect-ledger', 'process-followup', 'customer-ledger', 'customer-followup'].includes(node.id) &&
          <a href={`/help/${node.id}`} target="_blank" rel="noopener">{text('查看完整指南', 'Read the full guide')}</a>}
      </details>
      {renderRelations(text('直接上游', 'Direct upstream'), upstream)}
      {renderRelations(text('直接下游', 'Direct downstream'), downstream)}
      {(upstream.length > 0 || downstream.length > 0) && <Button aria-expanded={depth === 2} onClick={() => setDepth(depth === 2 ? 1 : 2)}>
        {depth === 2 ? text('收起第二跳', 'Collapse second hop') : text('展开第二跳', 'Expand second hop')}
      </Button>}
      {depth === 2 && renderRelations(text('第二跳联动', 'Second-hop relations'), secondHop)}
    </>}
    {relation && <>
      <Tag color={relation.status === 'effective' ? 'success' : relation.status === 'configuration' ? 'warning' : 'default'}>{text(...relationStatuses[relation.status])}</Tag>
      <div className="qms-workbench-graph__endpoints">
        <Button type="link" onClick={() => select({ type: 'node', id: relation.from })}>{nodeName(relation.from)}</Button>
        <ArrowRight size={16} aria-label={text('流向', 'Flows to')} role="img" />
        <Button type="link" onClick={() => select({ type: 'node', id: relation.to })}>{nodeName(relation.to)}</Button>
      </div>
      <dl>
        <dt>{text('触发方式', 'Trigger')}</dt><dd>{relation.trigger}</dd>
        <dt>{text('传递内容', 'Content')}</dt><dd>{relation.content}</dd>
        <dt>{text('目标结果', 'Outcome')}</dt><dd>{relation.result}</dd>
        {relation.exceptions && <><dt>{text('异常及未启用', 'Exceptions and inactive cases')}</dt><dd>{relation.exceptions}</dd></>}
      </dl>
    </>}
    </div>
  </aside>;
}
