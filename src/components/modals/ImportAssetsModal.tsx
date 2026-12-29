import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';

export const ImportAssetsModal: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isImportModalOpen);
  const setOpen = usePlayerStore((s) => s.setImportModalOpen);
  const sources = usePlayerStore((s) => s.sources);
  const triggerHuaweiSync = usePlayerStore((s) => s.triggerHuaweiSync);
  const setHuaweiAuthModalOpen = usePlayerStore((s) => s.setHuaweiAuthModalOpen);
  const setNeteaseModalOpen = usePlayerStore((s) => s.setNeteaseModalOpen);
  const setWebdavModalOpen = usePlayerStore((s) => s.setWebdavModalOpen);
  const scanLocalFolder = usePlayerStore((s) => s.scanLocalFolder);

  const isSyncingHuawei = usePlayerStore((s) => s.isSyncingHuawei);
  const isScanningLocal = usePlayerStore((s) => s.isScanningLocal);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 modal-backdrop bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="音源同步"
            initial={{ scale: 0.97, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] rounded-2xl theme-modal backdrop-blur-2xl border overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[var(--theme-border)] flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold text-white">
                音源同步
              </h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭弹窗"
                className="w-6.5 h-6.5 rounded-md flex items-center justify-center text-white/55 hover:text-white hover:bg-[var(--theme-subtle)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-[var(--theme-border)]">
              {sources.map((src) => (
                <div
                  key={src.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          src.id === 'local' || src.loggedIn
                            ? 'bg-emerald-500'
                            : 'bg-white/25'
                        }`}
                      />
                      <span className="text-[13.5px] font-medium text-white truncate">
                        {src.name}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-white/50 truncate mt-0.5 pl-3.5">
                      {src.accountName}
                    </div>
                  </div>

                  {src.id === 'local' ? (
                    <button
                      type="button"
                      disabled={isScanningLocal}
                      onClick={() => {
                        scanLocalFolder();
                        setOpen(false);
                      }}
                      className="h-7.5 px-3 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12px] font-medium shrink-0 cursor-pointer"
                    >
                      {isScanningLocal ? '扫描中...' : '导入目录'}
                    </button>
                  ) : src.id === 'netease' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        setNeteaseModalOpen(true);
                      }}
                      className="h-7.5 px-3 rounded-lg btn-harmony-secondary text-[12px] font-medium shrink-0 cursor-pointer"
                    >
                      同步歌单
                    </button>
                  ) : src.id === 'webdav' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        setWebdavModalOpen(true);
                      }}
                      className="h-7.5 px-3 rounded-lg btn-harmony-secondary text-[12px] font-medium shrink-0 cursor-pointer"
                    >
                      配置
                    </button>
                  ) : src.loggedIn ? (
                    <button
                      type="button"
                      disabled={isSyncingHuawei}
                      onClick={() => {
                        void triggerHuaweiSync();
                        setOpen(false);
                      }}
                      className="h-7.5 px-3 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12px] font-medium shrink-0 cursor-pointer"
                    >
                      {isSyncingHuawei ? '同步中...' : '同步'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        setHuaweiAuthModalOpen(true);
                      }}
                      className="h-7.5 px-3 rounded-lg btn-harmony-primary text-[12px] font-medium shrink-0 cursor-pointer"
                    >
                      连接
                    </button>
                  )}
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
