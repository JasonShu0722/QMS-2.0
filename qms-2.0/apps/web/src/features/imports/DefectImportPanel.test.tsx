import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiRequest } from '../../api/client';
import { DefectImportPanel } from './DefectImportPanel';
import { previewReferences } from './defect-preview';
import { parseDefects } from './defect-import';

vi.mock('../../api/client', async importOriginal => ({...await importOriginal<typeof import('../../api/client')>(), apiRequest:vi.fn(), getSession:async()=>({}), csrfToken:async()=> 'token'}));

it.each(['offline','invalid receipt'])('previews without writes and retries only the interrupted row with its original key (%s)', async reason => {
  const writes: RequestInit[] = [];
  vi.mocked(apiRequest).mockImplementation(async (_path, options) => {
    if (options?.method !== 'POST') return {items:[], total:0};
    writes.push(options);
    if (writes.length === 2) {
      if (reason === 'offline') throw new Error('offline');
      return undefined;
    }
    return {id: 'item-'+writes.length};
  });
  const refresh = vi.fn();
  render(<DefectImportPanel kind="process" organizationId="org" onClose={vi.fn()} onDenied={vi.fn()} onCommitted={refresh} />);
  const row = '2026-12-21 12:30\t一工厂\t001\t002\t1\t描述';
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), {target:{value:['发生时间\t工厂\t成品编码\t追溯码\t不良数量\t不良描述',row,row.replace('002','003')].join('\n')}});
  fireEvent.click(screen.getByRole('button',{name:/预 *览/}));
  const submit = await screen.findByRole('button',{name:'确认导入'});
  expect(writes).toHaveLength(0);
  fireEvent.click(submit);
  fireEvent.click(await screen.findByRole('button',{name:'重试剩余行'}));
  await waitFor(()=>expect(writes).toHaveLength(3));
  expect(writes[1]?.headers).toEqual(writes[2]?.headers);
  expect(writes[1]?.body).toBe(writes[2]?.body);
  expect(writes[0]?.body).not.toEqual(writes[2]?.body);
  expect(await screen.findByText('已新增 2 条')).toBeTruthy();
});

it('resolves an exact SQE username after a page of similar names, without duplicate reads', async () => {
  const queries: string[] = [];
  vi.mocked(apiRequest).mockImplementation(async path => {
    queries.push(path);
    if (path.includes('/material-options')) return { items:[{materialCode:'001'}], total:1 };
    if (path.includes('/reference-options')) return path.includes('page=2')
      ? {items:[{id:'valid',label:'工程师 · sqe'}],total:21}
      : {items:Array.from({length:20}, (_,i)=>({id:'other',label:i+'sqe'})),total:21};
    return {items:[],total:0};
  });
  const rows = parseDefects('incoming',[['物料编码','责任 SQE 用户名'], ['001','sqe'],['001','sqe']], 'org');
  await previewReferences(rows,new AbortController().signal);
  expect(rows[1]?.body).toMatchObject({responsibleSqeId:'valid'});
  expect(queries.filter(path=>path.includes('/reference-options'))).toHaveLength(2);
  expect(queries.every(path=>path.includes('organizationId=org'))).toBe(true);
});
