import { incomingCalendarDate } from './supplier-incoming.rules.js';

export const INCOMING_AUTO_ISSUE = 'SUPPLIER_INCOMING_AUTO_ISSUE';

export function incomingAutoIssueKey(id: string, version: number) {
  return `supplier-incoming:auto-issue:${id}:${version}`;
}

export function qualifiesForAutomaticIssue(fact: {
  status: string; arrivalCategory: string | null; severity: string | null;
  disposition: string; problemId: string | null; legacyProblemId: string | null;
}) {
  return fact.status === 'SUBMITTED' && fact.arrivalCategory === 'MASS_PRODUCTION'
    && (fact.severity === 'MEDIUM' || fact.severity === 'HIGH') && fact.disposition !== 'CLOSED'
    && !fact.problemId && !fact.legacyProblemId;
}

export function incomingAnalysisDueAt(value: string) {
  return new Date(`${incomingCalendarDate(value)}T23:59:59.999+08:00`);
}
export const INCOMING_ISSUE_PERMISSION = 'supplier-incoming:defects:issue';
