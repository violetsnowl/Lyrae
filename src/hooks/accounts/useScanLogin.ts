import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

/** 一轮登录：从点按钮取码开始，到登录成功、码作废、面板关掉或又点了一次为止。 */
export interface LoginRound {
  alive(): boolean;
  /** 每隔 ms 问一次；上一次还没答完就跳过（汽水的二次验证要等用户操作）。这一轮已经结束的话什么都不做。 */
  poll(ms: number, ask: () => Promise<void>): void;
}

/**
 * 「取码，再隔几秒问一次结果」的共用部分：四家扫码、YouTube 登录代码、汽水播放授权。
 * 码要等几百毫秒到几秒才回来，这期间面板可能已经关了：晚到的码属于结束了的一轮，不能再开始定时查询，否则没人停得掉它。
 */
export function useLoginRounds(): { begin: () => LoginRound; stop: () => void } {
  const current = useRef(0);
  const timer = useRef(0);
  const stop = useCallback(() => {
    current.current++;
    window.clearInterval(timer.current);
  }, []);
  const begin = useCallback((): LoginRound => {
    stop();
    const mine = current.current;
    const alive = () => mine === current.current;
    return {
      alive,
      poll(ms, ask) {
        if (!alive()) return;
        let asking = false;
        timer.current = window.setInterval(async () => {
          if (asking) return;
          asking = true;
          try {
            await ask();
          } catch {
            /* 这一次没问成，下一次再问 */
          } finally {
            asking = false;
          }
        }, ms);
      },
    };
  }, [stop]);
  useEffect(() => stop, [stop]);
  return { begin, stop };
}

/** 后端没给现成图片时，用扫码地址在本地画一张。 */
export const qrImage = (data: { payload: string; imageDataUrl?: string }): Promise<string | null> =>
  data.imageDataUrl ? Promise.resolve(data.imageDataUrl) : QRCode.toDataURL(data.payload, { width: 296, margin: 1 }).catch(() => null);

/** App 扫码登录（网易云 / 酷狗 / 波点 / 汽水）：二维码、状态那句话和「显示 / 刷新二维码」。 */
export function useScanLogin(platform: string, app: string, onSuccess: () => void, everyMs = 3000) {
  const [qr, setQr] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const { begin, stop } = useLoginRounds();

  const start = useCallback(async () => {
    const api = window.nebulaAPI;
    if (!api) return;
    const round = begin();
    setQr(null);
    setStatus('正在生成二维码…');
    const res = await api.loginQrFor(platform);
    if (!round.alive()) return;
    if (!res.ok) return setStatus(`获取二维码失败：${res.error}`);
    const image = await qrImage(res.data);
    if (!round.alive()) return;
    if (!image) return setStatus('二维码生成失败，请刷新重试');
    setQr(image);
    setStatus(`打开${app} App，用「扫一扫」扫描上面的二维码`);
    let fails = 0;
    round.poll(everyMs, async () => {
      const r = await api.loginPollFor(platform, res.data.unikey);
      // 登录成功时票据已经存下：哪怕面板刚关掉，也要把账号刷新出来
      if (r.ok && r.data.ok) onSuccess();
      if (!round.alive()) return;
      if (!r.ok) {
        fails++;
        if (fails < 3) return setStatus(`连接波动，自动重试（${fails}/3）`);
        setStatus(`轮询失败：${r.error}，请刷新二维码`);
        return stop();
      }
      fails = 0;
      setStatus(r.data.message);
      if (r.data.ok || r.data.final) stop();
      // 作废的码留着只会让人白扫：收起来，回到「显示二维码」
      if (r.data.final) setQr(null);
    });
  }, [platform, app, everyMs, onSuccess, begin, stop]);

  return { qr, status, start };
}
