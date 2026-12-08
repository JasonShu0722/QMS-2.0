import type { TableColumnType } from 'antd';
import { MIN_SELECTION_WIDTH } from './model';

type SelectionState = { label: string; checked: boolean; disabled?: boolean; indeterminate?: boolean; onChange: (checked: boolean) => void };

function SelectionCheckbox({ label, checked, disabled, indeterminate, onChange }: SelectionState) {
  return <label className="qms-ledger__selection-control">
    <input type="checkbox" ref={input => { if (input) input.indeterminate = !!indeterminate; }} aria-label={label} aria-checked={indeterminate ? 'mixed' : checked}
      checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
  </label>;
}

export function ledgerSelectionColumn<Row>({ label, all, row }: {
  label: string;
  all: SelectionState;
  row: (record: Row) => SelectionState;
}) {
  return {
    key: 'select',
    title: <span aria-label={label}><SelectionCheckbox {...all} /></span>,
    onHeaderCell: () => ({ 'aria-label': label }),
    className: 'qms-ledger__selection-cell',
    width: MIN_SELECTION_WIDTH,
    align: 'center',
    fixed: 'left',
    render: (_, record) => <SelectionCheckbox {...row(record)} />,
  } satisfies TableColumnType<Row>;
}
