import { Alert, Button, Modal } from 'antd';
import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { LedgerError, ledgerErrorMessage, ledgerBase, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

type StopFailure = { number: string; reason: string };
export type CustomerAnalysisStopResult = { stopped: string[]; failures: StopFailure[] };

export function CustomerAnalysisStopDialog({ records, organizationId, allowed, onDenied, onClose, onFinished }: {
  records: LedgerItem[]; organizationId?: string; allowed: boolean;
  onDenied: (cause: unknown) => void;
  onClose: (stopped: string[], uncertain: boolean) => void;
  onFinished: (result: CustomerAnalysisStopResult) => void;
}) {
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const liveAllowed = useRef(allowed);
  liveAllowed.current = allowed;
  const running = useRef(false);
  const affected = records.filter(record => record.hasAnalysisContent);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [interrupted, setInterrupted] = useState<unknown>();
  const progress = useRef<CustomerAnalysisStopResult & { index: number }>({ index: 0, stopped: [], failures: [] });
  useNavigationBusy(busy);
  useUnsavedChanges(writer.uncertain);

  async function stop() {
    if (running.current || !liveAllowed.current) return;
    if (affected.length && !confirming) { setConfirming(true); return; }
    const state = progress.current;
    const signal = writer.signal();
    running.current = true;
    setBusy(true);
    setInterrupted(undefined);
    try {
      while (state.index < records.length && !signal.aborted && liveAllowed.current) {
        const record = records[state.index];
        try {
          const body = { organizationId, expectedVersion: record.version, action: 'CLOSE' as const, ...(record.hasAnalysisContent ? { confirmStop: true } : {}) };
          const saved = await writer.write<LedgerItem>(
            `${ledgerBase}/${record.id}/failure-analysis`, body, 'POST', () => liveAllowed.current);
          if (saved?.id !== record.id || saved.faOpen !== false) {
            state.failures.push({ number: record.faNumber ?? record.complaintNumber, reason: '无法确认本次结果，请刷新后核对。' });
          } else state.stopped.push(record.id);
        } catch (cause) {
          if (signal.aborted || cause instanceof ApiError && cause.status === 401) return;
          if (writer.isUncertain()) { setInterrupted(cause); return; }
          writer.discard();
          state.failures.push({ number: record.faNumber ?? record.complaintNumber,
            reason: cause instanceof ApiError ? ledgerErrorMessage(cause) : '停用失败，请重试。' });
        }
        state.index++;
      }
      if (!signal.aborted && state.index === records.length) onFinished({ stopped: state.stopped, failures: state.failures });
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const close = () => {
    if (!running.current) requestLeave(() => onClose(progress.current.stopped, writer.isUncertain()), true);
  };
  return <Modal open title="批量停用客诉解析" okText={writer.uncertain ? '核对并重试原请求' : confirming ? '仍要停用' : '确认停用'} cancelText="取消"
    onCancel={close} onOk={() => void stop()} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
    okButtonProps={{ loading: busy, disabled: busy || !allowed }} cancelButtonProps={{ disabled: busy }}>
    <p>停用已选的 {records.length} 条客诉解析？重新开启后恢复原 FA 单和解析记录。</p>
    {confirming && <Alert type="warning" title="已填写分析内容，请再次确认停用" description={affected.map(record => record.faNumber).join('、')} />}
    {writer.uncertain ? <Alert type="warning" showIcon title="有一条停用结果待核对。重试后继续处理其余记录。" /> : null}
    {interrupted ? <LedgerError cause={interrupted} /> : null}
  </Modal>;
}
