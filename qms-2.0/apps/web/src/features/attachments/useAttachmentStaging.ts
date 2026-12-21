import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { createUploadAttempt, validateAttachmentSize, type FileResource } from './attachments';

type Entry = { id: number; file: File; attempt?: ReturnType<typeof createUploadAttempt> };

export function useAttachmentStaging(resourceType: FileResource['resourceType']) {
  const sequence = useRef(0);
  const queue = useRef<Entry[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [uploading, setUploading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const running = useRef(false);
  const target = useRef<string>(undefined);
  const lifetime = useRef<AbortController>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const unsubscribe = useWorkTabsStore.subscribe((state, previous) => {
      if (state.sessionScope === previous.sessionScope) return;
      controller.abort();
      queue.current = [];
      setEntries([]);
      setUploading(false);
    });
    return () => { unsubscribe(); controller.abort(); };
  }, []);

  function add(file: File) {
    if (running.current || lifetime.current?.signal.aborted) return;
    validateAttachmentSize(file);
    queue.current = [...queue.current, { id: sequence.current++, file }];
    setEntries(queue.current);
  }

  function remove(id: number) {
    if (running.current) return;
    queue.current = queue.current.filter(entry => entry.id !== id);
    setEntries(queue.current);
  }

  async function upload(resource: FileResource, callerSignal?: AbortSignal, onUploaded?: (fileId: string) => void) {
    const owner = lifetime.current!.signal;
    const signal = callerSignal ? AbortSignal.any([owner, callerSignal]) : owner;
    signal.throwIfAborted();
    if (running.current || preparingRef.current) throw new Error('FILE_STAGING_BUSY');
    if (resource.resourceType !== resourceType || !resource.resourceId || target.current && target.current !== resource.resourceId) throw new Error('FILE_STAGING_TARGET_INVALID');
    if (!queue.current.length) return;
    target.current = resource.resourceId;
    running.current = true;
    setUploading(true);
    try {
      for (const entry of queue.current) {
        signal.throwIfAborted();
        entry.attempt ??= createUploadAttempt(resource, entry.file);
        const receipt = await entry.attempt.run(undefined, signal).catch(cause => {
          if (cause instanceof ApiError && cause.status === 409 && ['FILE_UPLOAD_EXPIRED', 'CONCURRENCY_CONFLICT'].includes(cause.code)) entry.attempt = undefined;
          throw cause;
        });
        signal.throwIfAborted();
        if (receipt.resourceType !== resource.resourceType || receipt.resourceId !== resource.resourceId) throw new Error('FILE_STAGING_TARGET_INVALID');
        queue.current = queue.current.filter(item => item !== entry);
        setEntries(queue.current);
        onUploaded?.(receipt.id);
      }
    } finally {
      running.current = false;
      if (!owner.aborted) setUploading(false);
    }
  }

  function preparingChanged(value: boolean) {
    preparingRef.current = value;
    setPreparing(value);
  }

  return { resourceType, entries, add, remove, preparing, preparingChanged, uploading, hasFiles: entries.length > 0, upload };
}

export type AttachmentStaging = ReturnType<typeof useAttachmentStaging>;
