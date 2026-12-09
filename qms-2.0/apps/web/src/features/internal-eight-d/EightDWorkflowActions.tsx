import { Button, Dropdown, Space } from 'antd';
import type { ReactNode } from 'react';
import { useEightDText } from '../process-eight-d/eight-d';

type Action = { key: string; label: string; disabled: boolean; onClick: () => void };

export function EightDWorkflowActions({ primary, save, more }: { primary?: Action; save: ReactNode; more: Action[] }) {
  const text = useEightDText();
  if (!primary && !save && !more.length) return null;
  return <Space wrap role="group" aria-label={text('办理操作', 'Workflow actions')}>
    {primary && <Button type="primary" disabled={primary.disabled} onClick={primary.onClick}>{primary.label}</Button>}
    {save}
    {more.length > 0 && <Dropdown trigger={['click']} placement="bottomRight" autoFocus menu={{ items: more }}>
      <Button aria-haspopup="menu" autoInsertSpace={false}>{text('更多', 'More')}</Button>
    </Dropdown>}
  </Space>;
}
