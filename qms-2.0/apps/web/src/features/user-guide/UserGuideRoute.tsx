import { Alert, Button } from 'antd';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { apiRequest } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { useLanguage } from '../../i18n/Language';
import { UserGuidePage, type GuideArticle } from './UserGuidePage';

export function UserGuideRoute() {
  const { slug } = useParams();
  const { t } = useLanguage();
  const [articles, setArticles] = useState<GuideArticle[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<GuideArticle[]>('/api/v1/workbench/guide', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setArticles(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  if (failed) return <main className="route-error">
    <Alert type="error" showIcon title={t('使用指南加载失败')} action={<Button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{t('重试')}</Button>} />
  </main>;
  if (!articles) return <main><QmsLoading size="page" label={t('加载中')} /></main>;
  return <UserGuidePage articles={articles} slug={slug} />;
}
