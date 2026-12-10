import type { AccountState } from '../../lib/accounts';
import { platformName } from '../../lib/quality';
import { DOCK_PLATFORM_ORDER } from '../platforms';

/**
 * 新手引导文案（NEBULA_UI_SYSTEM §9.12，样张定稿 2026-12-08）。
 * 软件用第一人称「我」对用户说话；第一页是「欢迎来到 Lyrae」。
 * 第 1 步的说法按真实账号状态推出来（纯函数，账号一变文案就跟着换），Spotify 登录后的自检结论也在这里如实说明。
 */

export type ObPos = 'open' | 'center' | 'left' | 'right';
export type ObActKey = 'start' | 'next' | 'later' | 'more' | 'finish' | 'finish-list' | 'finish-connect';
export interface ObAct {
  label: string;
  act: ObActKey;
  kind: 'primary' | 'text';
}
export interface ObCopy {
  pos: ObPos;
  h: string;
  p?: string;
  small?: string;
  /** 小字是「正在确认…」这类进行中的状态（呼吸提示）。 */
  wait?: boolean;
  acts: ObAct[];
}

const next = (label = '下一步', kind: ObAct['kind'] = 'primary'): ObAct => ({ label, act: 'next', kind });
const REPLAY_TIP = '想再看一遍：设置 › 外观，最下面。';

export const SKIP_QUIPS = [
  '跳过的话，之后在 Lyrae 里迷路了，可不怪我哦～',
  '边上藏着的那几个地方，不看一眼，可能要找好一阵。',
  '就占你半分钟，真的。',
];
export const SKIP_TOAST = '好吧，那你自己逛逛。迷路了，就去设置里找我。';

/** 能在本平台直接出整曲的国内平台。 */
const DOMESTIC = ['netease', 'qq', 'kugou', 'kuwo', 'bodian'];

type Kind = 'direct' | 'limited' | 'checking';

function kindOf(p: string, a: AccountState | undefined): Kind {
  if (DOMESTIC.includes(p)) return 'direct';
  if (p === 'spotify') {
    if (a?.directPlay === 'checking') return 'checking';
    return a?.directPlay === 'ok' ? 'direct' : 'limited';
  }
  return 'limited';
}

/** 中文里夹英文名时两边留空格（「交给 Spotify 来放」「交给波点音乐来放」）。 */
function w(name: string): string {
  return `${/^[\x20-\x7e]/.test(name) ? ' ' : ''}${name}${/[\x20-\x7e]$/.test(name) ? ' ' : ''}`;
}
function lead(s: string): string {
  return s.replace(/^ /, '');
}
function names(list: string[]): string {
  const n = list.map(platformName);
  if (n.length <= 1) return n[0] ?? '';
  const prev = n[n.length - 2]!;
  const last = n[n.length - 1]!;
  return `${n.slice(0, -1).join('、')}${/[\x20-\x7e]$/.test(prev) ? ' ' : ''}和${/^[\x20-\x7e]/.test(last) ? ' ' : ''}${last}`;
}
const CN_NUM = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九'];

export function loggedPlatforms(accounts: Record<string, AccountState | undefined>): string[] {
  return DOCK_PLATFORM_ORDER.filter((p) => accounts[p]?.loggedIn);
}

/** 只连了某一个受限平台时，如实说明它为什么放不了整首。 */
function limitedWhy(p: string, a: AccountState | undefined): string {
  if (p === 'spotify') {
    switch (a?.directPlay) {
      case 'free':
        return 'Spotify 的歌单和歌词都带过来了。只是免费账号，在别的播放器里放不了整首。';
      case 'unsupported':
        return 'Spotify 的歌单和歌词都带过来了。只是这台电脑暂时放不了 Spotify 的整首。';
      case 'reauth':
        return 'Spotify 的歌单和歌词都带过来了。这次授权少了播放权限，在右边退出、重新授权一次就好。';
      case 'refused':
        return 'Spotify 的歌单和歌词都带过来了，但它暂时没让我直接放整首。';
      default:
        return 'Spotify 的歌单和歌词都带过来了。能不能直接放整首，这次没确认出来，播放时我会再试。';
    }
  }
  if (p === 'qishui') return '汽水的歌单和歌词都带过来了。整曲播放那条路，汽水最近暂时关上了。';
  return `${lead(w(platformName(p)))}的歌单会带过来，可它不让别人直接放它的歌。`;
}
const LIMITED_TAIL = '再连一个国内平台，我会找到同一首，接着放完整版，歌单还是你自己的。';

