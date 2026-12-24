import { Injectable, Module } from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { employeeNumberMask, projectEmployeeNumber } from '../../common/security/employee-number.js';

const lifecycleUserSelect = { id: true, securityVersion: true, status: true, configurationRequired: true } as const;
type LifecycleUser = Pick<User, keyof typeof lifecycleUserSelect>;

const lifecycleUserWhere = (organizationId: string, userIds?: string[]): Prisma.UserWhereInput =>
  ({ organizationId, deletedAt: null, ...(userIds ? { id: { in: userIds } } : {}) });

const activeInternalUserWhere = (organizationId: string): Prisma.UserWhereInput =>
  ({ organizationId, accountType: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false });
const internalUserReferenceSelect = { id: true, fullName: true, username: true } as const;

export function findActiveInternalUser(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  return tx.user.findFirst({ where: { ...activeInternalUserWhere(organizationId), id }, select: internalUserReferenceSelect });
}

export async function listActiveInternalUsers(tx: Prisma.TransactionClient, organizationId: string,
  { search, selectedId, page, pageSize, revealEmployeeNumber = false }: { search?: string; selectedId?: string; page: number; pageSize: number; revealEmployeeNumber?: boolean }) {
  const where: Prisma.UserWhereInput = { ...activeInternalUserWhere(organizationId),
    ...(selectedId ? { id: selectedId } : search ? { OR: [{ fullName: { contains: search, mode: 'insensitive' } }, ...(revealEmployeeNumber ? [{ username: { contains: search, mode: 'insensitive' as const } }] : [])] } : {}),
  };
  const items = await tx.user.findMany({ where, take: pageSize, skip: selectedId ? 0 : (page - 1) * pageSize,
    orderBy: [{ fullName: 'asc' }, revealEmployeeNumber ? { username: 'asc' } : { id: 'asc' }], select: internalUserReferenceSelect });
  return { items: items.map(user => ({ ...user, username: projectEmployeeNumber(user.username, revealEmployeeNumber) })), total: await tx.user.count({ where }) };
}

export function administrativeUserDisplayName(userId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT COALESCE(NULLIF(BTRIM(person.full_name), ''), ${employeeNumberMask}) FROM users person WHERE person.id = ${userId})`;
}

// Server-authorized lifecycle callers only; authorization and transaction ownership stay with the caller.
@Injectable()
export class AdministrativeIdentityReadModel {
  // Compose inside the caller's query so eligibility bounds both its page and count.
  workflowEligibleUsers(organizationId: string): Prisma.Sql {
    return this.activeDirectoryUsers(organizationId, 'INTERNAL');
  }

  activeDirectoryUsers(organizationId: string, accountType: 'INTERNAL' | 'SUPPLIER'): Prisma.Sql {
    return Prisma.sql`SELECT id, username, full_name FROM users
      WHERE organization_id = ${organizationId}::uuid AND status = 'ACTIVE' AND account_type = ${accountType}::"AccountType"
        AND deleted_at IS NULL AND NOT configuration_required`;
  }

  async responsibilityUser(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    return tx.user.findFirst({ where: { id: userId, organizationId }, select: { username: true, fullName: true } });
  }

  async lockResponsibilityUsers(tx: Prisma.TransactionClient, organizationId: string, userIds: string[]): Promise<{ id: string }[]> {
    if (userIds.length === 0) return [];
    return tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join([...new Set(userIds)].sort().map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR SHARE`);
  }

  async lifecycleUsers(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userIds?: string[],
  ): Promise<LifecycleUser[]> {
    if (userIds?.length === 0) return [];
    return tx.user.findMany({
      where: lifecycleUserWhere(organizationId, userIds),
      select: lifecycleUserSelect,
      orderBy: { id: 'asc' },
    });
  }

  async positionDeletionUsers(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userIds: string[],
  ): Promise<(LifecycleUser & { name: string })[]> {
    if (userIds.length === 0) return [];
    const users = await tx.user.findMany({
      where: lifecycleUserWhere(organizationId, userIds),
      select: { ...lifecycleUserSelect, username: true, fullName: true },
      orderBy: { id: 'asc' },
    });
    return users.map(({ username, fullName, ...user }) => ({ ...user, name: fullName ?? username }));
  }

  async lockLifecycleUsers(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.$queryRaw(Prisma.sql`SELECT id FROM users
      WHERE id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`);
  }
}

@Module({ providers: [AdministrativeIdentityReadModel], exports: [AdministrativeIdentityReadModel] })
export class AdministrativeIdentityReadModule {}
