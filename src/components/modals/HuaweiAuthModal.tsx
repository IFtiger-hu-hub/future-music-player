import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { usePlayerStore } from '../../store/usePlayerStore';
import { isTauriRuntime, musicGateway } from '../../services/musicGateway';

interface HuaweiAuthSuccessDto {
  sns_user_id: string;
  account_key: string;
  expire_time: string;
}

export const HuaweiAuthModal: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isHuaweiAuthModalOpen);
  const setOpen = usePlayerStore((s) => s.setHuaweiAuthModalOpen);
  const completeHuaweiReauth = usePlayerStore((s) => s.completeHuaweiReauth);
  const triggerHuaweiSync = usePlayerStore((s) => s.triggerHuaweiSync);
  const pushToast = usePlayerStore((s) => s.pushToast);

  const [callbackInput, setCallbackInput] = useState('');
  const [statusText, setStatusText] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [baselineExpireTime, setBaselineExpireTime] = useState<string | null>(
    null
  );

  useEffect(() => {
    if (!isOpen) {
      setStatusText('');
      setIsLoading(false);
      setCallbackInput('');
      setShowAdvanced(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenSuccess: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;

    listen<HuaweiAuthSuccessDto>('huawei-auth-success', (event) => {
      setIsLoading(false);
      setStatusText('');
      const { sns_user_id } = event.payload;
      completeHuaweiReauth(`华为账号 · ${sns_user_id}`);
      pushToast('华为音乐已连接', '正在同步收藏与歌单...', 'success');
      void triggerHuaweiSync();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenSuccess = fn;
      })
      .catch(() => {});

    listen<string>('huawei-auth-error', (event) => {
      setIsLoading(false);
      setStatusText(`登录未完成：${event.payload}`);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenError = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlistenSuccess) unlistenSuccess();
      if (unlistenError) unlistenError();
    };
  }, [completeHuaweiReauth, pushToast, triggerHuaweiSync]);

  useEffect(() => {
    if (!isOpen || !isLoading) return;
    let cancelled = false;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const st = await musicGateway.fetchHuaweiStatus();
        if (cancelled || !st?.loggedIn) return;
        const uid = st.snsUserID || st.snsUserId;
        if (!uid) return;
        if (
          !baselineExpireTime ||
          (st.expireTime && st.expireTime !== baselineExpireTime)
        ) {
          cancelled = true;
          setIsLoading(false);
          setStatusText('');
          completeHuaweiReauth(`华为账号 · ${uid}`);
          pushToast('华为音乐已连接', '正在同步收藏与歌单...', 'success');
          void triggerHuaweiSync();
        }
      } finally {
        polling = false;
      }
    }, 800);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    isOpen,
    isLoading,
    baselineExpireTime,
    completeHuaweiReauth,
    pushToast,
    triggerHuaweiSync,
  ]);

  const handleLaunchHuaweiPopup = async () => {
    const before = await musicGateway.fetchHuaweiStatus();
    setBaselineExpireTime(before?.expireTime || null);
    setIsLoading(true);
    setStatusText('请在弹出的华为官方窗口中扫码登录...');

    if (isTauriRuntime()) {
      try {
        await invoke<string>('start_huawei_webview_login');
        setStatusText('授权窗口已打开，扫码完成后将自动同步');
        return;
      } catch (err) {
        setIsLoading(false);
        setStatusText(`无法打开窗口: ${String(err)}`);
        return;
      }
    }

    try {
      const data = await musicGateway.launchHuaweiPopupLogin();
      if (!data.ok) {
        throw new Error(data.error || '未能完成扫码登录');
      }
      setIsLoading(false);
      setStatusText('');
      completeHuaweiReauth(`华为账号 · ${data.snsUserID || data.snsUserId}`);
      pushToast('华为音乐已连接', '正在同步收藏与歌单...', 'success');
      await triggerHuaweiSync();
    } catch (bridgeErr) {
      setIsLoading(false);
      setStatusText(
        bridgeErr instanceof Error
          ? bridgeErr.message
          : '登录窗口已关闭或超时，请重试'
      );
    }
  };

  const handleExchangeManualCallback = async () => {
    const trimmed = callbackInput.trim();
    if (!trimmed.startsWith('hms://redirect_uri')) {
      setStatusText('请粘贴 hms://redirect_uri?code=... 开头的完整地址');
      return;
    }
    if (!isTauriRuntime()) {
      setStatusText('浏览器模式请直接使用上方按钮授权');
      return;
    }
    setIsLoading(true);
    setStatusText('正在验证授权码...');
    try {
      const res = await invoke<HuaweiAuthSuccessDto>(
        'submit_huawei_callback_url',
        {
          callbackUrl: trimmed,
        }
      );
      setIsLoading(false);
      completeHuaweiReauth(`华为账号 · ${res.sns_user_id}`);
      void triggerHuaweiSync();
    } catch (e) {
      setIsLoading(false);
      setStatusText(`验证失败: ${String(e)}`);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !isLoading && setOpen(false)}
          className="fixed inset-0 z-50 modal-backdrop bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="连接华为音乐"
            initial={{ scale: 0.97, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[400px] rounded-2xl theme-modal backdrop-blur-2xl border overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[var(--theme-border)] flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold text-white">
                连接华为音乐
              </h3>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => !isLoading && setOpen(false)}
                aria-label="关闭弹窗"
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center text-white/55 hover:text-white hover:bg-[var(--theme-subtle)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-[12.5px] text-white/65 leading-relaxed">
                使用华为手机或华为音乐 App 扫码登录，同步您的收藏、歌单与无损曲库。
              </p>

              <button
                type="button"
                onClick={() => void handleLaunchHuaweiPopup()}
                disabled={isLoading}
                className="w-full h-9.5 px-4 rounded-lg btn-harmony-primary disabled:opacity-60 text-[13px] font-medium flex items-center justify-center gap-2 cursor-pointer"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin !text-white" />
                    <span className="!text-white">等待扫码授权...</span>
                  </>
                ) : (
                  <span className="!text-white">打开扫码窗口</span>
                )}
              </button>

              {statusText && (
                <div className="p-3 rounded-lg bg-[var(--theme-subtle)] text-[12px] text-white/75 leading-relaxed">
                  {statusText}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--theme-border)] space-y-2.5">
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="text-[11.5px] text-white/50 hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <span>手动输入回调地址</span>
                  {showAdvanced ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>

                {showAdvanced && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="huawei-callback-input"
                      className="block text-[11px] text-white/60"
                    >
                      回调地址
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="huawei-callback-input"
                        value={callbackInput}
                        onChange={(e) => setCallbackInput(e.target.value)}
                        placeholder="hms://redirect_uri?code=..."
                        className="flex-1 h-8.5 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12px] text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleExchangeManualCallback()}
                        disabled={isLoading || !callbackInput.trim()}
                        className="h-8.5 px-3 rounded-lg btn-harmony-secondary disabled:opacity-40 text-[12px] font-medium shrink-0 cursor-pointer"
                      >
                        验证
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
