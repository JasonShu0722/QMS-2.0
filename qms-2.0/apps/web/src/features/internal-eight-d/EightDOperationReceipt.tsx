import { Alert } from 'antd';
import receiptStyles from './eight-d-receipt.module.css';

export function EightDOperationReceipt({ text }: { text: string }) {
  return <div className={receiptStyles.receipt}><Alert role="status" type="success" showIcon title={text} style={{
    background: 'color-mix(in srgb, var(--qms-success) 9%, var(--qms-surface))',
    borderColor: 'color-mix(in srgb, var(--qms-success) 25%, var(--qms-surface))',
  }} /></div>;
}
