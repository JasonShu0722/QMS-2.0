import { ApiError } from '../../api/client';
import { createUploadAttempt, readAttachment, retryScanAttachment, type Attachment } from '../attachments/attachments';

export type QueuedGuidance = {
  key: string;
  selected: File;
  attempt?: ReturnType<typeof createUploadAttempt>;
  receipt?: Attachment;
};

export async function uploadRequirementGuidance(guidance: QueuedGuidance, resourceId: string, signal: AbortSignal) {
  guidance.attempt ??= createUploadAttempt({ resourceType: 'supplier-key-material-requirement', resourceId }, guidance.selected);
  if (guidance.receipt) {
    let current = await readAttachment(guidance.receipt.id, signal);
    if (current.status === 'QUARANTINED' && current.scanStatus === 'ERROR') {
      try { current = await retryScanAttachment(current); }
      catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        current = await readAttachment(current.id, signal);
      }
    }
    guidance.receipt = current;
  }
  let file = guidance.receipt ?? await guidance.attempt.run(undefined, signal);
  guidance.receipt = file;
  for (let poll = 0; file.status === 'QUARANTINED' && file.scanStatus === 'PENDING' && poll < 30; poll += 1) {
    await new Promise<void>(resolve => window.setTimeout(resolve, 1000));
    signal.throwIfAborted();
    file = await readAttachment(file.id, signal);
    guidance.receipt = file;
  }
  signal.throwIfAborted();
  if (file.status === 'AVAILABLE' && file.scanStatus === 'CLEAN' && file.resourceType === 'supplier-key-material-requirement' && file.resourceId === resourceId) return file.id;
  if (file.status === 'QUARANTINED' && file.scanStatus === 'PENDING') throw new Error('GUIDANCE_PENDING');
  if (file.status === 'QUARANTINED' && file.scanStatus === 'ERROR') throw new Error('GUIDANCE_SCAN_ERROR');
  if (file.scanStatus === 'REJECTED') throw new Error('GUIDANCE_REJECTED');
  throw new Error('GUIDANCE_UNAVAILABLE');
}
