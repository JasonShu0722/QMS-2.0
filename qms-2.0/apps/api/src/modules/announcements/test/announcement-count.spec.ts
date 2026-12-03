import 'reflect-metadata';
import { jest } from '@jest/globals';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../../common/guards/authenticated.guard.js';
import { ACCESS_CONTEXT_METADATA } from '../../authorization/access.decorator.js';
import { AnnouncementController } from '../announcement.controller.js';
import type { AnnouncementService } from '../announcement.service.js';

it('routes the count through the same access metadata and authenticated actor as the mine list', async () => {
  const actor = { id: 'user', organizationId: 'organization', accountType: 'INTERNAL' };
  const request = { [AUTHENTICATED_SESSION]: { id: 'session', user: actor }, authorizedOrganizationId: 'scope' } as unknown as AuthorizedRequest;
  const unreadCount = jest.fn(async (_actor: unknown) => ({ unreadMustReadCount: 2 }));
  const controller = new AnnouncementController({ unreadCount } as unknown as AnnouncementService);
  const handler = controller.unreadCount;
  expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
  expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('mine/unread-count');
  expect(Reflect.getOwnMetadata(ACCESS_CONTEXT_METADATA, handler)).toEqual({
    featurePermission: 'announcement:read', organizationScope: { source: 'query', field: 'organizationId', optional: true },
  });
  await expect(controller.unreadCount(request, {})).resolves.toEqual({ unreadMustReadCount: 2 });
  expect(unreadCount).toHaveBeenCalledWith({ ...actor, sessionId: 'session', scopeOrganizationId: 'scope' });
});
