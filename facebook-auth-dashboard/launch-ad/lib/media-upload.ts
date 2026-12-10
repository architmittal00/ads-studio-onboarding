'use client';
import { apiGet, apiPost, apiPostBytes } from './client-api';

// Uploading one image or video to an ad account's library, outside any form. Shared by the Bulk Launch Ads page; the single-ad
// upload (components/AdMediaSection.tsx) uses frameOf / measure from here too.

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 1_000_000_000;
/** Meta's own limit for an image in the ad library. Over the server's request size an image goes through temporary storage instead. */
export const MAX_IMAGE_UPLOAD_BYTES = 30 * 1024 * 1024;
const VIA_SERVER_BYTES = 3_300_000;
// Each piece goes through this app's server, which accepts up to 4.5 MB per request.
const CHUNK = 4_000_000;

export type Ratio = '1:1' | '4:5' | '9:16' | '16:9';
const RATIO_VALUE: Record<Ratio, number> = { '1:1': 1, '4:5': 0.8, '9:16': 9 / 16, '16:9': 16 / 9 };

/** The standard ad size closest to these dimensions. */
export function closestRatio(w: number, h: number): Ratio {
  if (!(w > 0 && h > 0)) return '1:1';
  const r = w / h;
  return (Object.keys(RATIO_VALUE) as Ratio[]).sort((a, b) => Math.abs(RATIO_VALUE[a] - r) - Math.abs(RATIO_VALUE[b] - r))[0];
}

/** A JPEG frame from about a third of the way into the video (Meta needs a thumbnail for video ads). */
export function frameOf(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 3) / 3); };
    v.onseeked = () => {
      const scale = Math.min(1, 1280 / Math.max(v.videoWidth || 1, v.videoHeight || 1));
      const c = document.createElement('canvas');
      c.width = Math.round((v.videoWidth || 640) * scale); c.height = Math.round((v.videoHeight || 640) * scale);
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    v.onerror = () => reject(new Error('This video can’t be read in the browser. Use an MP4 (H.264) or MOV file.'));
  });
}

/** Width and height of an image or video file (null if the browser can't read it). */
export async function measure(file: File): Promise<{ w: number; h: number } | null> {
  try {
    if (file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      return await new Promise((res) => {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.onloadedmetadata = () => { res({ w: v.videoWidth, h: v.videoHeight }); URL.revokeObjectURL(url); };
        v.onerror = () => { res(null); URL.revokeObjectURL(url); };
        v.src = url;
      });
    }
    const bmp = await createImageBitmap(file);
    const r = { w: bmp.width, h: bmp.height };
    bmp.close();
    return r;
  } catch { return null; }
}

const readDataUrl = (file: Blob): Promise<string> => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result));
  r.onerror = () => rej(new Error('Could not read the file'));
  r.readAsDataURL(file);
});

/** An image over the 3 MB limit, re-saved as a JPEG (longest side 2048 px at most) that fits. Null if it can't be made to fit. */
async function shrinkImage(file: File): Promise<Blob | null> {
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  for (let attempt = 0; attempt < 4; attempt++) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    if (!ctx) break;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // a PNG's transparency becomes white in a JPEG
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    for (const q of [0.9, 0.8, 0.7]) {
      const blob: Blob | null = await new Promise((res) => c.toBlob(res, 'image/jpeg', q));
      if (blob && blob.size <= MAX_IMAGE_BYTES * 0.95) { bmp.close(); return blob; }
    }
    scale *= 0.75;
  }
  bmp.close();
  return null;
}

/** A small JPEG (longest side 960 px) to show the image on a card and in the preview. */
async function previewOf(file: Blob): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 960 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    if (!ctx) { bmp.close(); return readDataUrl(file); }
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.82);
  } catch { return readDataUrl(file); }
}

// Whether the server can take a video straight from the browser to temporary storage (the fast way). Asked once.
let directVideo: Promise<boolean> | null = null;
const canGoDirect = () => (directVideo ||= apiGet<{ directVideo: boolean }>('media-config').then((c) => !!c.directVideo).catch(() => false));

export interface UploadedMedia {
  imageHash: string;
  /** What to show as the preview: the image itself, or the video's thumbnail */
  imageUrl: string;
  imageName: string;
  videoId: string;
  /** Videos are processed by Meta before they can be used: 'processing' until Meta says ready */
  videoStatus: '' | 'processing';
  videoUrl: string;
  w: number;
  h: number;
  /** A big image that was made smaller to fit Meta's upload limit */
  resized: boolean;
  /** A video sent through temporary storage: the link to remove once Meta has processed it */
  tempUrl: string;
}

