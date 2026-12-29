import React, { useMemo, useState } from 'react';
import {
  Disc3,
  Globe,
  Server,
  HardDrive,
  RefreshCw,
  ArrowRight,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { SourceId } from '../types/music';

const FALLBACK_LABELS: Record<SourceId, string> = {
  local: '本地母带',
  webdav: 'WebDAV',
  huawei: '华为音乐 VIP',
  netease: '网易云公开',
};

const SOURCE_ICONS: Record<
  SourceId,
  React.ComponentType<{ className?: string }>
> = {
  huawei: Disc3,
  netease: Globe,
  webdav: Server,
  local: HardDrive,
};

export const SourcesView: React.FC = () => {
  const sources = usePlayerStore((s) => s.sources);
  const tracks = usePlayerStore((s) => s.tracks);
  const fallbackPriority = usePlayerStore((s) => s.fallbackPriority);
  const isSyncingHuawei = usePlayerStore((s) => s.isSyncingHuawei);
  const isSyncingNetease = usePlayerStore((s) => s.isSyncingNetease);
  const isSyncingWebdav = usePlayerStore((s) => s.isSyncingWebdav);
  const isScanningLocal = usePlayerStore((s) => s.isScanningLocal);
  const scanLocalFolder = usePlayerStore((s) => s.scanLocalFolder);
  const triggerHuaweiSync = usePlayerStore((s) => s.triggerHuaweiSync);
  const setHuaweiAuthModalOpen = usePlayerStore((s) => s.setHuaweiAuthModalOpen);
  const setNeteaseModalOpen = usePlayerStore((s) => s.setNeteaseModalOpen);
  const setWebdavModalOpen = usePlayerStore((s) => s.setWebdavModalOpen);
  const toggleSourceLogin = usePlayerStore((s) => s.toggleSourceLogin);

  const [confirmDisconnectId, setConfirmDisconnectId] =
    useState<SourceId | null>(null);

  const orderedSources = useMemo(() => {
    const order: SourceId[] = ['huawei', 'netease', 'webdav', 'local'];
    return order
      .map((id) => sources.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
  }, [sources]);

  const trackCountsBySource = useMemo(() => {
    const counts: Record<SourceId, number> = {
      huawei: 0,
      netease: 0,
      webdav: 0,
      local: 0,
    };
    for (const t of tracks) {
      for (const b of t.bindings) {
        counts[b.source] = (counts[b.source] || 0) + 1;
      }
    }
    return counts;
  }, [tracks]);

  return (
    <div className="max-w-3xl space-y-8 select-none">
      <h1 className="text-[26px] font-bold tracking-[-0.025em] text-[var(--theme-text)]">
        音源管理
      </h1>

      {/* Borderless Soft-Grouped Engine List */}
      <section className="space-y-2.5">
        <div className="px-1 text-[12px] font-medium text-[var(--theme-muted)]">
          曲库连接
        </div>

        <div className="inset-group p-1.5 space-y-1">
          {orderedSources.map((src) => {
            const Icon = SOURCE_ICONS[src.id];
            const count = trackCountsBySource[src.id] || src.favoriteCount;
            const isBusy =
              (src.id === 'huawei' && isSyncingHuawei) ||
              (src.id === 'netease' && isSyncingNetease) ||
              (src.id === 'webdav' && isSyncingWebdav) ||
              (src.id === 'local' && isScanningLocal);

            const displayTitle =
              src.id === 'huawei'
                ? '华为音乐 VIP'
                : src.id === 'netease'
                  ? '网易云音乐'
                  : src.id === 'webdav'
                    ? 'WebDAV 私有云'
                    : '本地曲库';

            const statusLine =
              src.id === 'huawei'
                ? src.loggedIn
                  ? `${src.accountName} · ${count} 首 · 无损直连`
                  : '未连接 · 扫码同步收藏、歌单与无损曲库'
                : src.id === 'netease'
                  ? src.loggedIn
                    ? `${src.accountName} · ${count} 首 · 受限曲目自动回退`
                    : `免登录公开曲库 · ${count} 首 · 受限曲目自动回退`
                  : src.id === 'webdav'
                    ? src.loggedIn
                      ? `${src.accountName} · ${count} 首 · Range 流式读取`
                      : '未挂载 · 支持 AList / Synology / fnOS / 坚果云'
                    : `本机音频文件夹 · ${count} 首`;

            const isActiveDot = src.id === 'local' || src.loggedIn;

            return (
              <div
                key={src.id}
                className="px-5 py-4 flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-9.5 h-9.5 rounded-[10px] bg-[var(--theme-subtle)] border border-[var(--theme-border)] flex items-center justify-center text-[var(--theme-secondary)] shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold text-[var(--theme-text)] truncate">
                        {displayTitle}
                      </span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          isActiveDot
                            ? 'bg-emerald-500'
                            : src.id === 'netease'
                              ? 'bg-amber-500/80'
                              : 'bg-[var(--theme-border-strong)]'
                        }`}
                      />
                    </div>
                    <p className="text-[12px] text-[var(--theme-secondary)] truncate mt-0.5 font-mono-tabular">
                      {statusLine}
                    </p>
                  </div>
                </div>

                {/* Dignified Compact Action Controls */}
                <div className="flex items-center gap-2 shrink-0">
                  {src.id === 'local' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={scanLocalFolder}
                      className="h-8 px-3.5 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      {isBusy && (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      )}
                      <span>{isBusy ? '扫描中...' : '导入目录'}</span>
                    </button>
                  )}

                  {src.id === 'huawei' &&
                    (src.loggedIn ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void triggerHuaweiSync()}
                        className="h-8 px-3.5 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            isBusy ? 'animate-spin' : ''
                          }`}
                        />
                        <span>{isBusy ? '同步中...' : '同步'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setHuaweiAuthModalOpen(true)}
                        className="h-8 px-3.5 rounded-lg btn-harmony-primary text-[12.5px] font-medium cursor-pointer"
                      >
                        连接
                      </button>
                    ))}

                  {src.id === 'netease' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setNeteaseModalOpen(true)}
                      className="h-8 px-3.5 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      {isBusy && (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      )}
                      <span>{isBusy ? '同步中...' : '同步歌单'}</span>
                    </button>
                  )}

                  {src.id === 'webdav' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setWebdavModalOpen(true)}
                      className="h-8 px-3.5 rounded-lg btn-harmony-secondary disabled:opacity-50 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      {isBusy && (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      )}
                      <span>
                        {isBusy ? '扫描中...' : src.loggedIn ? '配置' : '连接'}
                      </span>
                    </button>
                  )}

                  {src.id !== 'local' && src.loggedIn && (
                    <>
                      {confirmDisconnectId === src.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              toggleSourceLogin(src.id);
                              setConfirmDisconnectId(null);
                            }}
                            className="h-8 px-2.5 rounded-lg bg-red-500 hover:bg-red-600 !text-white text-[12px] font-medium cursor-pointer"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDisconnectId(null)}
                            className="h-8 px-2.5 rounded-lg btn-harmony-secondary text-[12px] cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnectId(src.id)}
                          className="h-8 px-2.5 rounded-lg text-[12px] text-[var(--theme-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)] transition-colors cursor-pointer"
                        >
                          断开
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Quiet Inset Section: Multi-Source Fallback Order */}
      <section className="space-y-2.5">
        <div className="px-1 text-[12px] font-medium text-[var(--theme-muted)]">
          跨源无损回退顺序
        </div>

        <div className="inset-group px-5 py-3.5 flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5 flex-wrap text-[13px] text-[var(--theme-text)] font-medium">
            {fallbackPriority.map((srcId, idx) => (
              <React.Fragment key={srcId}>
                <span>{FALLBACK_LABELS[srcId]}</span>
                {idx < fallbackPriority.length - 1 && (
                  <ArrowRight className="w-3.5 h-3.5 text-[var(--theme-muted)] shrink-0" />
                )}
              </React.Fragment>
            ))}
          </div>

          <span className="text-[11.5px] text-[var(--theme-muted)]">
            受限或试听曲目自动按序匹配完整音源
          </span>
        </div>
      </section>
    </div>
  );
};
