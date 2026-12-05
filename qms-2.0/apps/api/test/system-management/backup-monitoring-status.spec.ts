import { evaluateBackupMonitoring, type BackupMonitoringEvidence } from '../../src/modules/system-management/backup-monitoring-status.js';

const published = { planDate: '2026-12-05', snapshot: 'snapshot-today', versionId: 'version-today', publishedAt: '2026-12-04T19:02:00Z' };
const previous = { planDate: '2026-12-04', snapshot: 'snapshot-yesterday', versionId: 'version-yesterday', publishedAt: '2026-12-03T19:02:00Z' };
const now = new Date('2026-12-04T19:30:00Z');
const sampledAt = '2026-12-04T19:25:00Z';
const standby = { sampledAt, check: { snapshot: published.snapshot, versionId: published.versionId, checkedAt: sampledAt, result: 'VERIFIED' as const } };
const primary = { sampledAt, published };

function evaluate(evidence: BackupMonitoringEvidence = { primary, standby }, at = now) {
  return evaluateBackupMonitoring(evidence, at);
}

describe('backup monitoring evidence', () => {
  it.each([
    ['2026-12-04T18:59:59Z', '2026-12-04'],
    ['2026-12-04T19:00:00Z', '2026-12-05'],
    ['2026-12-31T18:59:59Z', '2026-12-31'],
    ['2026-12-31T19:00:00Z', '2027-01-01'],
  ])('assigns %s to its Beijing backup day', (instant, planDate) => {
    expect(evaluate({}, new Date(instant)).planDate).toBe(planDate);
  });

  it('requires the freshly verified exact version and proof after publication', () => {
    expect(evaluate()).toMatchObject({ primary: 'PUBLISHED', standby: 'SYNCED', complete: true });
    expect(evaluate({ primary, standby: { ...standby, check: { ...standby.check, versionId: 'different' } } })).toMatchObject({ standby: 'BEHIND', complete: false });
    expect(evaluate({ primary, standby: { ...standby, check: { ...standby.check, checkedAt: '2026-12-04T19:01:00Z' } } })).toMatchObject({ standby: 'WAITING', complete: false });
  });

  it('does not credit today for a successful check of yesterday', () => {
    expect(evaluate({ primary, standby: { ...standby, check: { ...standby.check, snapshot: previous.snapshot, versionId: previous.versionId } } })).toMatchObject({ primary: 'PUBLISHED', standby: 'BEHIND', complete: false });
    expect(evaluate({ primary: { ...primary, published: previous }, standby })).toMatchObject({ primary: 'WAITING', standby: 'WAITING', complete: false });
  });

  it.each(['2026-12-04T18:54:59Z', '2026-12-04T19:30:01Z', 'invalid'])(
    'reports unknown for stale, future or invalid evidence (%s)', badTime => {
      expect(evaluate({ primary: { ...primary, sampledAt: badTime }, standby })).toMatchObject({ primary: 'UNKNOWN', standby: 'WAITING', complete: false });
      expect(evaluate({ primary, standby: { ...standby, sampledAt: badTime } })).toMatchObject({ primary: 'PUBLISHED', standby: 'UNKNOWN', complete: false });
    },
  );

  it('distinguishes running, late, and unknown input at the deadline', () => {
    const attempt = { planDate: published.planDate, state: 'RUNNING' as const };
    expect(evaluate({ primary: { sampledAt, attempt }, standby })).toMatchObject({ primary: 'RUNNING', deadlinePassed: false });
    const deadline = new Date('2026-12-04T21:15:00Z');
    expect(evaluate({ primary: { sampledAt: deadline.toISOString(), attempt } }, deadline)).toMatchObject({ primary: 'RUNNING', deadlinePassed: true, complete: false });
    expect(evaluate({ primary: { sampledAt: deadline.toISOString() } }, deadline)).toMatchObject({ primary: 'OVERDUE', deadlinePassed: true, complete: false });
    expect(evaluate({}, deadline)).toMatchObject({ primary: 'UNKNOWN', deadlinePassed: true });
  });

  it('keeps a failed original attempt visible after successful manual completion', () => {
    const attempt = { planDate: published.planDate, state: 'FAILED' as const };
    expect(evaluate({ primary: { sampledAt, attempt }, standby })).toMatchObject({ primary: 'FAILED', complete: false });
    expect(evaluate({ primary: { ...primary, attempt }, standby })).toMatchObject({ primary: 'PUBLISHED', attemptState: 'FAILED', complete: true });
  });

  it('does not report a failed cache check or impossible event timestamps as successful', () => {
    expect(evaluate({ primary, standby: { ...standby, check: { ...standby.check, result: 'FAILED' } } })).toMatchObject({ standby: 'FAILED', complete: false });
    expect(evaluate({ primary, standby: { ...standby, check: { ...standby.check, checkedAt: '2026-12-04T19:26:00Z' } } })).toMatchObject({ standby: 'UNKNOWN', complete: false });
    expect(evaluate({ primary: { ...primary, published: { ...published, publishedAt: '2026-12-04T18:59:59Z' } }, standby })).toMatchObject({ primary: 'UNKNOWN', complete: false });
  });

  it('checks standby availability and pull failure independently of the primary publication', () => {
    const waiting = { ...primary, published: undefined };
    expect(evaluate({ primary: waiting }).standby).toBe('UNKNOWN');
    expect(evaluate({ primary: waiting, standby: { sampledAt, pullFailed: true } }).standby).toBe('FAILED');
    expect(evaluate({ primary, standby: { ...standby, pullFailed: true } })).toMatchObject({ standby: 'FAILED', complete: false });
  });
});
