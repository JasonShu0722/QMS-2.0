import { Button, Input, Popover, Space } from 'antd';
import { useRef, useState, type ReactNode } from 'react';
import { LedgerFilterCondition, LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { preferenceKey } from '../../ui/ledger/model';
import { useLedgerScope, usePreference } from '../../ui/ledger/preferences';

export const sourceLabels = { PROCESS: '制程', CUSTOMER: '客诉', INCOMING: '来料' };
export const typeLabels = { PROCESS: '制程不良', CUSTOMER: '客诉不良', INCOMING: '来料不良' };
export const ledgerStatuses = { DRAFT: '草稿', FOLLOWING: '跟进中', CLOSED: '已关闭' };
export const problemStatuses = { OPEN: '待处理', IN_PROGRESS: '处理中', PENDING: '等待处理', RESOLVED: '已解决', CLOSED: '已关闭', ARCHIVED: '已归档' };
export const severities = { LOW: '低', MEDIUM: '中', HIGH: '高', CRITICAL: '重大' };

type Field = { name: string; label: string; kind: 'text' | 'date' | 'number' | 'enum'; options?: Record<string, string> };
const commonFields: Field[] = [
  { name: 'source', label: '类型', kind: 'enum', options: typeLabels },
  { name: 'materialCode', label: '物料编码', kind: 'text' },
  { name: 'materialName', label: '物料名称', kind: 'text' },
  { name: 'materialBatch', label: '物料批次', kind: 'text' },
  { name: 'supplierName', label: '供应商', kind: 'text' },
  { name: 'sqeName', label: '责任 SQE', kind: 'text' },
];
const fieldsByView = {
  ledger: [...commonFields, { name: 'problemDate', label: '问题日期', kind: 'date' }, { name: 'description', label: '不良描述', kind: 'text' },
    { name: 'defectQuantity', label: '不良数量', kind: 'number' }, { name: 'status', label: '台账状态', kind: 'enum', options: ledgerStatuses },
    { name: 'sourceNumber', label: '原单编号', kind: 'text' }, { name: 'traceCode', label: '追溯码', kind: 'text' },
    { name: 'analysisCompletedOn', label: '分析完成日期', kind: 'date' }, { name: 'severity', label: '严重度', kind: 'text' },
    { name: 'verification', label: '复核状态', kind: 'enum', options: { UNREVIEWED: '待复核', CONFIRMED_DEFECT: '不良属实', NOT_MATERIAL: '非物料不良', NEGOTIATED: '协商处理', RETURN_ANALYSIS: '返厂解析' } }],
  'eight-d': [...commonFields, { name: 'reportNumber', label: '8D 编号', kind: 'text' }, { name: 'title', label: '问题标题', kind: 'text' },
    { name: 'eightDStatus', label: '问题状态', kind: 'enum', options: problemStatuses }, { name: 'severity', label: '严重度', kind: 'enum', options: severities }, { name: 'stage', label: '当前环节', kind: 'text' }, { name: 'ownerName', label: '8D 负责人', kind: 'text' }, { name: 'dueAt', label: '有效到期日', kind: 'date' }],
} satisfies Record<string, Field[]>;

export type MaterialDefectView = keyof typeof fieldsByView;
type Draft = { field: string; operator: string; value: string };
type Filters = { logic: 'ALL' | 'ANY'; items: Draft[] };
const defaultFilters: Filters = { logic: 'ALL', items: [] };
const eq = ['EQ', '等于'] as const;
const ne = ['NE', '不等于'] as const;
const empty = [['EMPTY', '为空'], ['NOT_EMPTY', '不为空']] as const;
const operators = {
  text: [['CONTAINS', '包含'], ['NOT_CONTAINS', '不包含'], eq, ne, ...empty],
  enum: [eq, ne, ...empty],
  date: [eq, ne, ['AFTER', '晚于'], ['BEFORE', '早于'], ...empty],
  number: [eq, ne, ['GTE', '大于等于'], ['LTE', '小于等于'], ...empty],
} as const;
const isEmptyOperator = (operator: string) => operator === 'EMPTY' || operator === 'NOT_EMPTY';
const newCondition = (field: Field): Draft => ({ field: field.name, operator: operators[field.kind][0][0], value: '' });

function normalizeFilters(input: unknown, fields: Field[]): Filters {
  if (!input || typeof input !== 'object' || !('items' in input) || !Array.isArray(input.items)) return defaultFilters;
  return { logic: 'logic' in input && input.logic === 'ANY' ? 'ANY' : 'ALL', items: input.items.slice(0, 12).flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const field = fields.find(field => field.name === value.field);
    if (!field || !operators[field.kind].some(([operator]) => operator === value.operator) || typeof value.value !== 'string' || value.value.length > 200) return [];
    if (!isEmptyOperator(value.operator) && (!value.value.trim() || field.options && !Object.hasOwn(field.options, value.value))) return [];
    return [{ field: field.name, operator: value.operator, value: value.value }];
  }) };
}

export function useMaterialDefectFilters(view: MaterialDefectView, organizationId?: string) {
  const scope = useLedgerScope(organizationId);
  const [filters, setFilters] = usePreference(preferenceKey(scope, 'material-defects', 'filters', view), scope.sessionScope,
    input => normalizeFilters(input, fieldsByView[view]));
  return { filters, setFilters, serialized: filters.items.length ? JSON.stringify({ ...filters, items: filters.items.map(item => ({ field: item.field,
    operator: item.operator, value: isEmptyOperator(item.operator) ? undefined : item.value.trim(),
  })) }) : undefined };
}

