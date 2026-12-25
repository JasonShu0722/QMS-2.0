import type { components } from '@qms/contracts';
import { Button } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useCompletedSessionNavigation, useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { LedgerError, ledgerBase, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

type Action = components['schemas']['CustomerFailureAnalysisLifecycleDto']['action'];

export function CustomerAnalysisLifecycle({ record, action, allowed, organizationId, onDone, onDenied }: {
  record: LedgerItem; action: Action; allowed: boolean; organizationId?: string;
  onDone: (value: LedgerItem) => void; onDenied: (cause: unknown) => void;
}) {
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const complete = useCompletedSessionNavigation();
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<LedgerItem>();
  const done = useRef(onDone); done.current = onDone;
  const live = useRef(allowed); live.current = allowed;
  useNavigationBusy(writer.busy);
  useUnsavedChanges(writer.uncertain);
  useEffect(() => {
    if (!writer.busy && result) {
      setResult(undefined);
      complete(() => done.current(result));
    }
  }, [writer.busy, result, complete]);
  async function save() {
    if (!live.current || writer.busy) return;
    setError(undefined);
    try {
      const value = await writer.write<LedgerItem>(ledgerBase + '/' + record.id + '/failure-analysis', { organizationId, action }, 'POST', () => live.current);
      if (!writer.signal().aborted) setResult(value);
    } catch (cause) { if (!writer.signal().aborted) setError(cause); }
  }
  if (!allowed) return null;
  const label = action === 'CLOSE' ? '关闭客诉解析' : record.faNumber ? '重新开启客诉解析' : '登记客诉解析';
  return <>
    <Button size="small" aria-label={writer.uncertain ? '核对并重试原请求' : label} loading={writer.busy} disabled={!!result}
      onClick={() => writer.uncertain ? void save() : requestLeave(() => { void save(); })}>{writer.uncertain ? '核对并重试原请求' : label}</Button>
    <LedgerError cause={error} />
  </>;
}
