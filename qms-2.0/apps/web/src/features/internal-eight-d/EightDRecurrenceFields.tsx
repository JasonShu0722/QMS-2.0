import { Input, Radio, Space } from 'antd';
import type { components } from '@qms/contracts';

export type EightDRecurrence = components['schemas']['ProcessEightDSourceConfirmationDto']['recurrence'];

type Props = {
  value?: EightDRecurrence;
  reason: string;
  disabled: boolean;
  onChange: (value: EightDRecurrence) => void;
  onReasonChange: (reason: string) => void;
};

export function EightDRecurrenceFields({ value, reason, disabled, onChange, onReasonChange }: Props) {
  return <Space orientation="vertical">
    <Radio.Group aria-label="整单复发判定" disabled={disabled} value={value} onChange={event => onChange(event.target.value)}>
      <Radio value="RECURRENCE">复发</Radio><Radio value="NOT_RECURRENCE">非复发</Radio>
    </Radio.Group>
    <Input aria-label="判定说明" placeholder="判定说明（可空）" maxLength={2000} disabled={disabled} value={reason} onChange={event => onReasonChange(event.target.value)} />
  </Space>;
}
