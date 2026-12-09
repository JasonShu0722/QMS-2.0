import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Checkbox, Popconfirm, Space, Spin, Tooltip, Typography } from 'antd';
import { Camera, CircleAlert, CircleCheck, CircleX, Clock, Download, Eye, Link2Off, Paperclip, RefreshCw, TimerOff, Trash2, Upload } from 'lucide-react';
import { ApiError, safeAccountError } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { AttachmentCameraDialog } from './AttachmentCameraDialog';
import { AttachmentPreviewDialog } from './AttachmentPreviewDialog';
import { canDownloadAttachment, canPreviewAttachment, supportsAttachmentPreview } from './attachment-preview';
import { attachmentDownload, createUploadAttempt, deleteAttachment, readAttachment, retryScanAttachment, type Attachment, type FileResource } from './attachments';
import { compressEvidencePhoto, supportsEvidencePhotoCompression } from './evidence-image';
import type { AttachmentStaging } from './useAttachmentStaging';

import './attachments.css';

interface PanelOptions {
  resource: FileResource;
  fileIds: string[];
  variant?: 'standard';
  heading?: ReactNode;
  className?: string;
  beforeUpload?: ReactNode;
  previewFile?: (file: Attachment) => (() => void) | undefined;
  zoomablePreview?: boolean;
  loadFiles?: (signal: AbortSignal) => Promise<Attachment[]>;
  imagesOnly?: boolean;
  preserveAvailableFile?: boolean;
  readOnly?: boolean;
  downloadUrl?: (id: string, signal: AbortSignal) => Promise<string>;
  onReady?: (file: Attachment) => void | boolean;
  onUploadCompleted?: (file: Attachment) => void;
  onAccessDenied?: (cause: ApiError) => void;
  onWriteAccessDenied?: (cause: ApiError) => void;
  onPendingChange?: (pending: boolean) => void;
  onLocalPendingChange?: (pending: boolean) => void;
  onFilesChanged?: (files: Attachment[]) => void;
  onRemoved?: (id: string) => void;
  onDetach?: (id: string) => void;
  releaseAbandonedUpload?: boolean;
}

type StagingProps = Pick<PanelOptions, 'heading' | 'readOnly' | 'className'> & { staging: AttachmentStaging };

export function AttachmentPanel(props: StagingProps): ReactNode;
export function AttachmentPanel(props: PanelOptions): ReactNode;
export function AttachmentPanel(props: PanelOptions | StagingProps) {
  if ('staging' in props) return <AttachmentContent {...props} resource={{ resourceType: props.staging.resourceType, resourceId: '' }} fileIds={[]} />;
  return <AttachmentContent key={`${props.resource.resourceType}:${props.resource.resourceId}`} {...props} />;
}

