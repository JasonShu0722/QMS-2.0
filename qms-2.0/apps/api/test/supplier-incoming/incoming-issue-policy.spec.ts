import { incomingAnalysisDueAt, qualifiesForAutomaticIssue } from '../../src/modules/supplier-incoming/incoming-issue-policy.js';

describe('incoming issue policy', () => {
  const fact = {
    status: 'SUBMITTED', arrivalCategory: 'MASS_PRODUCTION', severity: 'HIGH', disposition: 'OPEN',
    problemId: null, legacyProblemId: null,
  };

  it.each(['MEDIUM', 'HIGH'])('automatically considers mass production at %s', severity => {
    expect(qualifiesForAutomaticIssue({ ...fact, severity })).toBe(true);
  });

  it.each([
    { severity: 'LOW' }, { severity: 'CRITICAL' }, { arrivalCategory: 'NEW_PRODUCT' },
    { status: 'DRAFT' }, { disposition: 'CLOSED' }, { problemId: 'existing' }, { legacyProblemId: 'legacy' },
  ])('excludes %j from automatic initiation', change => {
    expect(qualifiesForAutomaticIssue({ ...fact, ...change })).toBe(false);
  });

  it('assigns the end of the Beijing calendar day and rejects invalid dates', () => {
    expect(incomingAnalysisDueAt('2026-12-07').toISOString()).toBe('2026-12-07T15:59:59.999Z');
    expect(() => incomingAnalysisDueAt('2026-02-30')).toThrow();
  });
});
