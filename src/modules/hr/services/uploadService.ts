import { getFirebaseApp, isFirebaseConfigured } from '@/lib/firebase';
import { uid } from './common';

export interface UploadResult {
  url: string;
  name: string;
}

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Gagal membaca berkas.'));
    r.readAsDataURL(blob);
  });
}

async function downscale(file: File, maxDim: number, quality: number): Promise<Blob> {
  const url = await readAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Berkas gambar tidak dapat dibaca.'));
    i.src = url;
  });
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Kompresi gagal.'))), 'image/jpeg', quality));
}

/**
 * Unggah foto/bukti.
 * Semua gambar dikompresi dan disimpan sebagai Base64 data-URL (tanpa Firebase Storage).
 * Berkas PDF di mode Firebase tetap menggunakan Firebase Storage (aturan di storage.rules),
 * atau data-URL (maks. 600 KB) di mode demo.
 */
export async function uploadFile(file: File, folder: 'employees' | 'leave', opts: { maxDim?: number } = {}): Promise<UploadResult> {
  if (!ALLOWED.includes(file.type)) throw new Error('Format berkas harus JPG, PNG, WEBP, atau PDF.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Ukuran berkas maksimal 5 MB.');
  const isImage = file.type.startsWith('image/');
  if (isImage) {
    let blob = await downscale(file, opts.maxDim ?? 1200, 0.78);
    if (blob.size > 650 * 1024) blob = await downscale(file, 900, 0.65);
    return { url: await readAsDataUrl(blob), name: file.name };
  }
  if (isFirebaseConfigured) {
    const { getStorage, ref, uploadBytes, getDownloadURL } = await import('firebase/storage');
    const r = ref(getStorage(getFirebaseApp()), `hr/${folder}/${uid()}.pdf`);
    await uploadBytes(r, file, { contentType: 'application/pdf' });
    return { url: await getDownloadURL(r), name: file.name };
  }
  if (file.size > 600 * 1024) throw new Error('Mode demo: PDF maksimal 600 KB (gunakan foto/scan JPG).');
  return { url: await readAsDataUrl(file), name: file.name };
}
