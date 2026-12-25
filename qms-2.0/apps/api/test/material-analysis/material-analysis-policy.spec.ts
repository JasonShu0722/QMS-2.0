import { describe, expect, it } from '@jest/globals';

const loadPolicy = () => import('../../src/modules/material-analysis/material-analysis-policy.js');

describe('material analysis lifecycle', () => {
  it('moves a pending request to analysis only after acceptance', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('PENDING', 'ACCEPT')).toBe('IN_ANALYSIS');
    expect(() => materialAnalysisTransition('PENDING', 'COMPLETE')).toThrow();
  });

  it('claims a pending request without changing its lifecycle state', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('PENDING', 'CLAIM')).toBe('PENDING');
    expect(() => materialAnalysisTransition('IN_ANALYSIS', 'CLAIM')).toThrow();
  });

  it('keeps in-progress updates active and retains terminal outcomes', async () => {
    const { materialAnalysisTransition } = await loadPolicy();
    expect(materialAnalysisTransition('IN_ANALYSIS', 'UPDATE')).toBe('IN_ANALYSIS');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'COMPLETE')).toBe('COMPLETED');
    expect(materialAnalysisTransition('IN_ANALYSIS', 'TERMINATE')).toBe('TERMINATED');
    expect(materialAnalysisTransition('PENDING', 'REJECT')).toBe('REJECTED');
    expect(materialAnalysisTransition('PENDING', 'WITHDRAW')).toBe('WITHDRAWN');
    expect(() => materialAnalysisTransition('COMPLETED', 'UPDATE')).toThrow();
  });
});
