import type { components } from '@qms/contracts';
import { apiRequest, csrfToken } from '../../api/client';

export type Task = components['schemas']['TaskDto'];
export type Notification = components['schemas']['NotificationDto'];
export type TaskPage = components['schemas']['TaskPageDto'];
export type NotificationPage = components['schemas']['NotificationPageDto'];

export async function mutateInbox(path: string, expectedVersion: number, signal?: AbortSignal) {
  const body: components['schemas']['InboxMutationDto'] = { expectedVersion };
  const token = await csrfToken(signal);
  signal?.throwIfAborted();
  await apiRequest(path, { method: 'POST', signal, headers: { 'x-csrf-token': token }, body: JSON.stringify(body) });
}