export function MaterialDefectFilters({ view, applied, disabled, onApply, children }: {
  view: MaterialDefectView; applied: Filters; disabled?: boolean; onApply: (value: Filters | undefined) => void;
  children: (control: ReactNode, header: (name: string) => ReactNode) => ReactNode;
}) {
  const fields: Field[] = fieldsByView[view];
  const [active, setActive] = useState<string>();
  const activeFilter = useRef<string>(undefined);
  const [draft, setDraft] = useState<Filters>(defaultFilters);
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLElement>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const focus = () => panel.current?.querySelector<HTMLElement>('[data-material-filter-value]:not([disabled]), select')?.focus();
  const dismiss = (key: string | undefined, restoreFocus: boolean) => {
    if (activeFilter.current !== key) return;
    activeFilter.current = undefined;
    if (restoreFocus) anchor.current?.focus();
    setActive(undefined);
  };
  const open = (element: HTMLElement, field?: Field) => {
    anchor.current = element;
    const key = field?.name ?? 'toolbar';
    activeFilter.current = key;
    setActive(key);
    setDraft(field && applied.items.length < 12 && !applied.items.some(item => item.field === field.name) ? { ...applied, items: [...applied.items, newCondition(field)] } : applied);
  };
  const visible = draft.items.map((item, index) => ({ item, index })).filter(({ item }) => active === 'toolbar' || active === item.field);
  const edit = (index: number, item?: Draft) => setDraft(value => ({ ...value, items: item ? value.items.map((old, position) => position === index ? item : old) : value.items.filter((_, position) => position !== index) }));
  const add = () => {
    const field = fields.find(field => field.name === active) ?? fields[0];
    setDraft(value => ({ ...value, items: [...value.items, newCondition(field)] }));
  };
  const contents = active ? <LedgerFilterPanel anchor={anchor} trigger={trigger} label="台账筛选" title="筛选" closeLabel="关闭筛选" onDismiss={restore => dismiss(active, restore)}>
    <div ref={panel} className="material-defects-filter-fields">
      {active === 'toolbar' ? <label className="process-quality-filter-logic"><span>匹配方式</span><select aria-label="匹配方式" value={draft.logic} onChange={event => setDraft({ ...draft, logic: event.target.value === 'ANY' ? 'ANY' : 'ALL' })}>
        <option value="ALL">满足全部条件</option><option value="ANY">满足任一条件</option>
      </select></label> : null}
      {visible.map(({ item, index }) => {
        const field = fields.find(field => field.name === item.field)!;
        const valueLabel = field.kind === 'enum' && (item.field === 'status' || item.field === 'eightDStatus') ? '状态值' : field.label + '值';
        return <LedgerFilterCondition key={index} index={index} field={item.field} fields={fields.filter(field => active === 'toolbar' || field.name === active).map(field => [field.name, field.label])}
          operator={item.operator} operators={operators[field.kind]} onFieldChange={name => edit(index, newCondition(fields.find(field => field.name === name)!))}
          onOperatorChange={operator => edit(index, { ...item, operator, value: isEmptyOperator(operator) ? '' : item.value })} onRemove={() => edit(index)}>
          {isEmptyOperator(item.operator) ? <span /> : field.options ? <select data-material-filter-value aria-label={valueLabel} value={item.value} onChange={event => edit(index, { ...item, value: event.target.value })}>
            <option value="">请选择</option>{Object.entries(field.options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select> : <Input data-material-filter-value aria-label={valueLabel} type={field.kind === 'text' ? 'text' : field.kind} maxLength={200} value={item.value} onChange={event => edit(index, { ...item, value: event.target.value })} />}
        </LedgerFilterCondition>;
      })}
    </div>
    <Space wrap><Button disabled={draft.items.length >= 12} onClick={add}>添加条件</Button><Button onClick={() => setDraft({ ...draft, items: active === 'toolbar' ? [] : draft.items.filter(item => item.field !== active) })}>清空</Button>
      <Button onClick={() => { onApply(undefined); dismiss(active, true); }}>恢复默认</Button><Button type="primary" onClick={() => { onApply(normalizeFilters(draft, fields)); dismiss(active, true); }}>应用筛选</Button></Space>
  </LedgerFilterPanel> : null;
  const control = <LedgerFilterPopover open={active === 'toolbar'} trigger={trigger} label="筛选" count={applied.items.length} disabled={disabled} onOpen={open} onDismiss={restore => dismiss('toolbar', restore)} onFocus={focus}>{active === 'toolbar' ? contents : <span />}</LedgerFilterPopover>;
  return children(control, name => {
    const field = fields.find(field => field.name === name);
    if (!field) return name;
    const expanded = active === name;
    return <LedgerFilterHeader aria-label={field.label} triggerLabel={'按' + field.label + '筛选'} active={applied.items.some(item => item.field === name)} expanded={expanded} disabled={disabled}
      onOpen={element => open(element, field)} onEscape={() => dismiss(name, true)} wrapTrigger={button => <Popover open={expanded} trigger="click" content={expanded ? contents : undefined} placement="bottomLeft"
        onOpenChange={next => { if (!next && expanded) dismiss(name, false); }} afterOpenChange={next => { if (next) focus(); }} destroyOnHidden>{button}</Popover>} />;
  });
}
