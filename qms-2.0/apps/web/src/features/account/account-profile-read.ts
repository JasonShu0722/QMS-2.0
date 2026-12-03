import { getAccountProfile } from '../../api/client';
import { sessionSignalVersion } from '../auth/session-invalidation';
import { accountAvatarEpoch } from './account-avatar-state';

type ProfileRead = ReturnType<typeof startProfileRead>;
let pending: ProfileRead | undefined;

function startProfileRead(epoch: number, sessionVersion: number) {
  const controller = new AbortController();
  const result = getAccountProfile(controller.signal);
  const read = { epoch, sessionVersion, controller, result, consumers: 0 };
  const clear = () => { if (pending === read) pending = undefined; };
  void result.then(clear, clear);
  return read;
}

export function acquireAccountProfile() {
  const epoch = accountAvatarEpoch(), sessionVersion = sessionSignalVersion();
  if (pending?.epoch !== epoch || pending.sessionVersion !== sessionVersion) {
    pending?.controller.abort();
    pending = startProfileRead(epoch, sessionVersion);
  }
  const read = pending;
  read.consumers += 1;
  return {
    result: read.result,
    release: () => {
      read.consumers -= 1;
      queueMicrotask(() => {
        if (pending === read && !read.consumers) {
          pending = undefined;
          read.controller.abort();
        }
      });
    },
  };
}
