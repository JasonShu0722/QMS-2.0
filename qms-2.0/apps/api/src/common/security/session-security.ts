import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { effectiveMfa } from './mfa-policy.js';
import { effectiveRoleGrants } from './effective-role-grants.js';

export const RECENT_AUTHENTICATION_MS = 5 * 60 * 1000;

export async function isActiveInternalAccount(transaction: Prisma.TransactionClient, organizationId: string, id: string): Promise<boolean> {
  return !!await transaction.user.findFirst({ where: { id, organizationId, accountType: 'INTERNAL', status: 'ACTIVE' }, select: { id: true } });
}

export function isSecurityConcurrencyConflict(error: unknown): boolean {
  const failure = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  const databaseCode = failure.meta?.code ?? failure.meta?.driverAdapterError?.cause?.originalCode;
  return failure.code === 'P2034' || databaseCode === '40P01' || databaseCode === '40001';
}

export function securityError(code: string, status = 401): never {
  throw new HttpException({ code, message: code }, status);
}

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function isGovernancePermission(code: string): boolean {
  return /^(platform:admin|account:users:(create|update|status|transfer|reset)|account:roles:(create|update|delete|assign)|organization:manage|organization:structure:manage|organization:positions:assign|configuration:manage|outbox:retry)$/.test(code);
}

export async function mfaPolicy(transaction: Prisma.TransactionClient, userId: string) {
  const user = await transaction.user.findUnique({ where: { id: userId }, select: { mfaEnabled: true, mfaPreference: true, mfaRequirementOverride: true } });
  if (!user) securityError('AUTH_SESSION_REQUIRED');
  const assignments = await effectiveRoleGrants(transaction, userId);
  const facts = assignments.map(({ role, organizationId }) => ({ id: role.id, organizationId, required: role.mfaRequired, permissions: role.permissions.map(({ permission }) => permission.code).sort() })).sort((first, second) => `${first.id}:${first.organizationId}`.localeCompare(`${second.id}:${second.organizationId}`));
  const administrator = facts.some((role) => role.permissions.some(isGovernancePermission));
  const roleRequired = facts.some((role) => role.required);
  return { administrator, roleRequired, required: effectiveMfa(administrator, user.mfaPreference, roleRequired, user.mfaEnabled, user.mfaRequirementOverride ?? null), digest: digest(JSON.stringify({ facts, preference: user.mfaPreference, bound: user.mfaEnabled, override: user.mfaRequirementOverride ?? null })) };
}

// Server-only lock selection: outer domain transactions already hold participant SHARE locks.
export async function assertActiveAuthentication(transaction: Prisma.TransactionClient, actor: { id: string; sessionId: string }, userLock: 'NO KEY UPDATE' | 'SHARE' = 'NO KEY UPDATE') {
  if (userLock === 'SHARE') await transaction.$queryRaw`SELECT id FROM users WHERE id = ${actor.id}::uuid FOR SHARE`;
  else await transaction.$queryRaw`SELECT id FROM users WHERE id = ${actor.id}::uuid FOR NO KEY UPDATE`;
  const user = await transaction.user.findUnique({ where: { id: actor.id }, include: { organization: true } });
  if (!actor.sessionId || !user || user.status !== 'ACTIVE' || user.organization.status !== 'ACTIVE' || user.mustChangePassword) securityError('AUTH_SESSION_REQUIRED');
  await transaction.$queryRaw`SELECT id FROM organizations WHERE id = ${user.organizationId}::uuid FOR SHARE`;
  const organization = await transaction.organization.findUnique({ where: { id: user.organizationId }, select: { status: true } });
  if (organization?.status !== 'ACTIVE') securityError('AUTH_SESSION_REQUIRED');
  await transaction.$queryRaw`SELECT id FROM sessions WHERE id = ${actor.sessionId}::uuid FOR UPDATE`;
  const session = await transaction.session.findFirst({ where: { id: actor.sessionId, userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() }, securityVersion: user.securityVersion } });
  if (!session) securityError('AUTH_SESSION_REQUIRED');
  const policy = await mfaPolicy(transaction, user.id);
  if (policy.required && !session.mfaVerifiedAt) securityError('AUTH_MFA_REQUIRED');
  return { user, session, policy };
}

export async function assertRecentAuthentication(transaction: Prisma.TransactionClient, actor: { id: string; sessionId: string }) {
  const authentication = await assertActiveAuthentication(transaction, actor);
  const verifiedAt = authentication.session.reauthenticatedAt;
  if (!verifiedAt || verifiedAt.getTime() <= Date.now() - RECENT_AUTHENTICATION_MS) securityError('AUTH_REAUTHENTICATION_REQUIRED', 403);
  return authentication;
}
