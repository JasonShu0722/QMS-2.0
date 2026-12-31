import { complaintFailureAnalysisNumber, customerLedgerHistoryContent, customerLedgerHistoryContents, customerFailureMaterialManufacturer } from '../../src/modules/customer-quality/customer-failure-analysis.js';

describe('customer failure analysis projection', () => {
  it('keeps prior manufacturer maintenance when omitted and stores explicit clears', () => {
    expect(customerFailureMaterialManufacturer({}, {})).toEqual({});
    expect(customerFailureMaterialManufacturer({}, { manufacturer: '原厂甲' })).toEqual({ manufacturer: '原厂甲' });
    expect(customerFailureMaterialManufacturer({ manufacturer: ' 原厂乙 ' }, {})).toEqual({ manufacturer: '原厂乙' });
    expect(customerFailureMaterialManufacturer({ manufacturer: null }, { manufacturer: '原厂甲' })).toEqual({ manufacturer: null });
    expect(customerFailureMaterialManufacturer({ manufacturer: ' ' }, {})).toEqual({ manufacturer: null });
  });
  it('retains the original year and sequence and ignores old internal numbers', () => {
    expect(complaintFailureAnalysisNumber('ZX-RMA-20260037')).toBe('ZX-FA-20260037');
    expect(complaintFailureAnalysisNumber('CQ-123')).toBeNull();
  });

  it('turns historical JSON into readable changes without exposing identifiers', () => {
    expect(customerLedgerHistoryContent('PROGRESS_RECORDED', JSON.stringify({
      operation: 'ANALYSIS', materialCode: 'P-001', analysisUserId: '4b9b9d44-9345-4473-a1ed-254b9ee2111a',
    }))).toBe('更新客诉解析 · 失效料号：P-001');
  });

  it('describes FA opening and closing with the retained number', () => {
    expect(customerLedgerHistoryContent('PROGRESS_RECORDED', JSON.stringify({ operation: 'FA_CLOSED', faNumber: 'ZX-FA-20260037' })))
      .toBe('关闭客诉解析 · ZX-FA-20260037');
  });

  it('describes allowlisted registration changes and ignores unchanged fields and internal identifiers', () => {
    expect(customerLedgerHistoryContent('PROGRESS_RECORDED', JSON.stringify({ operation: 'UPDATE',
      changedFields: ['customerName', 'complaintType', 'quantity', 'barcode', 'qualityEngineerId', 'projectCode'],
      previous: { customerName: '原客户', complaintType: 'ZERO_KM', quantity: 1, barcode: 'B-1', projectCode: 'P-1' },
      next: { customerName: '新客户', complaintType: 'AFTER_SALES', quantity: 2, barcode: null, projectCode: 'P-1' },
      qualityEngineerId: '4b9b9d44-9345-4473-a1ed-254b9ee2111a',
    }))).toBe('更新客诉登记 · 客户名称：原客户 → 新客户 · 客诉类型：零公里 → 售后 · 故障件数：1 → 2 · 产品追溯码：B-1 → 空白');
  });

  it('describes which registration fields were updated when the new values were not recorded', () => {
    expect(customerLedgerHistoryContent('PROGRESS_RECORDED', JSON.stringify({ operation: 'SUPPLEMENT',
      changedFields: ['occurredOn', 'vin', 'defectDescription', 'untrusted'],
      previous: { occurredOn: '2026-12-01', vin: '4b9b9d44-9345-4473-a1ed-254b9ee2111a', defectDescription: '[{"raw":true}]' },
    }))).toBe('补充客诉登记 · 发生日期（原值：2026-12-01） · 车辆VIN · 详细故障描述');
  });

  it('redacts inaccessible analysis numbers in both serialized notes and readable history', () => {
    const raw = JSON.stringify({ operation: 'MATERIAL_SYNC', analysisNumber: 'PRIVATE', synced: ['VISIBLE', 'PRIVATE'], analysisNotes: '已确认' });
    const history = [raw, ...[raw.slice(0, 30), raw.slice(30)].map((chunk, i) => JSON.stringify({ changeId: 'group', part: i + 1, parts: 2, chunk }))]
      .map(note => ({ eventType: 'PROGRESS_RECORDED', note }));
    const contents = customerLedgerHistoryContents(history, new Set(['VISIBLE']));
    expect(contents.map(row => row.content)).toEqual([expect.stringContaining('同步至 VISIBLE'), expect.stringContaining('同步至 VISIBLE'), '']);
    expect(JSON.stringify(contents)).not.toContain('PRIVATE');
  });

  it('reassembles stored parts into one bounded summary and preserves the raw event positions', () => {
    const raw = JSON.stringify({ operation: 'UPDATE', changedFields: ['defectDescription'], previous: { defectDescription: '旧' }, next: { defectDescription: '新'.repeat(4200) } });
    const chunks = [raw.slice(0, 4000), raw.slice(4000)];
    const history = chunks.map((chunk, index) => ({ eventType: 'PROGRESS_RECORDED', note: JSON.stringify({ changeId: 'chunked-history', part: index + 1, parts: chunks.length, chunk }) }));
    const contents = customerLedgerHistoryContents(history).map(row => row.content);
    expect(contents).toHaveLength(2);
    expect(contents[0]).toMatch(/^更新客诉登记 · 详细故障描述：旧 → 新+…$/);
    expect(contents[0]!.length).toBeLessThan(160);
    expect(contents[1]).toBe('');
    expect(customerLedgerHistoryContents(history.slice(1)).map(row => row.content)).toEqual(['更新客诉']);
  });
});
