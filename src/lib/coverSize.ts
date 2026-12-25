/**
 * 封面取多大（#481）。平台给每张封面都备了大大小小好几份，尺寸写在地址里，每家写法不同；这里是唯一认这些写法的地方，前后端共用。
 * 只看地址，不看这首歌是哪家的：合并歌单里，没有封面的歌会借另一家的用。
 *
 * - raw：最大的那张，听音空间最先问它的实际像素（main/services/coverService.ts）。
 * - big：听音空间够用、又比 raw 小得多的一档。
 * - card：歌曲的 `cover` 存的就是它。星云默认视角下最大的卡片约 360 个屏幕像素（1600×900、1.5 倍屏）。
 *   放到最大时约 880，这时比原图略软；为它让每张卡都下更大的不值，QQ、网易云的 500 也是这样。
 * - large：放得大的地方比 `card` 再清楚一档，不是每张都有，要能退回来（coverLarge.ts）。只有 YouTube 分两张。
 * - mid：穿行的贴图（256 像素）、歌单栏的歌单封面。
 * - mini：取代表色、星云缩小后的小封面。
 *
 * 认不出的原样返回。
 */
export type CoverUse = 'raw' | 'big' | 'large' | 'card' | 'mid' | 'mini';

const square = (n: string) => `${n}x${n}`;

/** 尺寸写在哪、怎么写、各种用处取哪一档；没列的不动，平台给的就合适（或者没有更大的）。都是实际取过、图床确实有的档位。 */
const HOSTS: { at: RegExp; write?: (size: string) => string; size: Partial<Record<CoverUse, string>> }[] = [
  // QQ：不带 R…x… 就是原图
  { at: /(?<=y\.gtimg\.cn\/.*T\d{3})(?:R\d+x\d+)?(?=M\d{3})/, write: (n) => n && `R${n}x${n}`, size: { raw: '', big: '800', mid: '300', mini: '90' } },
  // 网易云：不带尺寸就是原图。带 imageView 的歌单封面上叠了字，不动。后顾放在 $ 后面，不然每个位置都要往回扫一遍
  { at: /(?:\?param=\d+y\d+)?$(?<=\.music\.126\.net\/[^?]*(?:\?param=\d+y\d+)?)/, write: (n) => n && `?param=${n}y${n}`, size: { raw: '', big: '1000', mid: '200', mini: '48' } },
  // 酷狗歌手头像（没有专辑图的歌用它）：0 档只有 52 像素，1000 才是最大的
  { at: /(?<=\.kugou\.com\/.*softhead\/)(?:\{size\}|\d{1,4})(?=\/)/, size: { raw: '1000', big: '1000', card: '600', mid: '400', mini: '100' } },
  // 酷狗专辑图、歌单图：0 档是原图，常见两三千像素
  { at: /\{size\}|(?<=\.(?:kugou|kgimg)\.com\/(?:stdmusic|soft\/collection|custom)\/)\d{1,4}(?=\/)/, size: { raw: '0', big: '1000', card: '600', mid: '400', mini: '100' } },
  // 汽水（原图的写法完全不同，见 coverService.ts）
  { at: /(?<=~c5_)\d+x\d+/, write: square, size: { mid: '300', mini: '100' } },
  // Spotify 的尺寸是一段编号：b273 = 640，1e02 = 300，4851 = 64
  { at: /(?<=\.scdn\.co\/image\/ab67616d0000)[0-9a-f]{4}/, size: { mid: '1e02', mini: '4851' } },
  // 酷我、波点
  { at: /(?<=\/albumcover\/)\d+(?=\/)/, size: { mid: '300', mini: '120' } },
  // Apple：没有原图的地址，1000 够听音空间用
  { at: /(?<=\.mzstatic\.com\/.*\/)\d+x\d+(?=[a-z0-9-]*\.(?:jpe?g|png|webp)$)/i, write: square, size: { raw: '1000', big: '1000', card: '600', mid: '300', mini: '100' } },
  // YouTube 是视频封面：4:3 的几档（hqdefault、sddefault）上下带黑边；320×180 的 mqdefault 每个视频都有、没有黑边，居中裁成方形正好是专辑图。
  // 1280×720 的老视频没有
  {
    at: /(?<=\/\/i[1-4]?\.ytimg\.com\/)vi(?:_webp)?\/([\w-]+)\/(?:default|mqdefault|hqdefault|sddefault|hq720|maxresdefault)\.(?:jpg|webp)(?:\?.*)?$/,
    write: (n) => `vi/$1/${n}.jpg`,
    size: { raw: 'maxresdefault', big: 'maxresdefault', large: 'maxresdefault', card: 'mqdefault', mid: 'mqdefault', mini: 'mqdefault' },
  },
];

export function coverAt(url: string, use: CoverUse): string {
  if (!/^https?:/.test(url)) return url;
  const host = HOSTS.find((h) => h.at.test(url));
  const size = host?.size[use];
  return size === undefined ? url : url.replace(host!.at, host!.write?.(size) ?? size);
}
