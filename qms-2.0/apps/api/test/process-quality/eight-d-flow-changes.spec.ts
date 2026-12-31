import { describe, expect, it } from '@jest/globals';
import { deadlineChange, flowChanges, projectFlowChanges } from '../../src/modules/process-quality/eight-d-flow-changes.js';
import { normalizeProcessEightDDocument as document } from '../../src/modules/process-quality/process-eight-d-document.js';

const before = document({ description: '划伤', containment: [{ id: 'r1', quantity: 0 }, { id: 'r2', quantity: 10 }] });
const after = document({ description: '裂纹', containment: [{ id: 'r2', quantity: 12 }, { id: 'r1', quantity: 0 }] });
before.analysisFileIds = ['old'];
after.analysisFileIds = ['new'];
const changes = flowChanges({ document: before, analysisCompletedAt: new Date() }, { document: after, analysisCompletedAt: null });
describe('8D 流程日志', () => {
  it('records text, stable row changes, automatic analysis reset and evidence together without technical keys', () => {
    expect(changes.details).toEqual(expect.arrayContaining(['问题描述：划伤 → 裂纹', '围堵措施第 1 项 · 数量：10 → 12', '分析状态：已完成 → 未完成']));
    expect(changes.details.join('')).not.toMatch(/r1|r2|0 → 0/);
    expect(changes.added).toEqual(['new']);
    expect(changes.removed).toEqual(['old']);
    expect(flowChanges({ document: before }, { document: before })).toEqual({ details: [], added: [], removed: [] });
  });
  it.each([
    ['', 'PENDING', '待确认 → 待处理'], ['PENDING', 'COMPLETED', '待处理 → 已完成'],
    ['PENDING', 'NOT_APPLICABLE', '待处理 → 不适用'], ['LEGACY_STATE', 'PENDING', '历史状态未识别 → 待处理'],
  ])('renders D7 standardization status from %s to %s in business terms', (from, to, label) => {
    const state = (status: string) => ({ document: document({ standardization: [{ id: 'row', key: 'standard', status }] }) });
    expect(flowChanges(state(from), state(to)).details).toEqual(['标准化第 1 项 · 状态：' + label]);
  });
  it('preserves readable deadlines and team changes without exposing accounts or technical fields', () => {
    expect(deadlineChange('分析期限', new Date('2099-12-09T15:59:59.999Z'), new Date('2099-12-10T15:59:59.999Z')))
      .toMatch(/分析期限：2099-12-09.* → 2099-12-10/);
    const draft = document({ team: [{ id: 'internal-row-id', name: '陈工', department: '质量部', responsibility: '复核' }] });
    const diff = flowChanges({ document: before, collaboratorNames: ['张工'] }, { document: draft, collaboratorNames: ['陈工'] });
    expect(diff.details).toContain('协作者：张工 → 陈工');
    expect(diff.details).toContain('团队第 1 项 · 姓名：未填写 → 陈工');
    expect(diff.details.join('')).not.toMatch(/internal-row-id|assignmentId|userId/);
  });
  it('resolves only currently referenced readable evidence for preview', () => {
    const evidence = new Map([['new', { originalName: '新图.png', downloadable: true, resourceType: 'process-eight-d' }],
      ['old', { originalName: '旧图.png', downloadable: true, resourceType: 'process-eight-d' }]]);
    expect(projectFlowChanges(changes, evidence, ['new']).attachments).toEqual([
      { added: true, name: '新图.png', fileId: 'new', resourceType: 'process-eight-d' }, { added: false, name: '旧图.png' }]);
    expect(JSON.stringify(projectFlowChanges(changes, evidence, []))).not.toContain('new');
    evidence.get('new')!.downloadable = false;
    expect(JSON.stringify(projectFlowChanges(changes, evidence, ['new']))).not.toContain('new');
    expect(JSON.stringify(projectFlowChanges(changes, new Map(), ['new']))).not.toMatch(/新图|旧图|old|new/);
  });
});
