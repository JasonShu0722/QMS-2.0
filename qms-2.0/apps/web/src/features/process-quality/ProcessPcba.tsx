import { Button, Popover } from 'antd';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import type { Defect } from './process-ledger';
import './process-material-entry.css';

export function initialPcba(record: Defect) {
  return record.operationSector === 'PCBA' || record.operationSector === '装配' ? record.traceCode : null;
}

export function pcbaWarning(record: Defect, value?: string | null) {
  const trace = initialPcba(record);
  if (!trace || !value?.trim()) return;
  if (record.operationSector === 'PCBA' && trace !== value.trim()) return 'PCBA 编号与制程追溯码不一致，请核对。';
  if (record.operationSector === '装配' && trace === value.trim()) return '当前带入的是装配追溯码，请修改为实际 PCBA 编号。若编号无误，可直接确认。';
}

export function ProcessPcbaWarning({ record, value, confirmed, label, onConfirm }: {
  record: Defect; value?: string | null; confirmed?: boolean; label: string; onConfirm?: () => void;
}) {
  const message = !confirmed && pcbaWarning(record, value);
  if (!message) return null;
  return <PcbaCheck message={message} label={label} onConfirm={onConfirm} />;
}

export function PcbaCheck({ message, label, onConfirm }: { message: string; label?: string; onConfirm?: () => void }) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen} trigger={['hover', 'click']} mouseEnterDelay={0}
    mouseLeaveDelay={0.3} getPopupContainer={trigger => trigger.parentElement!}
    content={<div className="process-pcba-check">
      <span>{message}</span>
      {onConfirm && <Button size="small" onClick={onConfirm} onBlur={() => setOpen(false)}>核对无误</Button>}
    </div>}>
    <Button size="small" type="text" aria-label={label ? '核对 PCBA 编号 ' + label : '核对 PCBA 编号'} icon={<CircleAlert size={16} />}
      onClick={() => setOpen(true)} onFocus={event => { if (event.target.matches(':focus-visible')) setOpen(true); }}
      onBlur={event => { if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setOpen(false); }} />
  </Popover>;
}