function AttachmentContent({ resource, fileIds, staging, heading, className, beforeUpload, previewFile: customPreview, zoomablePreview, loadFiles, imagesOnly = false, preserveAvailableFile = false, readOnly = false, downloadUrl = attachmentDownload, onReady, onUploadCompleted, onFilesChanged, onRemoved, onDetach, onAccessDenied, onWriteAccessDenied, onPendingChange, onLocalPendingChange, releaseAbandonedUpload }: PanelOptions & { staging?: AttachmentStaging }) {
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const [localIds, setLocalIds] = useState<string[]>([]);
  const [files, setFiles] = useState<Record<string, Attachment>>({});
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(!!loadFiles);
  const [associatedIds, setAssociatedIds] = useState<string[]>();
  const [queryError, setQueryError] = useState<unknown>();
  const [actionError, setActionError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [retryAvailable, setRetryAvailable] = useState(false);
  const [preview, setPreview] = useState<{ file: Attachment; downloadUrl: typeof downloadUrl }>();
  const [stagedPreviewId, setStagedPreviewId] = useState<number>();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [preserveOriginal, setPreserveOriginal] = useState(false);
  const compressPhotos = supportsEvidencePhotoCompression(resource.resourceType);
  const preparation = useRef<AbortController | undefined>(undefined);
  const picker = useRef<HTMLInputElement>(null);
  const attempt = useRef<ReturnType<typeof createUploadAttempt> | undefined>(undefined);
  const attemptFileId = useRef<string>(undefined);
  const actionLock = useRef(false);
  const lifetime = useRef(new AbortController());
  const [announced, setAnnounced] = useState(new Set<string>());
  const readyCallback = useRef(onReady);
  readyCallback.current = onReady;
  const completedCallback = useRef(onUploadCompleted);
  completedCallback.current = onUploadCompleted;
  const filesChangedCallback = useRef(onFilesChanged);
  filesChangedCallback.current = onFilesChanged;
  const deniedCallback = useRef(onAccessDenied);
  deniedCallback.current = onAccessDenied;
  const writeDeniedCallback = useRef(onWriteAccessDenied);
  writeDeniedCallback.current = onWriteAccessDenied;
  const reportError = useCallback((cause: unknown, access: 'read' | 'write' = 'read') => {
    if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
      if (cause.status === 403 && access === 'write' && writeDeniedCallback.current) {
        writeDeniedCallback.current(cause);
        return;
      }
      setPreview(undefined);
      deniedCallback.current?.(cause);
    }
  }, []);
  const idsKey = [...new Set([...(associatedIds ?? fileIds), ...localIds.filter(id => !loadFiles || !announced.has(id))])].sort().join(',');
  const requestedIdsKey = loadFiles ? '' : idsKey;
  const unsettledLocalIds = useRef<string[]>([]);
  unsettledLocalIds.current = localIds.filter(id => !announced.has(id) && files[id]?.status === 'QUARANTINED' && ['WAITING_UPLOAD', 'PENDING'].includes(files[id].scanStatus));
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const ids = idsKey ? idsKey.split(',') : [];
  const visible = ids.flatMap((id) => {
    const file = files[id];
    return file && file.status !== 'DELETED' && (!loadFiles || file.resourceType === resource.resourceType && file.resourceId === resource.resourceId) ? [file] : [];
  });
  const staleReferences = !readOnly && onDetach ? [...new Set(fileIds)].filter(id => files[id]?.status === 'DELETED') : [];
  const requiredFile = (file: Attachment) => preserveAvailableFile && fileIds.includes(file.id) && canDownloadAttachment(file)
    && !visible.some(other => other.id !== file.id && fileIds.includes(other.id) && canDownloadAttachment(other));
  const selected = preview?.file;
  const stagedPreview = staging?.entries.find(entry => entry.id === stagedPreviewId)?.file;
  const previewFile = selected && preview?.downloadUrl === downloadUrl && ids.includes(selected.id) && files[selected.id]?.version === selected.version && canPreviewAttachment(files[selected.id]!) ? selected : undefined;
  useEffect(() => { if (preview && !previewFile) setPreview(undefined); }, [preview, previewFile]);
  useLayoutEffect(() => { if (readOnly) preparation.current?.abort(); }, [readOnly]);
  useEffect(() => { if (readOnly) { setCameraOpen(false); setPreserveOriginal(false); } }, [readOnly]);
  const pending = visible.some((file) => file.status === 'QUARANTINED' && ['WAITING_UPLOAD', 'PENDING'].includes(file.scanStatus));
  const awaitingReceipt = !!onReady && localIds.some(id => files[id]?.status === 'AVAILABLE' && files[id]?.scanStatus === 'CLEAN' && !announced.has(id));
  const unsettled = busy || pending || awaitingReceipt;
  useEffect(() => { onPendingChange?.(unsettled); }, [onPendingChange, unsettled]);
  const localUnsettled = busy || retryAvailable || awaitingReceipt || localIds.some(id => files[id]?.status === 'QUARANTINED' && ['WAITING_UPLOAD', 'PENDING'].includes(files[id].scanStatus));
  useEffect(() => { onLocalPendingChange?.(localUnsettled); }, [onLocalPendingChange, localUnsettled]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); preparation.current?.abort(); };
  }, []);
  useEffect(() => {
    if (staging) return;
    const controller = new AbortController();
    const requested = requestedIdsKey ? requestedIdsKey.split(',') : [];
    setLoading(true); setQueryError(undefined);
    if (loadFiles) {
      void loadFiles(controller.signal).then(async values => {
        if (controller.signal.aborted) return;
        const listed = new Set(values.map(file => file.id));
        const extraIds = [...unsettledLocalIds.current.filter(id => !listed.has(id)), ...values.filter(file =>
          !readOnlyRef.current && file.status === 'QUARANTINED' && file.scanStatus === 'ERROR' && file.isCurrentUserUploader === undefined).map(file => file.id)];
        const details = await Promise.all(extraIds.map(id => readAttachment(id, controller.signal)));
        if (controller.signal.aborted) return;
        setAssociatedIds(values.map(file => file.id));
        setFiles(current => ({ ...current, ...Object.fromEntries([...values, ...details].map(file => [file.id, (current[file.id]?.version ?? 0) > file.version ? current[file.id] : file])) }));
        filesChangedCallback.current?.(values);
      }).catch(cause => {
        if (controller.signal.aborted) return;
        reportError(cause); setQueryError(cause);
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
      return () => controller.abort();
    }
    Promise.allSettled(requested.map((id) => readAttachment(id, controller.signal).catch(cause => {
      if (!controller.signal.aborted) reportError(cause);
      throw cause;
    }))).then((results) => {
      if (controller.signal.aborted) return;
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') setQueryError(failure.reason);
      setFiles((current) => Object.fromEntries(results.flatMap((result, index) => {
        if (result.status !== 'fulfilled') return [];
        const file = result.value;
        const existing = current[requested[index]!];
        return [[file.id, existing && existing.version > file.version ? existing : file]];
      })));
      filesChangedCallback.current?.(results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []));
      setLoading(false);
    });
    return () => controller.abort();
  }, [requestedIdsKey, revision, loadFiles, !!staging, reportError]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(refresh, 2000);
    return () => clearTimeout(timer);
  }, [pending, revision]);
  useEffect(() => {
    const accepted: string[] = [];
    for (const id of localIds) {
      const file = files[id];
      if (file?.status !== 'AVAILABLE' || file.scanStatus !== 'CLEAN' || announced.has(id)) continue;
      if (readyCallback.current?.(file) !== false) accepted.push(id);
    }
    if (accepted.length) setAnnounced(current => new Set([...current, ...accepted]));
  }, [files, localIds, announced, onReady, readOnly]);
  const observe = (file: Attachment) => {
    if (lifetime.current.signal.aborted) return;
    setLocalIds((current) => current.includes(file.id) ? current : [...current, file.id]);
    setFiles((current) => ({ ...current, [file.id]: file }));
  };
  async function upload(selected?: File, fromCamera = false) {
    if (imagesOnly && selected && !['image/png', 'image/jpeg'].includes(selected.type)) {
      setActionError(new Error('FILE_IMAGE_REQUIRED'));
      return;
    }
    if (actionLock.current || readOnly || staging?.uploading) return;
    const signal = lifetime.current.signal;
    actionLock.current = true; setBusy(true); setActionError(undefined); setRetryAvailable(false);
    staging?.preparingChanged(true);
    try {
      if (selected) {
        setPreserveOriginal(false);
        let prepared = selected;
        if (compressPhotos && !preserveOriginal && !fromCamera) {
          const controller = new AbortController();
          preparation.current = controller;
          prepared = await compressEvidencePhoto(selected, controller.signal);
          preparation.current = undefined;
          if (controller.signal.aborted || signal.aborted) return;
        }
        if (staging) { staging.add(prepared); return; }
        attempt.current = createUploadAttempt(resource, prepared);
      }
      if (!attempt.current) return;
      const completed = await attempt.current.run(file => {
        attemptFileId.current = file.id;
        observe(file);
      }, signal);
      attempt.current = undefined;
      attemptFileId.current = undefined;
      if (!lifetime.current.signal.aborted) completedCallback.current?.(completed);
    } catch (cause) {
      if (!signal.aborted) { reportError(cause, 'write'); setActionError(cause); setRetryAvailable(!!attempt.current); }
    } finally {
      actionLock.current = false;
      staging?.preparingChanged(false);
      if (!signal.aborted) { setBusy(false); if (!staging) refresh(); }
    }
  }
  function abandonUpload() {
    const id = attemptFileId.current;
    attempt.current = undefined;
    attemptFileId.current = undefined;
    setRetryAvailable(false);
    if (releaseAbandonedUpload && id) setLocalIds(current => current.filter(localId => localId !== id));
  }
  async function operate(file: Attachment, action: 'download' | 'delete' | 'retry-scan') {
    if (actionLock.current || action !== 'download' && readOnly) return false;
    actionLock.current = true; setBusy(true); setActionError(undefined);
    try {
      if (action === 'delete') {
        const deleted = await deleteAttachment(file);
        if (!lifetime.current.signal.aborted) {
          setFiles(current => ({ ...current, [file.id]: deleted }));
          onRemoved?.(file.id);
        }
      } else if (action === 'retry-scan') {
        observe(await retryScanAttachment(file));
      } else {
        const url = await downloadUrl(file.id, lifetime.current.signal);
        if (!lifetime.current.signal.aborted) {
          const link = document.createElement('a');
          link.href = url; link.download = file.originalName; link.rel = 'noreferrer';
          document.body.append(link); link.click(); link.remove();
        }
      }
      return true;
    } catch (cause) { if (!lifetime.current.signal.aborted) { reportError(cause, action === 'download' ? 'read' : 'write'); setActionError(cause); } return false; }
    finally { actionLock.current = false; if (!lifetime.current.signal.aborted) { setBusy(false); if (!loadFiles || action !== 'download') refresh(); } }
  }
  const error = actionError ?? queryError;
  const errorText = error instanceof ApiError && error.code.startsWith('FILE_') ? '附件操作被拒绝，请检查权限、状态和文件内容'
    : error instanceof Error && error.message === 'FILE_SIZE_INVALID' ? '附件大小须为 1 字节至 25 MiB'
      : error instanceof Error && error.message === 'FILE_IMAGE_REQUIRED' ? (english ? 'Select a PNG or JPEG image.' : '请选择 PNG 或 JPEG 图片。')
        : error instanceof Error && error.message === 'FILE_SINGLE_REQUIRED' ? (english ? 'Drop one file at a time.' : '请每次拖放一个文件。') : safeAccountError(error);
  const blockedUpload = busy || retryAvailable || cameraOpen || staging?.uploading;
  const accept = imagesOnly ? '.png,.jpg,.jpeg' : '.pdf,.png,.jpg,.jpeg,.txt,.docx,.xlsx';
  const fileInput = <input ref={picker} aria-label={t('选择附件')} type="file" hidden disabled={blockedUpload} accept={accept} onChange={(event) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (selected) void upload(selected);
  }} />;
  const refreshButton = <Button aria-label={t('刷新附件')} onClick={refresh} disabled={loading || !!loadFiles && busy} size="small" icon={<RefreshCw size={14} />}>{t('刷新附件')}</Button>;
  const showRetry = retryAvailable && !readOnly;
  const detachLabel = english ? 'Remove attachment from this item' : '从本项移除附件';
  const staleDetachLabel = english ? 'Remove deleted attachment reference' : '移除已删除附件引用';
  const detach = (id: string) => {
    setLocalIds(current => current.filter(localId => localId !== id));
    onDetach?.(id);
  };
  const requiredTitle = english ? 'Completed items require an attachment' : '已完成事项必须保留附件';
  const previewLabel = english ? 'Preview attachment' : '预览附件';
  const formatSize = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <Card className={['attachment-panel', 'attachment-panel--standard', className].filter(Boolean).join(' ')} title={heading === undefined ? t('附件') : heading} extra={!staging && refreshButton}>
    <Space orientation="vertical" size={6} style={{ width: '100%' }}>

      {error ? <Alert type="error" title={t(errorText)} description={error instanceof ApiError && error.traceId ? <code>{error.traceId}</code> : undefined} showIcon /> : null}
      {beforeUpload}
      {!readOnly && (!loadFiles || associatedIds) && <div role="group" aria-label={english ? 'Upload attachments' : '上传附件'} className={`attachment-panel__drop${dragging ? ' attachment-panel__drop--active' : ''}`}
        onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = blockedUpload ? 'none' : 'copy'; setDragging(!blockedUpload); }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          if (blockedUpload) return;
          const selected = event.dataTransfer.files;
          if (selected.length > 1) { setActionError(new Error('FILE_SINGLE_REQUIRED')); return; }
          if (selected[0]) void upload(selected[0]);
        }}>
        <Space wrap>
          {fileInput}
          <Button size="small" icon={<Paperclip size={14} />} disabled={blockedUpload} onClick={() => picker.current?.click()}>{t('选择附件')}</Button>
          <Button size="small" icon={<Camera size={14} />} disabled={blockedUpload} onClick={() => setCameraOpen(true)}>{english ? 'Take a photo' : '拍照上传'}</Button>
          {compressPhotos && <Checkbox checked={preserveOriginal} disabled={blockedUpload} onChange={event => setPreserveOriginal(event.target.checked)}>{english ? 'Keep original image' : '保留原图'}</Checkbox>}
          <Typography.Text type="secondary">{english ? 'or drop a file here' : '或将文件拖到此处'}</Typography.Text>
        </Space>
      </div>}
      {(showRetry || busy) && <Space wrap>
        {showRetry && <><Button onClick={() => void upload()} disabled={busy}>{t('重试上传')}</Button><Button onClick={abandonUpload} disabled={busy}>{t('放弃重试')}</Button></>}
        {busy && <Spin aria-label={t('正在处理附件')} />}
      </Space>}
      {loading && !visible.length ? <Spin aria-label={t('正在加载附件')} /> : !error && !visible.length && !staleReferences.length && !staging?.hasFiles ? <Typography.Text type="secondary">{t('暂无附件')}</Typography.Text> : null}
      {!!staging?.entries.length && <ul className="attachment-panel__files">{staging.entries.map(({ id, file }) => <li className="attachment-panel__file" key={id}>
        <span className="attachment-panel__name" title={file.name}>{file.name}</span>
        <span className="attachment-panel__size">{file.size < 10_000 ? '<0.01' : formatSize.format(file.size / 1_000_000)} MB</span>
        <div className="attachment-panel__actions">
          {supportsAttachmentPreview(file.type) && <Button type="text" size="small" aria-label={`${previewLabel} ${file.name}`} icon={<Eye size={16} />} disabled={staging.uploading} onClick={() => setStagedPreviewId(id)} />}
          {!readOnly && <Button type="text" size="small" aria-label={`${detachLabel} ${file.name}`} icon={<Trash2 size={16} />} disabled={staging.uploading} onClick={() => { staging.remove(id); if (stagedPreviewId === id) setStagedPreviewId(undefined); }} />}
        </div>
      </li>)}</ul>}
      {visible.length > 0 && <ul className="attachment-panel__files">{visible.map(file => {
        const openPreview = canDownloadAttachment(file) ? customPreview?.(file) ?? (canPreviewAttachment(file) ? () => setPreview({ file, downloadUrl }) : undefined) : undefined;
        const required = requiredFile(file);
        return <li className="attachment-panel__file" key={file.id}>
          <span className="attachment-panel__name" title={file.originalName}>{file.originalName}</span>
          <span className="attachment-panel__size">{file.sizeBytes < 10_000 ? '<0.01' : formatSize.format(file.sizeBytes / 1_000_000)} MB</span>
          <AttachmentScanStatus file={file} />
          <div className="attachment-panel__actions">
            {openPreview && <Tooltip title={previewLabel} trigger={['hover', 'focus']}>
              <Button type="text" size="small" aria-label={`${previewLabel} ${file.originalName}`} icon={<Eye size={16} />} disabled={busy} onClick={openPreview} />
            </Tooltip>}
            {canDownloadAttachment(file) && <Tooltip title={t('下载附件')} trigger={['hover', 'focus']}>
              <Button type="text" size="small" aria-label={t('下载附件')} icon={<Download size={16} />} disabled={busy} onClick={() => void operate(file, 'download')} />
            </Tooltip>}
            {!readOnly && file.isCurrentUserUploader && file.status === 'QUARANTINED' && file.scanStatus === 'ERROR' && <Tooltip title={t('重试安全扫描')} trigger={['hover', 'focus']}>
              <Button type="text" size="small" aria-label={t('重试安全扫描')} icon={<RefreshCw size={16} />} disabled={busy} onClick={() => void operate(file, 'retry-scan')} />
            </Tooltip>}
            {!readOnly && onDetach && <Tooltip title={required ? requiredTitle : detachLabel} trigger={['hover', 'focus']}>
              <Button type="text" size="small" aria-label={detachLabel} icon={<Link2Off size={16} />} disabled={busy || required} title={required ? requiredTitle : undefined} onClick={() => detach(file.id)} />
            </Tooltip>}
            {!readOnly && !onDetach && <Popconfirm title={`${t('删除附件')} · ${file.originalName}`} description={t('删除后无法继续下载，历史记录和保留对象不受影响。')} okText={t('确认删除附件')} cancelText={t('取消')} okButtonProps={{ danger: true }} disabled={busy || required} onConfirm={() => { if (!required) void operate(file, 'delete'); }}>
              <Button type="text" size="small" aria-label={t('删除附件')} icon={<Trash2 size={16} />} disabled={busy || required} title={required ? requiredTitle : t('删除附件')} danger />
            </Popconfirm>}
          </div>
        </li>;
      })}</ul>}
      {staleReferences.length > 0 && <Space wrap>
        {staleReferences.map(id => <Button key={id} type="text" size="small" icon={<Link2Off size={16} />} disabled={busy} onClick={() => detach(id)}>{staleDetachLabel}</Button>)}
      </Space>}
    </Space>
    {previewFile && <AttachmentPreviewDialog file={previewFile} downloadUrl={downloadUrl} downloading={busy} onDownload={() => operate(previewFile, 'download')} onClose={() => setPreview(undefined)} onDenied={reportError} zoomable={zoomablePreview} />}
    {stagedPreview && <AttachmentPreviewDialog key={stagedPreviewId} localFile={stagedPreview} onClose={() => setStagedPreviewId(undefined)} />}
    {!readOnly && cameraOpen && <AttachmentCameraDialog preserveOriginal={preserveOriginal} onClose={() => setCameraOpen(false)} onConfirm={photo => { setCameraOpen(false); void upload(photo, true); }} />}
  </Card>;
}

function AttachmentScanStatus({ file }: { file: Attachment }) {
  const { t } = useLanguage();
  const [Icon, tone, label] = canDownloadAttachment(file) ? [CircleCheck, 'success', '扫描通过，可作为证据'] as const
    : file.scanStatus === 'PENDING' ? [Clock, 'warning', '等待安全扫描'] as const
      : file.scanStatus === 'WAITING_UPLOAD' ? [Upload, 'warning', '等待上传完成'] as const
        : file.scanStatus === 'EXPIRED' ? [TimerOff, 'muted', '上传已过期'] as const
          : file.scanStatus === 'ERROR' ? [CircleAlert, 'warning', '扫描暂不可用，附件仍隔离'] as const
            : [CircleX, 'danger', '扫描未通过，附件已隔离'] as const;
  return <Tooltip title={t(label)} trigger={['hover', 'focus']}>
    <span className={`attachment-panel__scan attachment-panel__scan--${tone}`} role="img" aria-label={t(label)} tabIndex={0}>
      <Icon size={16} aria-hidden="true" /><span className="attachment-panel__sr-only" aria-hidden="true">{t(label)}</span>
    </span>
  </Tooltip>;
}
