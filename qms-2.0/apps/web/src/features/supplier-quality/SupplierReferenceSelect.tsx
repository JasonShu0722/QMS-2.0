import { Alert, Button, Select } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { useLanguage } from '../../i18n/Language';
import { supplierError, type ProfilePage, type SupplierProfile, type ReferenceOption, type ReferenceOptions } from './supplierQuality';

function profileOption(profile: SupplierProfile): ReferenceOption {
  return { id: profile.id, label: profile.businessCode + ' · ' + profile.displayName };
}

async function readOptions(path: string, profiles: boolean, query: string, selectedId?: string): Promise<ReferenceOptions> {
  if (profiles && selectedId) {
    const [base, scope] = path.split('?');
    const profile = await apiRequest<SupplierProfile>(base + '/' + encodeURIComponent(selectedId) + (scope ? '?' + scope : ''));
    return { items: [profileOption(profile)], total: 1 };
  }
  const url = path + (path.includes('?') ? '&' : '?') + (selectedId ? 'selectedId=' + encodeURIComponent(selectedId) : query);
  if (!profiles) return apiRequest<ReferenceOptions>(url);
  const result = await apiRequest<ProfilePage>(url);
  return { items: result.items.map(profileOption), total: result.total };
}

export function SupplierReferenceSelect({ path, profiles = false, value, onChange, onSelectOption, onResolved, onDenied, id, disabled, placeholder }: {
  path: string; profiles?: boolean; value?: string; onChange?: (value: string) => void; onDenied?: (cause: unknown) => void; id?: string; disabled?: boolean; placeholder?: string;
  onSelectOption?: (option: ReferenceOption) => void;
  onResolved?: (option: ReferenceOption) => void;
}) {
  const { t } = useLanguage();
  const resolvedCallback = useRef(onResolved); resolvedCallback.current = onResolved;
  const deniedCallback = useRef(onDenied); deniedCallback.current = onDenied;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ReferenceOption[]>([]);
  const [selected, setSelected] = useState<ReferenceOption>();
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [selectedError, setSelectedError] = useState<string>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(undefined);
    const timer = window.setTimeout(() => {
      void readOptions(path, profiles, 'page=' + page + '&pageSize=20&search=' + encodeURIComponent(search)).then((result) => {
        if (!current) return;
        setItems((previous) => page === 1 ? result.items : [...new Map([...previous, ...result.items].map((item) => [item.id, item])).values()]);
        setTotal(result.total);
      }).catch((cause) => {
        if (!current) return;
        if (deniedCallback.current && cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { deniedCallback.current(cause); return; }
        setError(supplierError(cause));
      }).finally(() => { if (current) setLoading(false); });
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [path, profiles, page, search, revision]);
  useEffect(() => {
    let current = true;
    setSelected(undefined); setSelectedError(undefined);
    if (value) void readOptions(path, profiles, '', value).then((result) => {
      if (current) {
        setSelected(result.items[0]);
        if (result.items[0]) resolvedCallback.current?.(result.items[0]);
        if (!result.items.length) setSelectedError('原选择已不可用，请重新选择');
      }
    }).catch((cause) => {
      if (!current) return;
      if (deniedCallback.current && cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) { deniedCallback.current(cause); return; }
      setSelectedError(supplierError(cause));
    });
    return () => { current = false; };
  }, [path, profiles, value, revision]);
  const options = [...new Map([...(selected ? [selected] : []), ...items].map((item) => [item.id, item])).values()];
  return <div className="supplier-reference-select">
    <Select id={id} value={value} labelRender={({ label }) => label ?? (selectedError ? '原选择不可用' : '正在加载选项')} disabled={disabled} placeholder={placeholder} showSearch filterOption={false} loading={loading} searchValue={search}
      onSearch={(text) => { setSearch(text.slice(0, 100)); setPage(1); setItems([]); setTotal(0); }}
      onChange={(next: string) => {
        const selectedOption = onSelectOption && options.find(option => option.id === next);
        if (selectedOption) onSelectOption(selectedOption);
        onChange?.(next); setSearch(''); setPage(1);
      }}
      options={options.map((item) => ({ value: item.id, label: item.label }))}
      notFoundContent={loading ? <QmsLoading label={t('加载中')} /> : error ? '选项加载失败' : '无匹配结果'}
      popupRender={(menu) => <>{menu}{items.length < total ? <Button block type="text" loading={loading} disabled={!!error} onMouseDown={(event) => event.preventDefault()} onClick={() => setPage((current) => current + 1)}>加载更多</Button> : null}</>} />
    {error || selectedError ? <Alert type="error" title={error ?? selectedError} action={<Button size="small" onClick={() => setRevision((current) => current + 1)}>重试加载选项</Button>} /> : null}
  </div>;
}
