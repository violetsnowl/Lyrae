import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_COVER_SCHEME = 'localcover';
const PREFIX = `${LOCAL_COVER_SCHEME}://c/`;
const FILE = /^[0-9a-f]{40}\.(jpg|png|webp|gif|bmp)$/;
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };
/** 小于这个大小的封面原样存，更大的才值得缩。 */
const SHRINK_BYTES = 400 * 1024;
const MAX_AGE_MS = 30 * 24 * 3600_000;

/** 按文件头认图片类型：标签里写的格式常有错（image/jpg、JPG，甚至是一个网址）。 */
function imageExt(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 4).toString('latin1') === '\x89PNG') return 'png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.subarray(0, 3).toString('latin1') === 'GIF') return 'gif';
  if (b.subarray(0, 2).toString('latin1') === 'BM') return 'bmp';
  return '';
}

/**
 * 本地音乐的内嵌封面：按内容存成 userData/local-covers/<哈希>.<扩展名>，曲目里只放一个短地址 localcover://c/<文件名>。
 * 图片不能编码进曲目：曲目会随会话保存，每次换歌都整份重写，二十几首就会卡顿。同一张专辑的封面只存一份。
 */
export class LocalCovers {
  /** shrink：把过大的图缩成 JPEG，缩不了就返回 null（由主进程用 nativeImage 实现）。 */
  constructor(private dir: string, private shrink: (data: Buffer) => Buffer | null = () => null) {}

  /** 存下一张封面，返回界面用的地址；不是图片或写不进去时返回空串。 */
  async save(data: Uint8Array | undefined): Promise<string> {
    if (!data?.length) return '';
    const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const ext = imageExt(raw);
    if (!ext) return '';
    const hash = createHash('sha1').update(raw).digest('hex');
    try {
      for (const name of new Set([`${hash}.jpg`, `${hash}.${ext}`])) {
        const now = new Date();
        if (await fs.promises.utimes(path.join(this.dir, name), now, now).then(() => true, () => false)) return PREFIX + name;
      }
      const small = raw.length > SHRINK_BYTES ? this.shrink(raw) : null;
      const name = `${hash}.${small ? 'jpg' : ext}`;
      await fs.promises.mkdir(this.dir, { recursive: true });
      const tmp = path.join(this.dir, `${name}.${process.pid}.tmp`);
      await fs.promises.writeFile(tmp, small ?? raw);
      await fs.promises.rename(tmp, path.join(this.dir, name));
      return PREFIX + name;
    } catch {
      return '';
    }
  }

  /** 清掉这次导入没用到、且一个月没被用过的封面。 */
  async prune(used: Iterable<string>): Promise<void> {
    const keep = new Set([...used].map((u) => u.slice(PREFIX.length)));
    const names = await fs.promises.readdir(this.dir).catch(() => [] as string[]);
    for (const name of names) {
      if (keep.has(name)) continue;
      const file = path.join(this.dir, name);
      const stat = await fs.promises.stat(file).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > MAX_AGE_MS) await fs.promises.unlink(file).catch(() => {});
    }
  }

  /** localcover:// 协议：只认自己存的文件名，不接受任何路径。 */
  async handle(request: Request): Promise<Response> {
    const name = request.url.startsWith(PREFIX) ? request.url.slice(PREFIX.length) : '';
    const ext = FILE.exec(name)?.[1];
    const body = ext ? await fs.promises.readFile(path.join(this.dir, name)).catch(() => null) : null;
    if (!ext || !body) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(body), {
      headers: {
        'Content-Type': MIME[ext]!,
        'Cache-Control': 'private, max-age=31536000, immutable',
        // 取色和穿行贴图都用 crossOrigin 加载封面
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
}
