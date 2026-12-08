import type { components } from '@qms/contracts';
import { Link, useLocation } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api/client';
import { accountAvatarEpoch, useAccountAvatarEpoch } from '../features/account/account-avatar-state';
import { sessionSignalVersion, subscribeWindowResume } from '../features/auth/session-invalidation';
import { useLanguage } from '../i18n/Language';

type UnreadCount = components['schemas']['AnnouncementUnreadCountDto'];

export function AnnouncementReminder() {
  const epoch = useAccountAvatarEpoch();
  return <SessionReminder key={epoch} epoch={epoch} />;
}

function SessionReminder({ epoch }: { epoch: number }) {
  const { t } = useLanguage();
  const { pathname } = useLocation();
  const [count, setCount] = useState(0);
  const refreshRoute = useRef<() => void>(undefined);

  useEffect(() => {
    let current = true;
    let request: AbortController | undefined;
    let receiptPending = false;
    const refresh = () => {
      if (!current || epoch !== accountAvatarEpoch() || document.visibilityState === 'hidden') return;
      if (request && !receiptPending) return;
      receiptPending = false;
      const controller = new AbortController();
      request = controller;
      const version = sessionSignalVersion();
      const canPublish = () => current && !controller.signal.aborted && epoch === accountAvatarEpoch() && version === sessionSignalVersion();
      void apiRequest<UnreadCount>('/api/v1/announcements/mine/unread-count', { signal: controller.signal }, { handleForbiddenLocally: true })
        .then((result) => { if (canPublish()) setCount(result.unreadMustReadCount); })
        .catch(() => { if (canPublish()) setCount(0); })
        .finally(() => { if (request === controller) request = undefined; });
    };
    const afterReceipt = () => {
      if (receiptPending) return;
      receiptPending = true;
      request?.abort();
      queueMicrotask(refresh);
    };
    refreshRoute.current = refresh;
    const interval = window.setInterval(refresh, 60_000);
    const unsubscribeResume = subscribeWindowResume(refresh);
    window.addEventListener('qms:announcement-read', afterReceipt);
    return () => {
      current = false;
      request?.abort();
      refreshRoute.current = undefined;
      window.clearInterval(interval);
      unsubscribeResume();
      window.removeEventListener('qms:announcement-read', afterReceipt);
    };
  }, [epoch]);
  useEffect(() => {
    const refresh = refreshRoute.current;
    if (refresh) queueMicrotask(refresh);
  }, [pathname]);

  return count > 0 ? <Link className="qms-announcement-reminder" to="/app/announcements" aria-label={t('{count} 条必读公告未读').replace('{count}', String(count))}>{t('必读公告')} <strong>{count}</strong></Link> : null;
}
