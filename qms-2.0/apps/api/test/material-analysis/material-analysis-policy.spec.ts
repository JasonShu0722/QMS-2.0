import { describe, expect, it } from '@jest/globals';

const loadPolicy = () => import('../../src/modules/material-analysis/material-analysis-policy.js');

describe('material analysis lifecycle', () => {
  it('moves a pending request to analysis when its engineer starts analysis', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('PENDING', 'START')).toBe('IN_ANALYSIS');
    expect(() => materialAnalysisTransition('PENDING', 'COMPLETE')).toThrow();
  });

  it('assigns active requests without changing progress and retires legacy actions', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('PENDING', 'ASSIGN')).toBe('PENDING');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'ASSIGN')).toBe('IN_ANALYSIS');
    expect(() => materialAnalysisTransition('PENDING', 'CLAIM' as never)).toThrow();
    expect(() => materialAnalysisTransition('PENDING', 'ACCEPT' as never)).toThrow();
  });

  it('keeps in-progress updates active and retains terminal outcomes', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('IN_ANALYSIS', 'UPDATE')).toBe('IN_ANALYSIS');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'COMPLETE')).toBe('COMPLETED');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'TERMINATE')).toBe('TERMINATED');
    expect(materialAnalysisTransition('PENDING', 'REJECT')).toBe('REJECTED');
    expect(materialAnalysisTransition('PENDING', 'WITHDRAW')).toBe('WITHDRAWN');
    expect(() => materialAnalysisTransition('COMPLETED', 'UPDATE')).toThrow();
    expect(materialAnalysisTransition('PENDING', 'SUPPLEMENT')).toBe('PENDING');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'SUPPLEMENT')).toBe('IN_ANALYSIS');
    expect(() => materialAnalysisTransition('COMPLETED', 'SUPPLEMENT')).toThrow();
  });

  it('reopens only terminated requests', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('TERMINATED', 'REOPEN' as never)).toBe('IN_ANALYSIS');
    for (const status of ['PENDING', 'IN_ANALYSIS', 'COMPLETED', 'REJECTED', 'WITHDRAWN'] as const) {
      expect(() => materialAnalysisTransition(status, 'REOPEN' as never)).toThrow();
    }
  });
});
