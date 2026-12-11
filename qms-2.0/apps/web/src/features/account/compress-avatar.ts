export const maxAvatarSourceBytes = 20 * 1024 * 1024;
const maxAvatarImageBytes = 100 * 1024;
const imageSignatures: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};

export async function compressAvatar(file: File): Promise<File> {
  const signature = imageSignatures[file.type];
  if (!signature) throw new Error('Unsupported avatar image format');
  const header = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
  if (!signature.every((byte, index) => header[index] === byte)) throw new Error('Invalid avatar image format');
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context || !image.width || !image.height) throw new Error('Avatar image cannot be drawn');

    for (const longEdge of [256, 192, 128]) {
      const scale = Math.min(1, longEdge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type, 0.85));
      if (encoded?.type === file.type && encoded.size > 0 && encoded.size <= maxAvatarImageBytes) {
        const extension = file.type === 'image/png' ? 'png' : 'jpg';
        return new File([encoded], `avatar.${extension}`, { type: encoded.type });
      }
    }
    throw new Error('Avatar image cannot be encoded within the upload size');
  } finally {
    image.close();
  }
}
