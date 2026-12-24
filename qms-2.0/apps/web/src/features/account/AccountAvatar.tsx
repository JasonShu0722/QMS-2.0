import { useEffect, useState } from 'react';
import { Avatar, Button, Space } from 'antd';
import type { AccountProfile } from '@qms/contracts';
import { attachmentDownload } from '../attachments/attachments';
import { useLanguage } from '../../i18n/Language';
import { accountAvatarEpoch, accountAvatarSnapshot, subscribeAccountAvatar, useAccountAvatar } from './account-avatar-state';
import { sessionSignalVersion } from '../auth/session-invalidation';

function avatarKey(avatar: ReturnType<typeof accountAvatarSnapshot>) {
  return `${accountAvatarEpoch()}:${sessionSignalVersion()}:${avatar?.id}:${avatar?.avatarFileId}:${avatar?.avatarVersion}`;
}

let download: ReturnType<typeof startAvatarDownload> | undefined;

function startAvatarDownload(key: string, fileId: string) {
  const controller = new AbortController();
  const { signal } = controller;
  const unsubscribe = subscribeAccountAvatar(() => {
    if (key !== avatarKey(accountAvatarSnapshot())) {
      controller.abort();
      unsubscribe();
    }
  });
  const ensureCurrent = () => {
    signal.throwIfAborted();
    if (key !== avatarKey(accountAvatarSnapshot())) throw new DOMException('Avatar changed', 'AbortError');
  };
  const result = (async () => {
    const url = await attachmentDownload(fileId, signal);
    ensureCurrent();
    const response = await fetch(url, { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('AVATAR_DOWNLOAD_FAILED');
    const bytes = await response.blob();
    ensureCurrent();
    return bytes;
  })().finally(() => { unsubscribe(); if (download?.result === result) download = undefined; });
  return { key, controller, result, consumers: 0 };
}

function acquireAvatarDownload(key: string, fileId: string) {
  if (download?.key !== key) {
    download?.controller.abort();
    download = startAvatarDownload(key, fileId);
  }
  const active = download;
  active.consumers += 1;
  return {
    result: active.result,
    release: () => {
      active.consumers -= 1;
      queueMicrotask(() => {
        if (download === active && !active.consumers) {
          download = undefined;
          active.controller.abort();
        }
      });
    },
  };
}

export function AccountAvatar({ profile, size = 28 }: { profile?: AccountProfile; size?: number }) {
  const { t } = useLanguage();
  const shared = useAccountAvatar();
  const avatar = shared?.id === profile?.id ? shared : null;
  const fileId = avatar?.avatarFileId;
  const key = avatarKey(avatar);
  const [image, setImage] = useState<{ key: string; url: string }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setImage(undefined); setFailed(false);
    const read = fileId ? acquireAvatarDownload(key, fileId) : undefined;
    if (read) void (async () => {
      try {
        const bytes = await read.result;
        controller.signal.throwIfAborted();
        if (key !== avatarKey(accountAvatarSnapshot())) return;
        objectUrl = URL.createObjectURL(bytes);
        setImage({ key, url: objectUrl });
      } catch { if (!controller.signal.aborted && key === avatarKey(accountAvatarSnapshot())) setFailed(true); }
    })();
    return () => { controller.abort(); read?.release(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [fileId, key, retry]);
  return <Space size={4}>
    <Avatar size={size} src={image?.key === key ? image.url : undefined} alt={t('本人头像')} onError={() => { setFailed(true); return false; }}>{(profile?.fullName?.[0] ?? (profile?.username !== '******' ? profile?.username?.[0] : undefined) ?? '?').toUpperCase()}</Avatar>
    {failed && size > 28 ? <Button size="small" onClick={() => setRetry((value) => value + 1)}>{t('重试加载头像')}</Button> : null}
  </Space>;
}
