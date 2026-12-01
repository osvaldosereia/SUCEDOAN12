// Prepara fotos tiradas pelo entregador para envio: reduz o tamanho no próprio
// celular antes de subir, para gastar pouco dado móvel e pouco armazenamento.

export const PHOTO_MAX_EDGE = 1280;
export const PHOTO_TARGET_BYTES = 300 * 1024;
export const PHOTO_QUALITIES = [0.72, 0.62, 0.52, 0.42];

export function photoTargetSize(width, height, maxEdge = PHOTO_MAX_EDGE) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error("address_photo_decode_failed");
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Tenta qualidades decrescentes até caber no alvo; se nenhuma couber, fica com a menor.
export async function encodeUnderTarget(encode, targetBytes = PHOTO_TARGET_BYTES, qualities = PHOTO_QUALITIES) {
  let smallest = null;
  for (const quality of qualities) {
    const blob = await encode(quality);
    if (!blob) continue;
    if (!smallest || blob.size < smallest.size) smallest = blob;
    if (blob.size <= targetBytes) return blob;
  }
  if (!smallest) throw new Error("address_photo_compression_failed");
  return smallest;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("address_photo_decode_failed")); };
    image.src = url;
  });
}

export async function compressPhoto(file) {
  if (!file || !/^image\//i.test(file.type || "")) throw new Error("address_photo_type_invalid");
  const image = await loadImage(file);
  const size = photoTargetSize(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("address_photo_compression_failed");
  context.drawImage(image, 0, 0, size.width, size.height);
  return encodeUnderTarget((quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality)));
}
