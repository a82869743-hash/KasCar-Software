// Photo and video helpers for the vehicle checks.
// Photos are shrunk on the phone before upload (a 12 MP photo becomes ~150 KB).
// Videos are recorded at 720p and about 700 kbps (~5 MB a minute) to save server disk.

export const MAX_VIDEO_MB = 25;

/** Shrink a photo to at most `maxSide` px on the long side, as JPEG. Falls back to the original file. */
export async function compressImage(file: File, maxSide = 1280, quality = 0.7): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // e.g. HEIC on a browser that cannot decode it: the server still accepts it
  }
}

/** A recorder MIME type this browser supports (WebM on Android/Chrome, MP4 on iPhone). */
export function pickRecorderType(): { mime: string; ext: string; fileType: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const options = [
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4', fileType: 'video/mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm', fileType: 'video/webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm', fileType: 'video/webm' },
    { mime: 'video/webm', ext: 'webm', fileType: 'video/webm' },
    { mime: 'video/mp4', ext: 'mp4', fileType: 'video/mp4' },
  ];
  return options.find((o) => MediaRecorder.isTypeSupported(o.mime)) || null;
}

export const fileSizeMb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;
