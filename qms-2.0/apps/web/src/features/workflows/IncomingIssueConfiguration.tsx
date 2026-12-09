import { Alert, Button, Checkbox, Select, Space, Typography } from 'antd';
import type { components } from '@qms/contracts';
import { useEffect, useState } from 'react';
import { apiRequest, createAdminMutation, safeAccountError } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';

type Configuration = components['schemas']['IncomingIssueConfigurationDto'];
type Options = components['schemas']['IncomingProfessionalOptionsDto'];

export function IncomingIssueConfiguration({ organizationId, organizationName }: { organizationId: string; organizationName?: string }) {
  const { locale } = useLanguage();
  return <section aria-label={locale === 'en-US' ? 'Automatic issue and review' : '自动发单与审核'}>
    <Typography.Title level={5}>{locale === 'en-US' ? 'Automatic issue and review' : '自动发单与审核'}</Typography.Title>
    <Space orientation="vertical" style={{ width: '100%' }}>
      {organizationName && <Typography.Text>{locale === 'en-US' ? 'Target organization' : '管理目标组织'} · {organizationName}</Typography.Text>}
      <IncomingIssueSettings organizationId={organizationId} />
    </Space>
  </section>;
}

function IncomingIssueSettings({ organizationId }: { organizationId: string }) {
  const { locale } = useLanguage();
  const text = (zh: string, en: string) => locale === 'en-US' ? en : zh;
  const endpoint = `/api/v1/supplier-incoming/issue-configuration?organizationId=${encodeURIComponent(organizationId)}`;
  const [baseline, setBaseline] = useState<Configuration>();
  const [draft, setDraft] = useState<Configuration>();
  const [options, setOptions] = useState<Options['items']>([]);
  const [search, setSearch] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [mutate] = useState(() => createAdminMutation({ replayAfterReauthentication: false }));
  const leave = useNavigationGuard();
  const dirty = !!draft && !!baseline && (draft.enabled !== baseline.enabled || draft.professionalUserId !== baseline.professionalUserId);
  useUnsavedChanges(dirty);
  useNavigationBusy(busy);

  useEffect(() => {
    const request = new AbortController();
    setError(undefined);
    void apiRequest<Configuration>(endpoint, { signal: request.signal }).then(value => {
      if (!request.signal.aborted) { setDraft(value); setBaseline(value); }
    }, cause => { if (!request.signal.aborted) setError(cause); });
    return () => request.abort();
  }, [endpoint, revision]);

  useEffect(() => {
    const request = new AbortController();
    const query = new URLSearchParams({ organizationId, search, pageSize: '50' });
    setOptionsLoading(true); setOptionsError(undefined);
    const timer = window.setTimeout(() => void apiRequest<Options>(`/api/v1/supplier-incoming/issue-configuration/professionals?${query}`, { signal: request.signal })
      .then(result => {
        if (request.signal.aborted) return;
        if (!Array.isArray(result?.items)) throw new Error('Invalid incoming professional options response');
        setOptions(result.items);
      })
      .catch(cause => { if (!request.signal.aborted) { setOptions([]); setOptionsError(cause); } })
      .finally(() => { if (!request.signal.aborted) setOptionsLoading(false); }), 180);
    return () => { request.abort(); window.clearTimeout(timer); };
  }, [organizationId, search, revision]);

  async function save() {
    if (!draft || !baseline || busy || !dirty) return;
    setBusy(true); setError(undefined);
    try {
      const result = await mutate<Configuration>(endpoint, 'PUT', {
        enabled: draft.enabled, professionalUserId: draft.professionalUserId, expectedVersion: baseline.version,
      });
      setDraft(result); setBaseline(result);
    } catch (cause) { setError(cause); }
    finally { setBusy(false); }
  }

  const people = [...new Map(options.map(person => [person.userId, { value: person.userId,
    label: [person.name, person.department, person.username].filter(Boolean).join(' · '),
  }])).values()];
  if (draft?.professionalUserId && !people.some(person => person.value === draft.professionalUserId)) {
    people.unshift({ value: draft.professionalUserId, label: text('已配置审核人', 'Configured reviewer') });
  }
  return <Space orientation="vertical" style={{ width: '100%' }}>
    {!!error && <Alert type="error" showIcon title={safeAccountError(error)} />}
    {!draft && !error && <QmsLoading label={text('读取来料发单配置', 'Loading incoming issue settings')} />}
    {draft && <>
      <Checkbox checked={draft.enabled} disabled={busy} onChange={event => setDraft({ ...draft, enabled: event.target.checked })}>
        {text('量产物料中、高严重度自动发单', 'Automatically issue for medium and high severity production materials')}
      </Checkbox>
      <Select aria-label={text('来料8D专业审核人', 'Incoming 8D professional reviewer')} placeholder={text('选择专业审核人', 'Select a professional reviewer')}
        showSearch allowClear filterOption={false} loading={optionsLoading} disabled={busy} options={people}
        value={draft.professionalUserId ?? undefined} onSearch={setSearch} onChange={value => setDraft({ ...draft, professionalUserId: value ?? null })} />
      {!!optionsError && <Alert type="error" showIcon title={safeAccountError(optionsError)} />}
      {!draft.professionalUserId && <Alert type="warning" showIcon title={text('发单前请配置专业审核人', 'Configure a professional reviewer before issuing')} />}
      <Button type="primary" disabled={!dirty} loading={busy} onClick={() => void save()}>{text('保存发单配置', 'Save issue settings')}</Button>
    </>}
    {error || optionsError ? <Button disabled={busy} onClick={() => leave(() => setRevision(value => value + 1), true)}>
      {text('重新读取配置', 'Reload settings')}
    </Button> : null}
  </Space>;
}
