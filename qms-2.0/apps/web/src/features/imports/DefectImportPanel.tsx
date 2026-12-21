import type { components } from '@qms/contracts';
import { Alert, Button, Checkbox, Input, Modal, Space, Table } from 'antd';
import { useRef, useState } from 'react';
import { ApiError, safeAccountError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { denied, useProcessWrite } from '../process-quality/process-ledger';
import { defectHeaders, defectNotes, parseDefects, type DefectRow, type Kind } from './defect-import';
import { paths, previewReferences } from './defect-preview';
import { LedgerTemplate } from './LedgerTemplate';
import { parseTsv } from './ledger-sheet';
import { readXlsxFile } from './read-xlsx';

export function DefectImportPanel({ kind, organizationId, onClose, onCommitted, onDenied }: {
  kind: Kind; organizationId?: string; onClose: () => void; onCommitted: () => void; onDenied: (cause: unknown) => void;
}) {
  const name = kind === 'process' ? '制程不良' : '来料不良';
  const [text,setText] = useState('');
  const [file,setFile] = useState<File>();
  const [rows,setRows] = useState<DefectRow[]>([]);
  const [accepted,setAccepted] = useState(false);
  const [error,setError] = useState('');
  const [saved,setSaved] = useState(0);
  const [busy,setBusy] = useState(false);
  const running = useRef(false);
  const writer = useProcessWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const complete = rows.length > 0 && saved === rows.length;
  const locked = busy || saved > 0 || writer.uncertain;
  const duplicates = rows.some(row => row.duplicate);
  useNavigationBusy(busy);
  useUnsavedChanges(!complete && (!!text || !!file));
  function reset() { setRows([]); setAccepted(false); setError(''); }
  async function run(commit: boolean) {
    if (running.current || complete || (commit && duplicates && !accepted)) return;
    running.current = true; setBusy(true); setError('');
    const signal = writer.signal();
    let next = saved;
    try {
      if (!commit) {
        reset();
        const sheet = file ? await readXlsxFile(file, {mode:'master-data'}) : parseTsv(text);
        const preview = await previewReferences(parseDefects(kind, sheet, organizationId), signal);
        if (!signal.aborted) setRows(preview);
        return;
      }
      for (; next < rows.length; next++) {
        const row = rows[next]!;
        await writer.write<components['schemas']['ProcessDefectDto'] | components['schemas']['IncomingDefectDto']>(paths[kind], row.body, 'POST',
          receipt => typeof receipt?.id === 'string' && !!receipt.id && (kind === 'process' || ('status' in receipt && receipt.status === 'DRAFT')));
        setSaved(next + 1);
      }
    } catch (cause) {
      if (signal.aborted) return;
      if (denied(cause)) { if (!commit) onDenied(cause); return; }
      const message = cause instanceof ApiError ? safeAccountError(cause) : !commit && cause instanceof Error ? cause.message : '保存结果未确认，请重试剩余行。';
      setError((commit ? '第 ' + rows[next]!.line + ' 行，' : '') + message);
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  function close() {
    if (!busy) requestLeave(() => { if (saved || writer.uncertain) onCommitted(); onClose(); }, true);
  }
  return <Modal open title={name + ' · 粘贴 / Excel 导入'} width={1024} onCancel={close} keyboard={!busy} closable={!busy} mask={{closable:!busy}}
    footer={<Space wrap><Button disabled={busy} onClick={close}>关闭导入窗口</Button>
      {!complete && (rows.length ? <Button type="primary" loading={busy} disabled={duplicates && !accepted} onClick={() => void run(true)}>
        {writer.uncertain || saved ? '重试剩余行' : kind === 'incoming' ? '确认导入为草稿' : '确认导入'}</Button>
        : <Button type="primary" loading={busy} disabled={!text.trim() && !file} onClick={() => void run(false)}>预览</Button>)}
    </Space>}>
    <Space orientation="vertical" style={{width:'100%'}}>
      <Space wrap><LedgerTemplate name={name} headers={defectHeaders[kind]} notes={defectNotes[kind]} />每次最多 100 条，首行为中文表头</Space>
      <details><summary>填写说明与选项</summary>{defectNotes[kind].map(note => <p key={note}>{note}</p>)}</details>
      {!complete && <><Input.TextArea disabled={locked} aria-label="中文 TSV 粘贴" rows={3} placeholder="从 Excel 复制含表头的数据，粘贴到这里" value={text}
        onChange={e => { setFile(undefined); setText(e.target.value); reset(); }} />
        <label>选择 Excel 文件 <input type="file" accept=".xlsx" disabled={locked} style={{maxWidth:'100%'}} onChange={e=>{
          const input = e.target.files?.[0]; e.target.value = ''; if (input) { setFile(input); setText(''); reset(); }
        }} /></label>{file && <span>{file.name}</span>}</>}
      {error && <Alert type="error" showIcon title={error} />}
      {rows.length > 0 && <>
        {complete ? <Alert type="success" title={(kind === 'incoming' ? '已保存草稿 ' : '已新增 ') + saved + ' 条'} /> : <span>共 {rows.length} 条，已保存 {saved} 条</span>}
        {duplicates && !complete && <Checkbox checked={accepted} disabled={locked} onChange={e=>setAccepted(e.target.checked)}>已核对疑似重复项，仍按新增导入</Checkbox>}
        <Table rowKey="line" size="small" pagination={false} scroll={{x:'max-content',y:300}} dataSource={rows} columns={[
          {title:'行号',dataIndex:'line',width:65},
          {title:'状态',width:110,render:(_,row,index)=>index < saved ? '已保存' : row.duplicate ? '疑似重复' : '待新增'},
          ...defectHeaders[kind].filter(h=>rows.some(r=>r.values[h])).map(h=>({title:h,key:h,width:160,render:(_:unknown,r:DefectRow)=><div style={{maxWidth:240,overflowWrap:'anywhere'}}>{r.values[h]}</div>})),
        ]} />
      </>}
    </Space>
  </Modal>;
}
