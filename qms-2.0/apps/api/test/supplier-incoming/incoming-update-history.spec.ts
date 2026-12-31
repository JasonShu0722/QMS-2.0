import { describe, expect, it } from '@jest/globals';
import { defectUpdates, inspectionUpdates } from '../../src/modules/supplier-incoming/incoming-update-history.js';

const time = new Date('2026-12-29T02:24:31Z');
const actors = new Map([['one', '登记员'], ['sqe', '赵工']]);
const files = new Map([['new', { originalName: '新证据.png', downloadable: true }], ['old', { originalName: '旧证据.jpg', downloadable: true }]]);
const revisions = [
  { version: 2, actorId: 'one', createdAt: time, snapshot: { status: 'SUBMITTED', incomingBatch: '批次乙', responsibleSqeId: 'sqe', evidenceFileIds: ['new'], syncDirection: 'FROM', syncNumbers: ['MA-123'] } },
  { version: 1, actorId: 'one', createdAt: time, snapshot: { status: 'DRAFT', incomingBatch: '批次甲', responsibleSqeId: 'unknown', evidenceFileIds: ['old'], source: { snapshot: { confidential: 'never-show' } } } },
];

describe('来料更新记录', () => {
  it('groups version changes with file additions and removals and only exposes currently linked, permitted files', () => {
    const records = defectUpdates(revisions, actors, files, ['new'], ['MA-123']);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ actorName: '登记员', occurredAt: time.toISOString(), syncNumbers: ['MA-123'],
      attachments: [{ name: '新证据.png', added: true, fileId: 'new' }, { name: '旧证据.jpg', added: false }] });
    expect(records[0].content).toContain('来料批次：批次甲 → 批次乙');
    expect(records[0].content).toContain('状态：草稿 → 已提交');
    expect(records[0].content).toContain('责任 SQE：姓名未记录 → 赵工');
    expect(records[1].attachments?.[0].fileId).toBeUndefined();
    expect(JSON.stringify(records)).not.toMatch(/never-show|unknown|SUBMITTED|DRAFT/);
  });
  it('hides inaccessible references and avoids inferring changes over gaps', () => {
    const [record] = defectUpdates(revisions.slice(0, 1), new Map(), new Map(), [], []);
    expect(JSON.stringify(record)).not.toMatch(/MA-123|批次甲|new|sqe|→/);
    expect(record.actorName).toBeNull();
  });
  it('keeps unavailable evidence names without publishing IDs or values outside the field list', () => {
    const [record] = defectUpdates([{ ...revisions[1], snapshot: {
      severity: 'EXTERNAL_SEVERITY', materialCode: 'DC-77', evidenceFileIds: ['masked', 'removed'],
      rawAudit: 'SECRET', syncDirection: 'TO', syncNumbers: ['MA-1', 'MA-2'],
    } }], actors, new Map([['masked', { originalName: '复核照片.jpg', downloadable: false }]]), ['masked'], ['MA-2']);
    expect(record.attachments).toEqual([{ name: '复核照片.jpg', added: true }, { name: '文件名未记录', added: true }]);
    expect(record.syncNumbers).toEqual(['MA-2']);
    expect(record.content).toContain('DC-77');
    expect(JSON.stringify(record)).not.toMatch(/EXTERNAL_SEVERITY|SECRET|masked|removed|MA-1/);
  });
  it('uses the saved before and after values for a correction, preserving the old audit event without invented details', () => {
    const events = [
      { id: '3', action: 'SUPPLIER_INCOMING_CORRECTED', createdAt: time, actor: { fullName: '陈工' }, metadata: { resourceVersion: 3 } },
      { id: '2', action: 'SUPPLIER_INCOMING_COMPLETED', createdAt: time, actor: null, metadata: { resourceVersion: 2 } },
    ];
    const records = inspectionUpdates(events, [{ version: 3, snapshot: { previousConclusion: 'PASS', conclusion: 'NG', previousStatus: 'COMPLETED', status: 'CORRECTED', correctionReason: '重测异常' } }], new Map(), []);
    expect(records[0].content).toContain('检验结论：合格 → 不合格');
    expect(records[0].content).toContain('状态：已完成 → 已更正');
    expect(records[0].content).toContain('重测异常');
    expect(records[1].summary).toBe('完成来料检验');
    expect(records[1].content).not.toContain('合格');
  });
});
