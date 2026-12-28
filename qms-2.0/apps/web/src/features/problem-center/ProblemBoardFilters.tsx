import { Alert, Button, Checkbox, Popover, Space } from 'antd';
import type { components } from '@qms/contracts';
import { useRef, useState, type ReactNode } from 'react';
import { useLanguage } from '../../i18n/Language';
import { LedgerFilterCondition, LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { useEightDSeverityText } from '../process-eight-d/eight-d';
import { auditSeverityLabels } from '../audit-management/audit-severity';
import { followupOperators, followupSeverities, withoutValue } from './process-followup-filters';

export type ProblemBoardGroup = components['schemas']['ProblemBoardFiltersDto'];
type Condition = ProblemBoardGroup['items'][number];
export type ProblemBoardField = Condition['field'];
export const problemDomains = { 'customer-quality': '客户质量', 'process-quality': '制程质量', 'supplier-quality': '供应商质量', 'new-product-quality': '新品质量', 'audit-management': '审核管理' } as const;
export const problemTypes = { CUSTOMER_COMPLAINT: '客诉', PROCESS_DEFECT: '制程不良', INCOMING_DEFECT: '来料不良', NEW_PRODUCT_DEFECT: '新品不良', NEW_PRODUCT_ISSUE: '新品问题', AUDIT_NC: '审核不符合项', EIGHT_D: '8D 问题', BRIEF: '简报' } as const;
export const problemStatusLabels = { OPEN: '待处理', IN_PROGRESS: '处理中', PENDING: '等待中', RESOLVED: '已解决', CLOSED: '已关闭', ARCHIVED: '已归档' } as const;
const fields = { domainCode: '领域', problemType: '问题类型', status: '状态', severity: '风险', responsibleSectionName: '责任方', ownerName: '负责人', dueAt: '截止时间', reportNumber: '报告编号', title: '标题' } satisfies Record<ProblemBoardField, string>;
const empty: ProblemBoardGroup = { logic: 'ALL', items: [] };
const maxItems = 10;
const operatorField = (field: ProblemBoardField) => field === 'domainCode' || field === 'problemType' ? 'status' : field === 'reportNumber' || field === 'title' ? 'ownerName' : field;
const newCondition = (field: ProblemBoardField): Condition => ({ field, operator: operatorField(field) === 'ownerName' || field === 'responsibleSectionName' ? 'CONTAINS' : 'EQ' });

export function problemLabel(labels: Readonly<Record<string, string>>, key: string | undefined, fallback: string) {
  return key && Object.hasOwn(labels, key) ? labels[key]! : fallback;
}

export function normalizeBoardFilters(group?: ProblemBoardGroup): ProblemBoardGroup | undefined {
  if (!group || !Array.isArray(group.items)) return undefined;
  const items = group.items.flatMap((item): Condition[] => {
    if (!item || !Object.hasOwn(fields, item.field)) return [];
    const field = operatorField(item.field);
    if (!followupOperators(field).some(([value]) => value === item.operator)) return [];
    if (withoutValue(item.operator)) return [{ field: item.field, operator: item.operator }];
    const value = typeof item.value === 'string' ? item.value.trim() : undefined;
    return value ? [{ ...item, value }] : [];
  });
  return items.length ? { logic: group.logic === 'ANY' ? 'ANY' : 'ALL', items } : undefined;
}

function localDateTime(iso?: string) {
  const date = iso ? new Date(iso) : undefined;
  if (!date || !Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ProblemBoardFilters({ group, overdue, hasLegacyFilters, disabled, onApply, children }: {
  group?: ProblemBoardGroup; overdue: boolean; hasLegacyFilters: boolean; disabled?: boolean;
  onApply: (group: ProblemBoardGroup | undefined, overdue: boolean, clearLegacy: boolean) => void;
  children: (trigger: ReactNode, header: (field: ProblemBoardField) => ReactNode) => ReactNode;
}) {
  const { t, locale } = useLanguage();
  const severity = useEightDSeverityText();
  const severityOptions = [
    ...followupSeverities.map(value => [value, value === 'CRITICAL' ? severity(value) + ' / ' + t(auditSeverityLabels.CRITICAL) : severity(value)]),
    ['MINOR', t(auditSeverityLabels.MINOR)], ['MAJOR', t(auditSeverityLabels.MAJOR)],
  ];
  const [active, setActive] = useState<ProblemBoardField | 'toolbar'>();
  const [draft, setDraft] = useState<ProblemBoardGroup>(empty);
  const [overdueDraft, setOverdueDraft] = useState(false);
  const [clearLegacy, setClearLegacy] = useState(false);
  const anchor = useRef<HTMLElement>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focus = () => panel.current?.querySelector<HTMLSelectElement>('select')?.focus({ preventScroll: true });
  const dismiss = (restore = false) => { setActive(undefined); if (restore) anchor.current?.focus({ preventScroll: true }); };
  function open(element: HTMLElement, field?: ProblemBoardField) {
    anchor.current = element;
    const applied = group ?? empty;
    setActive(field ?? 'toolbar');
    setOverdueDraft(overdue);
    setClearLegacy(false);
    setDraft(field && !applied.items.some(item => item.field === field) && applied.items.length < maxItems
      ? { ...applied, items: [...applied.items, newCondition(field)] } : applied);
  }
  const setItem = (index: number, item?: Condition) => setDraft(current => ({ ...current, items: item
    ? current.items.map((old, position) => position === index ? item : old) : current.items.filter((_, position) => position !== index) }));
  const toolbarActive = active === undefined || active === 'toolbar';
  const visible = draft.items.map((item, index) => ({ item, index })).filter(({ item }) => toolbarActive || active === item.field);
  const normalized = normalizeBoardFilters(draft);
  const tooLong = !!normalized && new URLSearchParams({ filters: JSON.stringify(normalized) }).toString().length > 5500;
  const contents = <LedgerFilterPanel anchor={anchor} trigger={trigger} label={t('筛选面板')} title={t('筛选条件')} closeLabel={t('关闭筛选')} onDismiss={dismiss}>
    <div ref={panel} className="problem-center__board-filter-fields">
      {toolbarActive ? <>
        <Checkbox checked={overdueDraft} onChange={event => setOverdueDraft(event.target.checked)}>{t('仅看当前已逾期')}</Checkbox>
        {hasLegacyFilters && !clearLegacy ? <span>{t('已应用旧视图的筛选条件')} <Button type="link" onClick={() => setClearLegacy(true)}>{t('清除旧筛选')}</Button></span> : null}
        <div className="process-quality-filter-logic"><span>{t('满足条件')}</span><select aria-label={t('筛选逻辑')} value={draft.logic} onChange={event => setDraft({ ...draft, logic: event.target.value === 'ANY' ? 'ANY' : 'ALL' })}>
          <option value="ALL">{t('全部条件')}</option><option value="ANY">{t('任一条件')}</option>
        </select></div>
      </> : null}
      <div className="process-quality-filter-rows problem-center__popup-filter-rows">
        {visible.map(({ item, index }) => {
          const { field, operator } = item;
          const fieldOptions = (Object.entries(fields) as [ProblemBoardField, string][]).filter(([key]) => active === 'toolbar' || key === active);
          const choices = field === 'domainCode' ? Object.entries(problemDomains) : field === 'problemType' ? Object.entries(problemTypes) : field === 'status' ? Object.entries(problemStatusLabels) : undefined;
          const options = field === 'severity' ? severityOptions : choices?.map(([value, label]) => [value, t(label)]);
          const valueLabel = t('筛选值') + ' ' + (index + 1);
          return <LedgerFilterCondition key={index} index={index} field={field} fields={fieldOptions.map(([key, label]) => [key, t(label)])} operator={operator}
            operators={followupOperators(operatorField(field)).map(([value, label]) => [value, t(label)])} label={t}
            onFieldChange={next => setItem(index, newCondition(next as ProblemBoardField))}
            onOperatorChange={next => setItem(index, { ...item, operator: next as Condition['operator'], value: withoutValue(next as Condition['operator']) ? undefined : item.value })} onRemove={() => setItem(index)}>
            {withoutValue(operator) ? <span /> : options ? <select aria-label={valueLabel} value={item.value ?? ''} onChange={event => setItem(index, { ...item, value: event.target.value })}>
              <option value="">{t('请选择')}</option>{options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select> : field === 'dueAt' ? <input type="datetime-local" aria-label={valueLabel} value={localDateTime(item.value)} onChange={event => {
              const timestamp = event.target.value ? new Date(event.target.value) : undefined;
              setItem(index, { ...item, value: timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : undefined });
            }} /> : <input type="text" aria-label={valueLabel} maxLength={100} value={item.value ?? ''} onChange={event => setItem(index, { ...item, value: event.target.value })} />}
          </LedgerFilterCondition>;
        })}
      </div>
    </div>
    {tooLong ? <Alert type="warning" showIcon title={t('筛选内容过长，请缩短文字或减少条件。')} /> : null}
    <Space wrap>
      <Button disabled={draft.items.length >= maxItems} onClick={() => setDraft({ ...draft, items: [...draft.items, newCondition(active === 'toolbar' || active === undefined ? 'domainCode' : active)] })}>{t('添加筛选条件')}</Button>
      <Button onClick={() => { setDraft({ ...draft, items: active === 'toolbar' ? [] : draft.items.filter(item => item.field !== active) }); if (active === 'toolbar') { setOverdueDraft(false); setClearLegacy(true); } }}>{t('清空')}</Button>
      <Button onClick={() => { onApply(undefined, false, true); dismiss(true); }}>{t('恢复系统默认筛选')}</Button>
      <Button type="primary" disabled={tooLong} onClick={() => { onApply(normalized, overdueDraft, clearLegacy); dismiss(true); }}>{t('应用筛选')}</Button>
    </Space>
  </LedgerFilterPanel>;
  const control = <LedgerFilterPopover open={active === 'toolbar'} trigger={trigger} label={t('筛选条件')} count={(group?.items.length ?? 0) + Number(overdue) + Number(hasLegacyFilters)} disabled={disabled}
    onOpen={open} onDismiss={dismiss} onFocus={focus}>{contents}</LedgerFilterPopover>;
  return children(control, field => {
    const label = t(fields[field]);
    const expanded = active === field;
    return <LedgerFilterHeader aria-label={label} triggerLabel={locale === 'en-US' ? 'Filter by ' + label : '按' + label + '筛选'} disabled={disabled}
      active={!!group?.items.some(item => item.field === field) || field === 'dueAt' && overdue} expanded={expanded}
      onOpen={element => open(element, field)} wrapTrigger={button => <Popover open={expanded} trigger="click" placement="bottomLeft" align={{ overflow: { shiftX: true } }}
        content={expanded ? contents : undefined} onOpenChange={open => { if (!open && expanded) dismiss(); }} afterOpenChange={open => { if (open) focus(); }} destroyOnHidden>{button}</Popover>} />;
  });
}
