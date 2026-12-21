import { Button } from 'antd';
import { useState } from 'react';
import { templateBytes } from './ledger-sheet';

export function LedgerTemplate({ name, headers, notes }: { name: string; headers: readonly string[]; notes: string[] }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function download() {
    setBusy(true); setFailed(false);
    try {
      const bytes = await templateBytes(name, headers, notes);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      link.download = name + '导入模板.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <><Button onClick={() => void download()} loading={busy}>下载模板</Button>{failed && <span role="alert">下载失败，请重试</span>}</>;
}
