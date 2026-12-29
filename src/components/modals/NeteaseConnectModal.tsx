import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { musicGateway } from '../../services/musicGateway';

export const NeteaseConnectModal: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isNeteaseModalOpen);
  const setOpen = usePlayerStore((s) => s.setNeteaseModalOpen);
  const isSyncing = usePlayerStore((s) => s.isSyncingNetease);
  const syncNeteaseByUid = usePlayerStore((s) => s.syncNeteaseByUid);

  const [uidInput, setUidInput] = useState('');
  const uidInputRef = useRef('');
  uidInputRef.current = uidInput;
  const [cookieInput, setCookieInput] = useState('');
  const [showCookie, setShowCookie] = useState(false);

  const [qrSvg, setQrSvg] = useState<string>('');
  const [unikey, setUnikey] = useState<string>('');
  const [qrStatus, setQrStatus] = useState<string>('正在生成二维码...');
  const [qrExpired, setQrExpired] = useState<boolean>(false);

  const loadQrCode = async () => {
    setQrExpired(false);
    setQrStatus('可使用网易云音乐 App 扫码登录');
    const res = await musicGateway.createNeteaseQr();
    if (res?.ok && res.unikey && res.qrSvg) {
      setUnikey(res.unikey);
      setQrSvg(res.qrSvg);
    } else {
      setQrStatus('可直接输入昵称或 UID 免登录同步公开歌单');
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setUnikey('');
      setQrSvg('');
      setCookieInput('');
      setShowCookie(false);
      return;
    }
    let cancelled = false;
    musicGateway.fetchNeteaseStatus().then((st) => {
      if (cancelled) return;
      if (st?.nickname) {
        setUidInput(st.nickname);
      } else if (st?.uid) {
        setUidInput(st.uid);
      }
    });
    void loadQrCode();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !unikey || qrExpired || isSyncing) return;
    let cancelled = false;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const poll = await musicGateway.pollNeteaseQr({ unikey });
        if (!poll || cancelled) return;
        if (poll.code === 800) {
          setQrExpired(true);
          setQrStatus('二维码已过期，点击刷新');
        } else if (poll.code === 801) {
          setQrStatus('等待扫码...');
        } else if (poll.code === 802) {
          const nick = poll.nickname || '';
          if (nick) setUidInput(nick);
          setQrStatus(
            nick ? `已识别「${nick}」，请在手机确认...` : '请在手机确认...'
          );
        } else if (poll.code === 803) {
          cancelled = true;
          setQrStatus('已登录，正在同步歌单...');
          const target = poll.uid || poll.nickname || uidInputRef.current.trim();
          if (target) {
            await syncNeteaseByUid(target);
          }
        }
      } finally {
        inFlight = false;
      }
    }, 1800);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, unikey, qrExpired, isSyncing, syncNeteaseByUid]);

  const handleSync = async () => {
    const trimmed = uidInput.trim();
    if (!trimmed) return;
    await syncNeteaseByUid(trimmed, cookieInput.trim() || undefined);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !isSyncing && setOpen(false)}
          className="fixed inset-0 z-50 modal-backdrop bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="网易云音乐歌单同步"
            initial={{ scale: 0.97, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[430px] rounded-2xl theme-modal backdrop-blur-2xl border overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[var(--theme-border)] flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold text-white">
                网易云音乐
              </h3>
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => !isSyncing && setOpen(false)}
                aria-label="关闭弹窗"
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center text-white/55 hover:text-white hover:bg-[var(--theme-subtle)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="netease-uid-input"
                  className="block text-[12px] font-medium text-white/80"
                >
                  免登录同步公开歌单（昵称或 UID）
                </label>
                <input
                  id="netease-uid-input"
                  value={uidInput}
                  onChange={(e) => setUidInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && uidInput.trim() && !isSyncing) {
                      void handleSync();
                    }
                  }}
                  placeholder="输入网易云昵称或数字 UID"
                  className="w-full h-9 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[13px] text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                />
              </div>

              <div className="p-3 rounded-xl bg-[var(--theme-subtle)] border border-[var(--theme-border)] flex items-center gap-3.5">
                <div
                  onClick={() => qrExpired && void loadQrCode()}
                  className="w-20 h-20 rounded-lg bg-white p-1.5 shrink-0 flex items-center justify-center relative overflow-hidden cursor-pointer"
                >
                  {qrSvg ? (
                    <div
                      className="w-full h-full [&>svg]:w-full [&>svg]:h-full"
                      dangerouslySetInnerHTML={{ __html: qrSvg }}
                    />
                  ) : (
                    <RefreshCw className="w-4 h-4 text-neutral-400 animate-spin" />
                  )}
                  {qrExpired && (
                    <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center text-[10.5px] font-medium !text-white gap-1">
                      <RefreshCw className="w-3.5 h-3.5 !text-white" />
                      <span>刷新</span>
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-[12.5px] font-semibold text-white">
                    App 扫码登录（可选）
                  </div>
                  <p className="text-[11.5px] text-white/55 leading-relaxed">
                    自有账号可扫码同步个人歌单；受限曲目将自动回退至本地、WebDAV 或华为音乐播放。
                  </p>
                  <div className="flex items-center justify-between pt-0.5 gap-2">
                    <span className="text-[11px] text-white/65 truncate">
                      {qrStatus}
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadQrCode()}
                      className="text-[11px] text-white/50 hover:text-white shrink-0 cursor-pointer"
                    >
                      刷新
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => setShowCookie(!showCookie)}
                  className="text-[11.5px] text-white/50 hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <span>高级：自有账号会话 Cookie</span>
                  {showCookie ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
                {showCookie && (
                  <div className="space-y-1">
                    <label
                      htmlFor="netease-cookie-input"
                      className="block text-[11px] text-white/60"
                    >
                      MUSIC_U 会话标识
                    </label>
                    <input
                      id="netease-cookie-input"
                      value={cookieInput}
                      onChange={(e) => setCookieInput(e.target.value)}
                      placeholder="留空默认使用免登录公开模式"
                      className="w-full h-8.5 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12px] text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                    />
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleSync()}
                disabled={isSyncing || !uidInput.trim()}
                className="w-full h-9.5 px-4 rounded-lg btn-harmony-primary disabled:opacity-45 text-[13px] font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSyncing ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin !text-white" />
                    <span className="!text-white">正在同步...</span>
                  </>
                ) : (
                  <span className="!text-white">同步歌单</span>
                )}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
