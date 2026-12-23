const photoResources = new Set([
  'supplier-incoming', 'supplier-audit-record', 'process-defect', 'process-shipment-report',
  'CustomerComplaint', 'customer-complaint-analysis', 'new-product-early-flow',
  'process-eight-d', 'customer-eight-d', 'new-product-eight-d', 'supplier-quality',
  'supplier-eight-d-supplement', 'supplier-eight-d-disclosure',
  'material-analysis-photo',
]);

export const supportsEvidencePhotoCompression = (resourceType: string) => photoResources.has(resourceType);

function pngDimensions(bytes: DataView, fileSize: number) {
  if (bytes.byteLength < 33 || bytes.getUint32(0) !== 0x89504e47 || bytes.getUint32(4) !== 0x0d0a1a0a
    || bytes.getUint32(8) !== 13 || bytes.getUint32(12) !== 0x49484452) return;
  for (let offset = 33; offset + 8 <= bytes.byteLength;) {
    const size = bytes.getUint32(offset);
    const type = bytes.getUint32(offset + 4);
    offset += size + 12;
    if (offset > fileSize || type === 0x6163544c) return;
    if (type === 0x49444154) return { width: bytes.getUint32(16), height: bytes.getUint32(20) };
  }
}

function jpegDimensions(bytes: DataView) {
  if (bytes.byteLength < 4 || bytes.getUint16(0) !== 0xffd8) return;
  for (let offset = 2; offset + 4 <= bytes.byteLength;) {
    if (bytes.getUint8(offset++) !== 0xff) return;
    while (offset < bytes.byteLength && bytes.getUint8(offset) === 0xff) offset++;
    if (offset + 3 > bytes.byteLength) return;
    const marker = bytes.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9) return;
    const size = bytes.getUint16(offset);
    if (size < 2 || offset + size > bytes.byteLength) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      return { width: bytes.getUint16(offset + 5), height: bytes.getUint16(offset + 3) };
    }
    offset += size;
  }
}

export async function compressEvidencePhoto(file: File, signal: AbortSignal): Promise<File> {
  if (file.type !== 'image/jpeg' && file.type !== 'image/png' || file.size < 3 || file.size > 25 * 1024 * 1024) return file;
  try {
    const header = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    const source = file.type === 'image/png' ? pngDimensions(header, file.size) : jpegDimensions(header);
    if (!source?.width || !source.height || source.width * source.height > 24_000_000 || signal.aborted) return file;
    if (Math.max(source.width, source.height) <= 2560 && (file.type === 'image/png' || file.size < 512 * 1024)) return file;
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
      if (signal.aborted) return file;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return file;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type, 0.88));
      return blob && blob.type === file.type && blob.size > 0 && blob.size < file.size
        ? new File([blob], file.name, { type: file.type, lastModified: file.lastModified }) : file;
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
