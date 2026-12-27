import { squareBitmap } from '../../lib/coverBitmap';
import { coversBack, hostOf, lane, waitForCover, type Host } from '../../lib/coverRetry';
import { coverAt } from '../../lib/coverSize';
import { nearUrl } from './covers';

/**
 * 穿行第二版的封面贴图：一张 256×256 × LAYERS 层的纹理数组，按最近使用分配层。
 * 先用取色时下过的小图顶上（浏览器缓存里有，立刻有图），约 300px 的大图到了再替换。
 *
 * 不卡帧的做法（2026-11-27 实测：一首歌开头几秒要上几十张封面，同步解码 + 整个数组重算 mipmap 会把帧耗时推到 5ms 以上）：
 *   - 图片在后台线程解码、裁成正方形、缩到 256（lib/coverBitmap.ts），不占主线程，也不借显卡画布倒手；
 *   - 每帧最多上传 2 张，上传 ImageBitmap 很快；
 *   - mipmap 只给这一层单独生成（逐级 blitFramebuffer 缩一半），不碰其他层。
 * 圆角、柔化（降饱和与亮度）、内侧亮边都在着色器里做，这里只放原图。
 */
const SIZE = 256;
const LEVELS = 9;
const LAYERS = 128;
const CONCURRENCY = 12;

interface Entry {
  layer: number;
  used: number;
  /** 0 = 还没图，1 = 小图，2 = 大图 */
  q: 0 | 1 | 2;
  /** 小图（1）、大图（2）各取到哪一步：0 没请求，1 排队或下载中，2 好了，3 失败 */
  st: Record<1 | 2, 0 | 1 | 2 | 3>;
  /** 这首歌里已经为它等过一回再试；叫它就不等了 */
  unwait?: () => void;
}

interface Load {
  url: string;
  q: 1 | 2;
}

interface Queued extends Load {
  host: Host;
  /** 哪一帧排进来的 */
  at: number;
  /** 已经有小的顶着（或小的正在取），这张只是换清楚一点 */
  extra: boolean;
}

interface Upload extends Load {
  bmp: ImageBitmap;
}

const srcOf = (l: Load) => (l.q === 1 ? coverAt(l.url, 'mini') : nearUrl(l.url));

export class CoverTextures {
  readonly tex: WebGLTexture;
  private map = new Map<string, Entry>();
  private free: number[] = [];
  private owner: (string | null)[] = new Array(LAYERS).fill(null);
  private uploads: Upload[] = [];
  private loading: Queued[] = [];
  private road = lane(CONCURRENCY);
  /** 上一次没答话的图床 */
  private silent = new Set<Host>();
  private dead = false;
  private readFb: WebGLFramebuffer | null;
  private drawFb: WebGLFramebuffer | null;
  /** 逐层 blit 生成 mipmap 失败过（个别驱动），退回整组 generateMipmap */
  private blitOk = true;
  private blitChecked = false;

  constructor(private gl: WebGL2RenderingContext) {
    const tex = gl.createTexture();
    if (!tex) throw new Error('createTexture failed');
    this.tex = tex;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, LEVELS, gl.RGBA8, SIZE, SIZE, LAYERS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // 内倾的封面是斜着看的：各向异性过滤让斜面不糊
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
    for (let i = LAYERS - 1; i >= 0; i--) this.free.push(i);
    this.readFb = gl.createFramebuffer();
    this.drawFb = gl.createFramebuffer();
  }

  /** 这张封面在纹理数组里的层；还没有图返回 -1（调用方先画占位色）。frame 用来按最近使用淘汰。 */
  layerOf(url: string, frame: number): number {
    let e = this.map.get(url);
    if (!e) {
      e = { layer: -1, used: frame, q: 0, st: { 1: 0, 2: 0 } };
      this.map.set(url, e);
    }
    e.used = frame;
    if (e.st[2] === 0) {
      const two = coverAt(url, 'mini') !== nearUrl(url); // 认不出的平台两种地址一样，只取一次
      if (e.q === 0 && e.st[1] === 0 && two) this.request(e, { url, q: 1 }, frame, false);
      // 近处另有高清版的（YouTube）：小图到了再要。不是每张都有，没有就用小图
      if (e.q || nearUrl(url) === coverAt(url, 'mid')) this.request(e, { url, q: 2 }, frame, two);
    }
    return e.q ? e.layer : -1;
  }

  private request(e: Entry, l: Load, at: number, extra: boolean): void {
    e.st[l.q] = 1;
    this.loading.push({ ...l, host: hostOf(l.url), at, extra });
  }

  /**
   * 取图，每帧叫一次。一家不通时它的留在队里慢慢探，别家照取。
   * 先让每张都有图，再换清楚的；刚进画面的先取（等得最久的快飞出去了，网慢时取到也来不及看）；同一帧进来的照叫的次序：主角封面，再从近到远。
   */
  private pumpLoads(frame: number): void {
    this.loading.sort((a, b) => +a.extra - +b.extra || b.at - a.at);
    this.loading = this.loading.filter((l) => {
      const e = this.map.get(l.url)!;
      if (e.q >= l.q) e.st[l.q] = 2; // 大图已经上了，小图不用再取
      else if (e.used < frame) e.st[l.q] = 0; // 这一帧没画到：不取了，再画到时重新排
      else if (this.road.free(l.host)) void this.load(l, e);
      else return true;
      return false;
    });
  }

