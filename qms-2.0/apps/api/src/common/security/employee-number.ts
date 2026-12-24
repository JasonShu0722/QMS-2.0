export const employeeNumberMask = '******';

export function canReadEmployeeNumber(grants: readonly string[]): boolean {
  return grants.includes('account:users:update');
}

export function projectEmployeeNumber(username: string, canRead: boolean, accountType: 'INTERNAL' | 'SUPPLIER' = 'INTERNAL'): string {
  return accountType === 'SUPPLIER' || canRead ? username : employeeNumberMask;
}
