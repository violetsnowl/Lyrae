/**
 * 整合歌单自定义封面前端预处理：
 * 将用户选中的本地图片居中裁方并缩放到 512×512，输出轻量 WebP（或降级 JPEG）Data URL（通常 25–60 KB）。
 */
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const TARGET_SIZE = 512;
const MAX_DATA_URL_LEN = 420 * 1024;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取所选图片，请更换一张 PNG / JPG / WebP'));
    };
    img.src = url;
  });
}

export async function encodeSquareCover(file: File): Promise<string> {
  if (!file || !/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
    throw new Error('仅支持 PNG、JPG、WebP 或 GIF 图片');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('图片文件超过 15 MB，请选择更小的图片');
  }
  const img = await loadImage(file);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('图片尺寸无效');

  const side = Math.min(w, h);
  const sx = Math.floor((w - side) / 2);
  const sy = Math.floor((h - side) / 2);
  const outSize = Math.min(TARGET_SIZE, side);

  const canvas = document.createElement('canvas');
  canvas.width = outSize;
  canvas.height = outSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化画布处理封面');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, side, side, 0, 0, outSize, outSize);

  // 优先 WebP，浏览器不支持时退回 JPEG；超限时自动降一档质量
  let dataUrl = canvas.toDataURL('image/webp', 0.86);
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  }
  if (dataUrl.length > MAX_DATA_URL_LEN) {
    const mime = dataUrl.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
    dataUrl = canvas.toDataURL(mime, 0.72);
  }
  canvas.width = 0;
  canvas.height = 0;
  if (dataUrl.length > MAX_DATA_URL_LEN) {
    throw new Error('压缩后封面仍然偏大，请换一张图片');
  }
  return dataUrl;
}
