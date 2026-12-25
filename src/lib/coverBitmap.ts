import { GIVE_UP } from './coverRetry';

/**
 * 取一张封面，居中裁成正方形、缩到 size × size。下载、解码、缩放都在浏览器的后台线程里做完，拿到的是放在内存里的位图，
 * 主线程只在上传贴图时用一下。
 *
 * 别换回「<img> 载入 + 画布 / createImageBitmap(img)」：那样解码占主线程，每缩一次还要在显卡上新建一块小图。
 * 穿行换一首歌会来五六十张新封面，三百多次零碎提交能把显卡进程占满两百多毫秒，页面跟着掉到 60 帧（#475 实测）。
 */
export async function squareBitmap(url: string, size: number): Promise<ImageBitmap> {
  const res = await fetch(url, { signal: AbortSignal.timeout(GIVE_UP) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const how: ImageBitmapOptions = { resizeQuality: 'high', premultiplyAlpha: 'premultiply' };
  // 先按高缩；竖图这样缩出来不够宽，改按宽缩
  let bmp = await createImageBitmap(blob, { ...how, resizeHeight: size });
  if (bmp.width < size) {
    bmp.close();
    bmp = await createImageBitmap(blob, { ...how, resizeWidth: size });
  }
  if (bmp.width === size && bmp.height === size) return bmp;
  const square = await createImageBitmap(bmp, (bmp.width - size) >> 1, (bmp.height - size) >> 1, size, size);
  bmp.close();
  return square;
}

/** 居中裁成正方形画上去，和界面里 `object-fit: cover` 一致：横的封面（YouTube）直接画会被压扁。 */
export function drawSquare(ctx: CanvasDrawImage, img: HTMLImageElement, x: number, y: number, size: number): void {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const s = Math.min(w, h);
  ctx.drawImage(img, (w - s) / 2, (h - s) / 2, s, s, x, y, size, size);
}

type Picture = ImageBitmap | HTMLImageElement;

let last: { url: string; picture: Promise<Picture> } | null = null;

/**
 * 取色用的整张图，也在后台线程解码。换歌时背景、封面自身、歌词几处都要当前封面，同一张只取一次。
 * 后台取不到的（自选图片的 file: 地址、SVG）退回 <img>；都不行就拒绝。
 */
export function pictureOf(url: string): Promise<Picture> {
  if (last?.url === url) return last.picture;
  const picture = fetch(url)
    .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((blob) => createImageBitmap(blob))
    .catch(() => new Promise<Picture>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('cover load failed'));
      img.src = url;
    }));
  const mine = (last = { url, picture });
  // 失败不记着：断网恢复后同一张还能再取
  picture.catch(() => { if (last === mine) last = null; });
  return picture;
}
