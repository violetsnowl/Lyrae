/** 取不到音源时用来分清「断网」和「这首真没有」：国内外各放两个高可用站点，任意一家先响应就算在线，不看状态码。 */
const PROBE_URLS = [
  'https://music.163.com/',
  'https://y.qq.com/',
  'https://www.apple.com/library/test/success.html',
  'https://clients3.google.com/generate_204',
];

export async function isOnline(urls: string[] = PROBE_URLS, timeoutMs = 2000): Promise<boolean> {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), timeoutMs);
  try {
    return await new Promise<boolean>((resolve) => {
      let left = urls.length;
      for (const url of urls) {
        fetch(url, { method: 'HEAD', redirect: 'manual', signal: control.signal }).then(
          () => resolve(true),
          () => { if (--left === 0) resolve(false); },
        );
      }
    });
  } finally {
    clearTimeout(timer);
    control.abort();
  }
}
