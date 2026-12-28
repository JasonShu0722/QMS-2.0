import type { operations } from '@qms/contracts';
import { Button, Input, Popover, Space, Select } from 'antd';
import { useRef, useState, type ReactNode } from 'react';
import { LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { incomingUrl } from './incomingRoutes';
import '../process-quality/process-quality.css';

export type IncomingFilter<Query> = { key: Extract<keyof Query, string>; label: string; options?: Record<string, string>; date?: boolean; number?: boolean; reference?: 'profiles' | 'sqes' | 'reviewers' };

export function referencePath(kind: operations['IncomingDefectIssueController_references']['parameters']['query']['kind'], organizationId?: string) {
  return incomingUrl('/api/v1/supplier-incoming/reference-options', organizationId, new URLSearchParams({ kind }));
}

export function IncomingFilters<Query>({ fields, organizationId, applied, onApply, disabled, children }: {
  fields: IncomingFilter<Query>[]; organizationId?: string; applied: URLSearchParams; onApply: (next: URLSearchParams) => void;
  disabled?: boolean;
  children: (controls: { control: ReactNode; header: (key: Extract<keyof Query, string>) => ReactNode }) => ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [fieldKey, setFieldKey] = useState('');
  const [draft, setDraft] = useState(new URLSearchParams());
  const trigger = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLElement | undefined>(undefined);
  const formRef = useRef<HTMLDivElement>(null);
  const focus = () => formRef.current?.querySelector<HTMLElement>('input, select')?.focus();
  const dismiss = (restore: boolean) => {
    if (restore) anchorRef.current?.focus();
    setAnchor(undefined);
  };
  const open = (element: HTMLElement, key = '') => {
    if (disabled) return;
    anchorRef.current = element;
    setFieldKey(key);
    setDraft(new URLSearchParams(applied));
    setAnchor(element);
  };
  const setValue = (key: string, value?: string) => setDraft(current => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  });
  const visibleFields = fieldKey ? fields.filter(field => field.key === fieldKey) : fields;
  const panel = anchor ? <LedgerFilterPanel anchor={anchorRef} trigger={trigger} label="台账筛选" title="筛选" closeLabel="关闭筛选" onDismiss={dismiss}>
    <div ref={formRef} className="supplier-incoming-filter-fields">
      {visibleFields.map(field => <label key={field.key}>{field.label}
        {field.options ? <Select getPopupContainer={element => element.parentElement ?? element} value={draft.get(field.key) ?? undefined} allowClear onChange={value => setValue(field.key, value)} options={Object.entries(field.options).map(([value, label]) => ({ value, label }))} />
          : field.date ? <Input type="date" value={draft.get(field.key) ?? ''} onChange={event => setValue(field.key, event.target.value)} />
            : field.reference ? <Space.Compact block><SupplierReferenceSelect value={draft.get(field.key) ?? undefined} onChange={value => setValue(field.key, value)} path={referencePath(field.reference, organizationId)} />{draft.has(field.key) ? <Button onClick={() => setValue(field.key)}>清除</Button> : null}</Space.Compact>
              : <Input type={field.number ? 'number' : 'text'} min={field.number ? 0 : undefined} max={field.number ? 2147483647 : undefined} step={field.number ? 1 : undefined} value={draft.get(field.key) ?? ''} maxLength={160} onChange={event => setValue(field.key, event.target.value)} />}
      </label>)}
    </div>
    <Space><Button onClick={() => setDraft(current => { const next = new URLSearchParams(current); visibleFields.forEach(field => next.delete(field.key)); return next; })}>清空</Button>
      <Button type="primary" onClick={() => { const next = new URLSearchParams(applied); fields.forEach(({ key }) => { const value = draft.get(key)?.trim(); if (value) next.set(key, value); else next.delete(key); }); onApply(next); dismiss(true); }}>应用筛选</Button></Space>
  </LedgerFilterPanel> : null;
  return children({
    control: <LedgerFilterPopover open={!!anchor && !fieldKey && !disabled} trigger={trigger} label="筛选" count={fields.filter(field => applied.has(field.key)).length} disabled={disabled} onOpen={open} onDismiss={dismiss} onFocus={focus}>{panel}</LedgerFilterPopover>,
    header: key => {
      const field = fields.find(item => item.key === key);
      if (!field) return key;
      const expanded = !!anchor && fieldKey === key && !disabled;
      return <LedgerFilterHeader aria-label={field.label} triggerLabel={`按${field.label}筛选`} active={applied.has(key)} expanded={expanded} disabled={disabled} onOpen={element => open(element, key)}
        wrapTrigger={button => <Popover open={expanded} trigger="click" onOpenChange={next => { if (!next && expanded) dismiss(false); }} afterOpenChange={next => { if (next) focus(); }} content={panel} placement="bottomLeft" align={{ overflow: { shiftX: true } }} destroyOnHidden>{button}</Popover>} />;
    },
  });
}