/** The reason a file can't be used, or null. */
export function refuseFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (/^video\/(mp4|quicktime)$/.test(file.type)) return file.size > MAX_VIDEO_BYTES ? 'Video must be under 1 GB.' : null;
  if (/^image\/(jpeg|png)$/.test(file.type)) return file.size > MAX_IMAGE_UPLOAD_BYTES ? 'Image must be under 30 MB.' : null;
  return 'Use a JPG or PNG image, or an MP4 or MOV video.';
}

/** Uploads one image or video to the ad account. `onProgress` gets 0..1 for a video. Throws a readable message on failure. */
export async function uploadMedia(file: File, accountId: string, onProgress?: (fraction: number) => void): Promise<UploadedMedia> {
  const refused = refuseFile(file);
  if (refused) throw new Error(refused);
  const dims = (await measure(file)) || { w: 0, h: 0 };

  if (file.type.startsWith('video/')) {
    const local = URL.createObjectURL(file);
    const thumb = await frameOf(local);
    // The thumbnail goes up while the video does.
    const thumbUp = apiPost<{ hash: string; url: string }>('upload-image', { account: accountId, name: `${file.name}-thumbnail.jpg`, bytes: thumb.split(',')[1] });
    const done = async (videoId: string, tempUrl: string): Promise<UploadedMedia> => {
      const img = await thumbUp;
      onProgress?.(1);
      return { imageHash: img.hash, imageUrl: thumb, imageName: file.name, videoId, videoStatus: 'processing', videoUrl: local, w: dims.w, h: dims.h, resized: false, tempUrl };
    };

    // Fast way: the browser sends the file to temporary storage in parallel pieces and Meta fetches it from there.
    if (await canGoDirect()) {
      try {
        const { upload } = await import('@vercel/blob/client');
        const safe = file.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'video.mp4';
        const stored = await upload(`launch-ad/${safe}`, file, { access: 'public', handleUploadUrl: '/api/launch-ad/media-token', multipart: true, contentType: file.type, onUploadProgress: (p) => onProgress?.(Math.min(0.95, p.percentage / 100)) });
        const v = await apiPost<{ id: string }>('upload-video', { account: accountId, phase: 'from-url', url: stored.url, name: file.name });
        return await done(v.id, stored.url);
      } catch { onProgress?.(0); /* fall back to sending it in pieces through the server */ }
    }

    const s = await apiPost<{ upload_session_id: string; video_id: string; start_offset: string; end_offset: string }>('upload-video', { account: accountId, phase: 'start', size: file.size });
    let start = Number(s.start_offset); let end = Number(s.end_offset);
    while (start < end) {
      const stopAt = Math.min(end, start + CHUNK);
      const r = await apiPostBytes<{ start_offset: string; end_offset: string }>('upload-video-chunk', { account: accountId, session: s.upload_session_id, offset: String(start) }, file.slice(start, stopAt));
      start = Number(r.start_offset); end = Number(r.end_offset);
      onProgress?.(Math.min(0.99, start / file.size));
    }
    await apiPost('upload-video', { account: accountId, phase: 'finish', session: s.upload_session_id, name: file.name });
    return done(s.video_id, '');
  }

  // A big image goes to temporary storage and the server hands it to Meta from there, so it keeps its full quality.
  if (file.size > VIA_SERVER_BYTES && (await canGoDirect())) {
    try {
      const { upload } = await import('@vercel/blob/client');
      const safe = file.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'image.jpg';
      const stored = await upload(`launch-ad/${safe}`, file, { access: 'public', handleUploadUrl: '/api/launch-ad/media-token', contentType: file.type });
      const [preview, img] = await Promise.all([previewOf(file), apiPost<{ hash: string; url: string }>('upload-image-from-url', { account: accountId, url: stored.url, name: file.name })]);
      return { imageHash: img.hash, imageUrl: preview, imageName: file.name, videoId: '', videoStatus: '', videoUrl: '', w: dims.w, h: dims.h, resized: false, tempUrl: '' };
    } catch { /* fall back to shrinking it to fit the server */ }
  }

  let blob: Blob = file;
  let resized = false;
  if (file.size > MAX_IMAGE_BYTES) {
    const small = await shrinkImage(file);
    if (!small) throw new Error('Image is over 3 MB and could not be made smaller. Use a smaller image.');
    blob = small; resized = true;
  }
  // Preview and upload at the same time; the file itself goes as raw bytes (the older base64 way is the fallback).
  const [preview, img] = await Promise.all([
    previewOf(blob),
    apiPostBytes<{ hash: string; url: string }>('upload-image-raw', { account: accountId, name: file.name }, blob).catch(async () => {
      const dataUrl = await readDataUrl(blob);
      return apiPost<{ hash: string; url: string }>('upload-image', { account: accountId, name: file.name, bytes: dataUrl.split(',')[1] });
    }),
  ]);
  return { imageHash: img.hash, imageUrl: preview, imageName: file.name, videoId: '', videoStatus: '', videoUrl: '', w: dims.w, h: dims.h, resized, tempUrl: '' };
}
