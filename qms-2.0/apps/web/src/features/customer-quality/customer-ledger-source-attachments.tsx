import type { components } from '@qms/contracts';
import { Alert } from 'antd';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { fileUrl, type Attachment } from '../attachments/attachments';
import { ledgerBase, scopedLedger } from './customer-ledger-ui';

interface Props {
  recordId: string;
  organizationId?: string;
  readOnly: boolean;
  onDenied: (cause: unknown) => void;
  onPendingChange?: (pending: boolean) => void;
  analysis?: boolean;
}

export function CustomerLedgerSourceAttachments(props: Props) {
  const scope = useWorkTabsStore(state => state.sessionScope);
  return <SourceAttachments key={`${scope}:${props.organizationId}:${props.recordId}:${props.analysis === true}`} {...props} scope={scope} />;
}

function SourceAttachments({ recordId, organizationId, readOnly, onDenied, onPendingChange, analysis, scope }: Props & { scope?: string }) {
  const resourceType = analysis ? 'CustomerComplaintFailureAnalysis' : 'CustomerComplaint';
  const endpoint = analysis ? 'analysis-attachments' : 'attachments';
  const label = analysis ? '失效分析附件' : '来源附件';
  const [denied, setDenied] = useState(false);
  const [pending, setPending] = useState(false);
  useUnsavedChanges(pending);
  const pendingCallback = useRef(onPendingChange);
  pendingCallback.current = onPendingChange;
  const pendingChanged = useCallback((value: boolean) => { setPending(value); pendingCallback.current?.(value); }, []);
  useEffect(() => () => pendingCallback.current?.(false), []);
  const deniedCallback = useRef(onDenied);
  deniedCallback.current = onDenied;
  const accessLost = useRef(false);
  const lifetime = useRef<AbortController>(undefined);
  // AttachmentPanel starts reading in its passive effect, including on StrictMode remount.
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const accessDenied = useCallback((cause: unknown) => {
    if (lifetime.current?.signal.aborted || useWorkTabsStore.getState().sessionScope !== scope) return;
    accessLost.current = true;
    setDenied(true); deniedCallback.current(cause);
  }, [scope]);
  const fileReady = useCallback((file: Attachment) =>
    !accessLost.current && !lifetime.current?.signal.aborted && useWorkTabsStore.getState().sessionScope === scope
    && file.resourceType === resourceType && file.resourceId === recordId, [recordId, resourceType, scope]);
  const read = useCallback(async <T,>(path: string, requestSignal: AbortSignal, grant = false): Promise<T> => {
    const signal = lifetime.current ? AbortSignal.any([lifetime.current.signal, requestSignal]) : requestSignal;
    const guard = () => {
      signal.throwIfAborted();
      if (accessLost.current || useWorkTabsStore.getState().sessionScope !== scope) throw new DOMException('Source scope changed', 'AbortError');
    };
    const getPrincipal = async () => {
      guard();
      const session = await getSession(signal);
      guard();
      return [`${session.accountType}:${session.organizationId}:${session.userId}`, session] as const;
    };
    const [principal, session] = await getPrincipal();
    if (session.accountType !== 'INTERNAL' || scope && scope !== principal) throw new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401);
    const assertPrincipal = async () => {
      if ((await getPrincipal())[0] !== principal) throw new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401);
    };
    const headers: Record<string, string> = {};
    if (grant) { headers['x-csrf-token'] = await csrfToken(signal); await assertPrincipal(); }
    guard();
    const result = await apiRequest<T>(path, { ...(grant && { method: 'POST', body: '{}' }), headers, signal }, { replayAfterReauthentication: false });
    if (!grant) await assertPrincipal();
    guard();
    return result;
  }, [scope]);
  const loadFiles = useCallback(async (signal: AbortSignal) => {
    const result = await read<Attachment[]>(scopedLedger(`${ledgerBase}/${recordId}/${endpoint}`, organizationId), signal);
    if (!Array.isArray(result) || result.some(file => file?.resourceType !== resourceType || file.resourceId !== recordId)) {
      throw new ApiError({ code: 'CLIENT_INVALID_RESPONSE', message: '' });
    }
    return result;
  }, [read, recordId, endpoint, organizationId, resourceType]);
  const download = useCallback(async (id: string, signal: AbortSignal) => {
    const grant = await read<components['schemas']['FileDownloadDto']>(`/api/v1/files/${encodeURIComponent(id)}/download`, signal, true);
    return fileUrl(grant.url);
  }, [read]);
  if (denied) return null;
  return <section aria-label={analysis ? label : '客诉来源附件'}>
    {pending ? <Alert type="info" title="附件正在上传或等待安全扫描。" /> : null}
    <AttachmentPanel resource={{ resourceType, resourceId: recordId }} fileIds={[]} readOnly={readOnly}
      loadFiles={loadFiles} downloadUrl={download} zoomablePreview onReady={fileReady} onAccessDenied={accessDenied} onLocalPendingChange={pendingChanged}
      releaseAbandonedUpload={analysis} />
  </section>;
}