export interface B1State {
  /** 进入第 1 步时已经连着的平台。 */
  pre: string[];
  /** 第 1 步里最近一次新连上的平台。 */
  last: string | null;
  mode: 'ask' | 'later' | 'more';
  /** Spotify 自检超过 20 秒还没结论。 */
  late: boolean;
}

function groups(accounts: Record<string, AccountState | undefined>) {
  const all = loggedPlatforms(accounts);
  return {
    all,
    direct: all.filter((p) => kindOf(p, accounts[p]) === 'direct'),
    limited: all.filter((p) => kindOf(p, accounts[p]) === 'limited'),
    checking: all.filter((p) => kindOf(p, accounts[p]) === 'checking'),
  };
}

function b1Copy(accounts: Record<string, AccountState | undefined>, s: B1State): ObCopy {
  const g = groups(accounts);
  const left = (c: Omit<ObCopy, 'pos'>): ObCopy => ({ pos: 'left', ...c });

  if (s.mode === 'later' && !s.last) {
    return left({ h: '好，那先不连。', p: '右边随时等你。没连平台也能贴歌单链接、放本地的歌，下一步就告诉你在哪。', acts: [next()] });
  }
  if (s.mode === 'more') {
    return left({ h: '再挑一个国内平台吧。', p: '网易云、QQ、酷狗、酷我、波点，哪家都行，有会员的那家最好。', acts: [next('先不连了', 'text')] });
  }

  if (s.last) {
    const p = s.last;
    const k = kindOf(p, accounts[p]);
    if (k === 'checking') {
      return s.late
        ? left({ h: '还没确认完。', p: '不耽误你往下走，结果会写在右边的账号里。Spotify 的歌单和歌词已经能用了。', acts: [next()] })
        : left({ h: '接上了。', p: 'Spotify 的歌单和歌词已经带过来了。能不能直接放整首，我确认一下，几秒钟就好。', small: '正在确认…', wait: true, acts: [next('下一步', 'text')] });
    }
    if (k === 'direct') {
      if (g.limited.length) {
        return left({ h: '这下齐了。', p: `${lead(w(names(g.limited)))}管歌单和歌词，整首交给${w(names(g.direct))}来放。`, acts: [next()] });
      }
      return left({ h: '接上了。', p: `${lead(w(platformName(p)))}的歌，可以直接听整首。别的平台也在用的话，一起连上，歌单会合在一起。`, acts: [next()] });
    }
    // 新连的是受限平台
    if (g.direct.length) {
      return left({ h: '这下齐了。', p: `${lead(w(names(g.limited)))}管歌单和歌词，整首交给${w(names(g.direct))}来放。`, acts: [next()] });
    }
    return left({
      h: '接上了，不过有个小插曲。',
      p: `${limitedWhy(p, accounts[p])}${LIMITED_TAIL}`,
      acts: [{ label: '再连一个', act: 'more', kind: 'primary' }, next('先这样', 'text')],
    });
  }

  if (s.pre.length && g.all.length) {
    const n = g.all.length;
    const h = n <= 2 ? `你已经连上${w(names(g.all))}了。` : `你已经连上${CN_NUM[n] ?? n}个平台了。`;
    if (g.direct.length && g.limited.length) {
      return left({
        h,
        p: `${lead(w(names(g.direct)))}的歌可以直接听整首；${lead(w(names(g.limited)))}的歌单和歌词也都在，遇到放不了整首的，我会从${w(names(g.direct))}找同一首接上。`,
        acts: [next()],
      });
    }
    if (g.direct.length) {
      return left({ h, p: `${n === 1 ? '它' : '它们'}的歌都可以直接听整首。别的平台也在用的话，一起连上，歌单会合在一起。`, acts: [next()] });
    }
    if (g.limited.length) {
      const why = g.limited.length === 1 ? limitedWhy(g.limited[0]!, accounts[g.limited[0]!]) : `${lead(w(names(g.limited)))}的歌单和歌词都在，不过它们暂时都不让我直接放整首。`;
      return left({ h, p: `${why}${LIMITED_TAIL}`, acts: [{ label: '再连一个', act: 'more', kind: 'primary' }, next('先这样', 'text')] });
    }
    // 只有 Spotify、自检还没结论
    return s.late
      ? left({ h, p: '能不能直接放整首，还没确认完。不耽误你往下走，结果会写在右边的账号里。', acts: [next()] })
      : left({ h, p: '它的歌单和歌词都在。能不能直接放整首，我确认一下，几秒钟就好。', small: '正在确认…', wait: true, acts: [next('下一步', 'text')] });
  }

  return left({
    h: '先告诉我，\n你平时在哪听歌？',
    p: '在右边连一个最常用的就好，它的歌单会自己搬过来。连得越多越好，哪家能放整首，我就用哪家。',
    acts: [{ label: '以后再说', act: 'later', kind: 'text' }],
  });
}

