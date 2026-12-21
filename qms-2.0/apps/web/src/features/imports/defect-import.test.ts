import { describe, expect, it } from 'vitest';
import { parseTsv, templateBytes } from './ledger-sheet';
import { defectHeaders, parseDefects } from './defect-import';
import { readXlsxFile } from './read-xlsx';
import { ledgerFields, parseLedgerSheet } from '../customer-quality/customer-ledger-import';

const process = '发生时间\t工厂\t成品编码\t追溯码\t不良数量\t不良描述';
const sample = '2026-12-21 12:30\t一工厂\t001\t002\t1\t"测试\n描述"';
describe('台账模板与批量登记', () => {
  it('preserves literal codes, source rows, multiline TSV and flags duplicate traces', () => {
    const rows = parseDefects('process', parseTsv([process, '', sample, sample].join('\n')), 'org');
    expect(rows[0]).toMatchObject({ line: 3, body: { factoryCode: 'FACTORY_1', traceCode: '002', productCode: '001', description: '测试\n描述', defectQuantity: 1, organizationId: 'org' } });
    expect(rows[1]?.duplicate).toBe(true);
  });
  it('rejects invalid dates, quantities, formulas, wrong templates, overflow and extra data', () => {
    for (const changed of [sample.replace('12-21','02-30'), sample.replace('\t1\t','\t0\t')]) {
      expect(() => parseDefects('process', parseTsv(process+'\n'+changed))).toThrow(/第 2 行/);
    }
    for (const rows of [[['物料编码'], [{formula: '1'}]], [['物料编码'], ['001','2']], [['物料编码','物料编码'], ['001']], [['客户'], ['A']], [['物料编码'], ...Array(101).fill(['001'])]]) {
      expect(() => parseDefects('incoming', rows)).toThrow();
    }
  });
  it('uses incoming draft fields only', () => {
    expect(parseDefects('incoming', [['物料编码','到料分类','来料批次','实际不良数量'],['01','新品','0001',3]])[0]?.body)
      .toMatchObject({materialCode:'01',arrivalCategory:'NEW_PRODUCT',incomingBatch:'0001',defectQuantity:3});
  });
  it.each(['process','incoming','customer'] as const)('round trips %s using the real reader', async kind => {
    const headers = kind === 'customer' ? ledgerFields.map(([,label])=>label) : defectHeaders[kind];
    const bytes = await templateBytes('导入', headers, ['说明']);
    const sheet = await readXlsxFile({name:'test.xlsx',size:bytes.byteLength,arrayBuffer:async()=>new Uint8Array(bytes).buffer} as File);
    expect(sheet).toEqual([headers]);
    if (kind === 'customer') expect(parseLedgerSheet([...sheet,['001']])[0]?.fields).toMatchObject({customerName:'001'});
  });
});
