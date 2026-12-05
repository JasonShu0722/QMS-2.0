import { backupMonitoringActions, parseBackupEvidence } from '../../src/modules/system-management/backup-monitoring-evidence.js';

const snapshot = 'qms-postgres-20261204T190000Z-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg';
const publication = { planDate: '2026-12-05', snapshot, versionId: 'example_version', publishedAt: '2026-12-04T19:02:00Z' };
const report = { schemaVersion: 1, role: 'primary', sampledAt: '2026-12-04T19:20:00Z', published: publication };

describe('backup monitoring evidence boundary', () => {
  it('rejects cross-role, malformed or secret-bearing reports', () => {
    expect(parseBackupEvidence('primary', report)).toMatchObject({ published: publication });
    expect(() => parseBackupEvidence('standby', report)).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, password: 'anything' })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, published: { ...publication, versionId: 'null' } })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, published: { ...publication, versionId: 'version\n' } })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, published: { ...publication, snapshot: `${snapshot}\n` } })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, published: { ...publication, planDate: '2026-02-30' } })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, sampledAt: '2026-02-30T19:20:00Z' })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, published: { ...publication, planDate: '2026-12-04' } })).toThrow();
    expect(() => parseBackupEvidence('primary', { ...report, observedFromPlanDate: '2026-12-06' })).toThrow();
    expect(() => parseBackupEvidence('standby', { schemaVersion: 1, role: 'standby', sampledAt: report.sampledAt,
      check: { snapshot, versionId: publication.versionId, checkedAt: '2026-12-04T18:59:59Z', result: 'VERIFIED' } })).toThrow();
  });

  it('disallows command text and binds recovery to an explicit exact pending snapshot', () => {
    const evidence = parseBackupEvidence('primary', { ...report, published: undefined,
      attempt: { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get', snapshot } });
    expect(backupMonitoringActions('FAILED', 'WAITING', evidence.attempt)).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'VERIFY_PENDING', host: 'PRIMARY', command: `sudo /usr/local/sbin/qms-backup-recovery reverify-publish ${snapshot}` }),
    ]));
    expect(backupMonitoringActions('FAILED', 'WAITING', { ...evidence.attempt!, stage: 'publish' })).toEqual([
      expect.objectContaining({ code: 'PUBLISH', host: 'PRIMARY', command: `sudo /usr/local/sbin/qms-backup-recovery publish-only ${snapshot}` }),
    ]);
    expect(backupMonitoringActions('FAILED', 'WAITING', { ...evidence.attempt!, snapshot: '$(not-an-argument)' })).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'VERIFY_PENDING' })]));
    expect(backupMonitoringActions('PUBLISHED', 'BEHIND', undefined, snapshot)).toEqual([
      expect.objectContaining({ code: 'PULL', host: 'STANDBY', expected: `qms_standby_backup_sync=PASS snapshot=${snapshot}` }),
    ]);
    expect(backupMonitoringActions('UNKNOWN', 'UNKNOWN')).toEqual([]);
  });
});
