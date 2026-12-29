import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X, RefreshCw } from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { musicGateway } from '../../services/musicGateway';

const WEBDAV_PRESETS = [
  { label: 'AList', url: 'http://127.0.0.1:5244/dav/Music' },
  { label: '群晖 NAS', url: 'http://192.168.1.100:5005/music' },
  { label: '飞牛 fnOS', url: 'http://192.168.1.100:5005/dav/Music' },
  { label: '坚果云', url: 'https://dav.jianguoyun.com/dav/Music' },
];

export const WebdavConnectModal: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isWebdavModalOpen);
  const setOpen = usePlayerStore((s) => s.setWebdavModalOpen);
  const isSyncing = usePlayerStore((s) => s.isSyncingWebdav);
  const syncWebdavLibrary = usePlayerStore((s) => s.syncWebdavLibrary);

  const [endpoint, setEndpoint] = useState('http://127.0.0.1:5244/dav/Music');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setPassword('');
      setValidationError('');
      return;
    }
    let cancelled = false;
    musicGateway.fetchWebdavStatus().then((status) => {
      if (cancelled) return;
      if (status?.endpoint) setEndpoint(status.endpoint);
      if (status?.username) setUsername(status.username);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = endpoint.trim();
    if (!trimmedUrl || isSyncing) return;
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setValidationError('地址需以 http:// 或 https:// 开头');
        return;
      }
    } catch {
      setValidationError('请输入有效的 WebDAV URL');
      return;
    }
    setValidationError('');
    void syncWebdavLibrary(trimmedUrl, username.trim(), password);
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
            aria-label="挂载 WebDAV 曲库"
            initial={{ scale: 0.97, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[430px] rounded-2xl theme-modal backdrop-blur-2xl border overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[var(--theme-border)] flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold text-white">
                挂载 WebDAV 私有云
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

            <form onSubmit={handleSubmit} className="p-5 space-y-3.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                {WEBDAV_PRESETS.map((preset) => (
                  <button
                    type="button"
                    key={preset.label}
                    onClick={() => setEndpoint(preset.url)}
                    className="px-2.5 py-1 rounded-md btn-harmony-secondary text-[11.5px] cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="webdav-endpoint-input"
                  className="block text-[12px] font-medium text-white/80"
                >
                  服务器目录地址
                </label>
                <input
                  id="webdav-endpoint-input"
                  value={endpoint}
                  onChange={(e) => {
                    setEndpoint(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  placeholder="http://192.168.1.100:5244/dav/Music"
                  className="w-full h-9 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12.5px] font-mono-tabular text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                />
                {validationError && (
                  <p className="text-[11.5px] text-amber-500">
                    {validationError}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="webdav-username-input"
                    className="block text-[12px] font-medium text-white/80"
                  >
                    用户名
                  </label>
                  <input
                    id="webdav-username-input"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="可选"
                    className="w-full h-9 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12.5px] text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="webdav-password-input"
                    className="block text-[12px] font-medium text-white/80"
                  >
                    密码
                  </label>
                  <input
                    id="webdav-password-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="已保存可留空"
                    className="w-full h-9 px-3 rounded-lg bg-[var(--theme-subtle)] border border-[var(--theme-border)] text-[12.5px] text-white placeholder-white/35 focus:outline-none focus:border-[var(--theme-border-strong)]"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="h-8.5 px-3.5 rounded-lg btn-harmony-secondary text-[12.5px] font-medium cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={isSyncing || !endpoint.trim()}
                  className="h-8.5 px-4 rounded-lg btn-harmony-primary disabled:opacity-45 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  {isSyncing && (
                    <RefreshCw className="w-3.5 h-3.5 !text-white animate-spin" />
                  )}
                  <span className="!text-white">
                    {isSyncing ? '正在扫描...' : '连接并扫描'}
                  </span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