  private async load({ host, ...l }: Queued, e: Entry): Promise<void> {
    const arrive = this.road.go(host);
    let replied = true;
    const bmp = await squareBitmap(srcOf(l), SIZE).catch((err: Error) => {
      replied = err.name !== 'TypeError' && err.name !== 'TimeoutError'; // 别的错是没有这张图、图坏了，图床是通的
      return null;
    });
    arrive(replied);
    if (!replied) this.silent.add(host);
    // 又通了：别处等着的都试试。不看 host.up，等着再试的死链接会把它改来改去
    else if (this.silent.delete(host)) coversBack();
    if (this.dead) return bmp?.close();
    e.st[l.q] = bmp ? 2 : 3;
    if (bmp) this.uploads.push({ ...l, bmp });
    // 没取到：等封面能取到了再要。每首歌只等一回，有的封面本来就没有大图，不能没完没了
    else e.unwait ??= waitForCover(l.url, () => this.forgive(e));
  }

  /** 失败的不记着，下次画到再取。 */
  private forgive(e: Entry): void {
    for (const q of [1, 2] as const) if (e.st[q] === 3) e.st[q] = 0;
  }

  private allocLayer(frame: number): number {
    const f = this.free.pop();
    if (f !== undefined) return f;
    // 没空层：淘汰最久没用、且这两帧没画到的
    let best = -1;
    let bestUsed = Infinity;
    for (const e of this.map.values()) {
      if (e.layer >= 0 && e.used < frame - 2 && e.used < bestUsed) {
        best = e.layer;
        bestUsed = e.used;
      }
    }
    if (best < 0) return -1;
    const old = this.owner[best];
    if (old) {
      const oe = this.map.get(old);
      if (oe) {
        oe.layer = -1;
        oe.q = 0;
        // 被淘汰的下次用到时重新取（浏览器缓存里还有，很快）。大图没取到的也要放开，不然小图没了就再也不画
        for (const q of [1, 2] as const) if (oe.st[q] !== 1) oe.st[q] = 0;
      }
    }
    return best;
  }

  /** 这一层的 mipmap：逐级缩一半（只动这一层） */
  private mipLayer(layer: number): void {
    const gl = this.gl;
    if (!this.blitOk || !this.readFb || !this.drawFb) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.drawFb);
    for (let l = 0; l + 1 < LEVELS; l++) {
      const s = SIZE >> l;
      const s2 = Math.max(1, s >> 1);
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, l, layer);
      gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, l + 1, layer);
      gl.blitFramebuffer(0, 0, s, s, 0, 0, s2, s2, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    // 只在第一次检查（getError 会让 CPU 等显卡）
    if (!this.blitChecked) {
      this.blitChecked = true;
      if (gl.getError() !== gl.NO_ERROR) this.blitOk = false;
    }
  }

  /** 每帧画完调用：把这一帧要的图排去取；上传至多 max 张（大图优先），并生成这些层的 mipmap。 */
  pump(frame: number, max = 2): number {
    this.pumpLoads(frame);
    if (!this.uploads.length) return 0;
    const gl = this.gl;
    let n = 0;
    // 大图优先（pop 取末尾）
    this.uploads.sort((a, b) => a.q - b.q);
    while (n < max && this.uploads.length) {
      const up = this.uploads.pop()!;
      const e = this.map.get(up.url);
      if (!e || e.q >= up.q) {
        up.bmp.close();
        continue;
      }
      if (e.layer < 0) {
        e.layer = this.allocLayer(frame);
        if (e.layer < 0) {
          up.bmp.close();
          continue;
        }
        this.owner[e.layer] = up.url;
      }
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
      try {
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, e.layer, SIZE, SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, up.bmp);
        e.q = up.q;
        this.mipLayer(e.layer);
        n++;
      } catch {
        // 传不上去：放弃这张（占位色顶着）
        e.st[2] = 3;
      }
      up.bmp.close();
    }
    if (n && !this.blitOk) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    }
    return n;
  }

  stats(): { layers: number; ready: number; queued: number } {
    let ready = 0;
    for (const e of this.map.values()) if (e.q) ready++;
    return { layers: LAYERS - this.free.length, ready, queued: this.uploads.length + this.loading.length };
  }

  /** 切歌复用纹理数组：取消旧歌未开始的排队、释放待上传队列并回退未落盘状态、重置 LRU 帧号基准。 */
  resetForSong(): void {
    for (const l of this.loading) this.map.get(l.url)!.st[l.q] = 0;
    this.loading.length = 0;
    for (const u of this.uploads) {
      u.bmp.close();
      const e = this.map.get(u.url);
      if (e && e.q < u.q) e.st[u.q] = 0;
    }
    this.uploads.length = 0;
    // 新歌 frameNo 从 0 重新计数：把旧歌的 used 归位到 -10，确保 allocLayer(frame) 的 `e.used < frame - 2` 立即生效；
    // 同时清理不再占层且无在途下载的陈旧条目，避免长时间切歌 map 无限膨胀
    for (const [url, e] of this.map) {
      e.unwait?.();
      e.unwait = undefined;
      if (e.layer < 0 && e.st[1] !== 1 && e.st[2] !== 1) {
        this.map.delete(url);
        continue;
      }
      e.used = -10;
      this.forgive(e);
    }
  }

  /** 不再取图（不碰显卡，上下文丢了也能叫）。等着再试的要取消，不然它们会一直拿着这整块画布。 */
  stop(): void {
    this.dead = true;
    for (const u of this.uploads) u.bmp.close();
    for (const e of this.map.values()) e.unwait?.();
    this.map.clear();
    this.uploads = [];
    this.loading = [];
  }

  dispose(): void {
    this.stop();
    this.gl.deleteTexture(this.tex);
    this.gl.deleteFramebuffer(this.readFb);
    this.gl.deleteFramebuffer(this.drawFb);
  }
}