export type ObBeat = 'open' | 'b1' | 'b2' | 'b2-arrived' | 'b3' | 'b4';

export interface CopyInput {
  beat: ObBeat;
  accounts: Record<string, AccountState | undefined>;
  songCount: number;
  b1: B1State;
}

export function copyFor({ beat, accounts, songCount, b1 }: CopyInput): ObCopy {
  switch (beat) {
    case 'open':
      return {
        pos: 'open',
        h: '欢迎来到 Lyrae',
        p: '你在各个平台的歌，我会把它们放进同一片星空里。\n网易云、QQ、Spotify……九家我都认识，连几家都行。',
        acts: [{ label: '开始吧', act: 'start', kind: 'primary' }],
      };
    case 'b1':
      return b1Copy(accounts, b1);
    case 'b2':
      return loggedPlatforms(accounts).length
        ? {
            pos: 'right',
            h: '你的歌单，都住在左边。',
            p: songCount > 0
              ? '平时它们藏着，鼠标靠到左边边缘就会出来。点一张，星云就换成它。'
              : '平时它们藏着，鼠标靠到左边边缘就会出来。挑一张，放进星云试试。',
            acts: [next('下一步', 'text')],
          }
        : {
            pos: 'right',
            h: '登录以后，\n歌单会住在这里。',
            p: '现在也可以先贴一个歌单链接，或者放一个本地文件夹进来。鼠标靠到左边边缘，随时能回来。',
            acts: [next('下一步', 'text')],
          };
    case 'b2-arrived':
      return { pos: 'right', h: '到了。', p: '每张封面都是一首歌，点一下就开始放；按住拖一拖，星云会跟着走。', acts: [next()] };
    case 'b3':
      return { pos: 'center', h: '还有几个地方，藏在边上。', p: '平时只留一道淡淡的光。鼠标靠过去，它们就出来了，现在就可以试试。', acts: [next('记住了')] };
    case 'b4':
      if (songCount > 0) return { pos: 'center', h: '就这些。\n剩下的，交给你和音乐。', small: REPLAY_TIP, acts: [{ label: '去听歌', act: 'finish', kind: 'primary' }] };
      if (loggedPlatforms(accounts).length) {
        return {
          pos: 'center',
          h: '就这些。\n挑一张歌单放进来，这片星空就会亮起来。',
          small: REPLAY_TIP,
          acts: [{ label: '去挑歌单', act: 'finish-list', kind: 'primary' }, { label: '先随便看看', act: 'finish', kind: 'text' }],
        };
      }
      return {
        pos: 'center',
        h: '就这些。\n连上一个平台，这片星空就会亮起来。',
        small: REPLAY_TIP,
        acts: [{ label: '去连接', act: 'finish-connect', kind: 'primary' }, { label: '先随便看看', act: 'finish', kind: 'text' }],
      };
  }
}

/** 文案的身份：内容一变就换（淡出再淡入）。 */
export function copyId(c: ObCopy): string {
  return `${c.pos}|${c.h}|${c.p ?? ''}|${c.small ?? ''}|${c.acts.map((a) => a.label + a.act).join(',')}`;
}
