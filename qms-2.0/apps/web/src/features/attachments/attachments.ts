import type { components } from '@qms/contracts';
import { apiRequest, csrfToken } from '../../api/client';

export type Attachment = components['schemas']['FileDto'];
export type FileResource = Pick<Attachment, 'resourceType' | 'resourceId'>;
type UploadReservation = components['schemas']['FileUploadDto'];
type UploadBody = components['schemas']['InitializeFileUploadDto'];
type CompleteBody = components['schemas']['CompleteFileUploadDto'];
type MutationBody = components['schemas']['FileMutationDto'];

export function fileUrl(value: string) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('FILE_URL_INVALID');
  return url.href;
}

async function write<Result>(path: string, body?: UploadBody | CompleteBody | MutationBody, key?: string, signal?: AbortSignal) {
  const token = await csrfToken(signal);
  signal?.throwIfAborted();
  return apiRequest<Result>(path, { method: 'POST', signal, headers: { 'x-csrf-token': token, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

function readUploadedVersion(headers: Headers): string {
  const amzVersion = headers.get('x-amz-version-id');
  const cosVersion = headers.get('x-cos-version-id');
  const version = amzVersion ?? cosVersion;
  if ((amzVersion !== null && cosVersion !== null && amzVersion !== cosVersion)
    || !version || version === 'null' || version.length > 1024 || /[^\x21-\x7e]|,/.test(version)) throw new Error('FILE_UPLOAD_FAILED');
  return version;
}

export function validateAttachmentSize(file: File) {
  if (file.size < 1 || file.size > 25 * 1024 * 1024) throw new Error('FILE_SIZE_INVALID');
}

export function createUploadAttempt(resource: FileResource, selected: File) {
  const initializeKey = crypto.randomUUID();
  const completeKey = crypto.randomUUID();
  let body: UploadBody | undefined;
  let completion: { fileId: Attachment['id']; body: CompleteBody } | undefined;
  return {
    async run(observe?: (file: Attachment) => void, signal?: AbortSignal): Promise<Attachment> {
      validateAttachmentSize(selected);
      if (!body) {
        const digest = await crypto.subtle.digest('SHA-256', await selected.arrayBuffer());
        body = { ...resource, originalName: selected.name, contentType: selected.type || 'application/octet-stream', sizeBytes: selected.size,
          sha256: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
      }
      signal?.throwIfAborted();
      if (!completion) {
        const reservation = await write<UploadReservation>('/api/v1/files/uploads', body, initializeKey, signal);
        signal?.throwIfAborted();
        observe?.(reservation.file);
        const response = await fetch(fileUrl(reservation.uploadUrl), { method: 'PUT', headers: reservation.headers, body: selected, credentials: 'omit', referrerPolicy: 'no-referrer', signal });
        const requiresVersion = reservation.requiresObjectVersionId === true;
        if (!response.ok && (requiresVersion || response.status !== 412)) throw new Error('FILE_UPLOAD_FAILED');
        completion = { fileId: reservation.file.id, body: { expectedVersion: reservation.file.version,
          ...(requiresVersion ? { objectVersionId: readUploadedVersion(response.headers) } : {}) } };
      }
      const result = await write<Attachment>(`/api/v1/files/${completion.fileId}/complete`, completion.body, completeKey, signal);
      signal?.throwIfAborted();
      observe?.(result);
      return result;
    },
  };
}

export const readAttachment = (id: string, signal?: AbortSignal) => apiRequest<Attachment>(`/api/v1/files/${id}`, { signal });
export const deleteAttachment = (file: Attachment) => write<Attachment>(`/api/v1/files/${file.id}/delete`, { expectedVersion: file.version });
export const retryScanAttachment = (file: Attachment) => write<Attachment>(`/api/v1/files/${file.id}/retry-scan`, { expectedVersion: file.version }, crypto.randomUUID());
export async function attachmentDownload(id: string, signal?: AbortSignal) {
  const result = await write<components['schemas']['FileDownloadDto']>(`/api/v1/files/${id}/download`, undefined, undefined, signal);
  return fileUrl(result.url);
}
