import React, { memo, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Play,
  Pause,
  SkipForward,
  Heart,
  Music,
  Loader2,
  Home,
  Disc3,
  Radio,
  User,
  SlidersHorizontal,
  Lock,
  Repeat,
  Repeat1,
  Shuffle,
  ListMusic,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { NavSection, SourceId } from '../types/music';
import {
  ParametricEqualizerEngine,
  subscribeAudioSeek,
  updateNativeMediaSession,
} from '../services/audioEngine';
import { toThumbnailCoverUrl } from './TrackTable';
import { useVinylSpin } from '../utils/useVinylSpin';

const SOURCE_LABELS: Record<SourceId, { name: string; short: string }> = {
  huawei: { name: '华为音乐', short: '华为' },
  local: { name: '本地音频', short: '本地' },
  netease: { name: '网易云', short: '网易' },
  webdav: { name: 'WebDAV 云盘', short: 'WebDAV' },
};

const HARMONY_BOTTOM_TABS: Array<{
  id: NavSection;
  matchIds: NavSection[];
  label: string;
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = [
  {
    id: 'favorites',
    matchIds: ['favorites'],
    label: '推荐',
    icon: Home,
  },
  {
    id: 'local_playlists',
    matchIds: ['local_playlists', 'imported_playlists'],
    label: '音乐厅',
    icon: Disc3,
  },
  {
    id: 'sources',
    matchIds: ['sources'],
    label: 'Cafe馆',
    icon: Radio,
  },
  {
    id: 'history',
    matchIds: ['history', 'search'],
    label: '我的',
    icon: User,
  },
  {
    id: 'settings',
    matchIds: ['settings'],
    label: '均衡',
    icon: SlidersHorizontal,
  },
];

const MiniCapsuleProgressLine: React.FC<{
  totalDurationMs: number;
  bufferedPercent: number;
  seekToMs: (ms: number) => void;
}> = ({ totalDurationMs, bufferedPercent, seekToMs }) => {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const progressPercent = Math.min(100, (currentTimeMs / totalDurationMs) * 100);
  return (
    <div
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = Math.max(
          0,
          Math.min(1, (e.clientX - rect.left) / rect.width)
        );
        seekToMs(Math.floor(ratio * totalDurationMs));
      }}
      className="absolute bottom-0 left-6 right-6 h-[2.5px] bg-white/[0.1] cursor-pointer"
    >
      {/* Buffered Range Line */}
      <div
        className="absolute top-0 bottom-0 left-0 bg-white/20 rounded-full transition-all duration-300"
        style={{ width: `${Math.min(100, Math.max(0, bufferedPercent))}%` }}
      />
      {/* Current Progress Line */}
      <div
        className="relative h-full rounded-full transition-all duration-75 z-10"
        style={{
          width: `${progressPercent}%`,
          backgroundColor: 'var(--theme-accent)',
        }}
      />
    </div>
  );
};

const MiniVinylCover: React.FC<{
  coverUrl: string;
  title: string;
  isPlaying: boolean;
}> = memo(({ coverUrl, title, isPlaying }) => {
  const miniDiscRef = useVinylSpin<HTMLImageElement>(isPlaying, {
    durationSec: 20,
    rampSeconds: 0.3,
  });

  return (
    <div className="relative z-10 w-11 h-11 rounded-full overflow-hidden shadow-md ring-2 ring-white/25 transition-transform duration-300 group-hover:scale-105 will-change-transform [transform:translateZ(0)]">
      <img
        ref={miniDiscRef}
        src={toThumbnailCoverUrl(coverUrl)}
        alt={title}
        width={44}
        height={44}
        decoding="async"
        style={{ willChange: 'transform' }}
        className="w-full h-full object-cover"
      />
    </div>
  );
});

export const FloatingPlayerBar: React.FC = () => {
  const activeNav = usePlayerStore((s) => s.activeNav);
  const setActiveNav = usePlayerStore((s) => s.setActiveNav);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const activeSourceForPlayback = usePlayerStore((s) => s.activeSourceForPlayback);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isResolvingAudio = usePlayerStore((s) => s.isResolvingAudio);
  const volume = usePlayerStore((s) => s.volume);
  const eqBands = usePlayerStore((s) => s.eqBands);
  const isStageOpen = usePlayerStore((s) => s.isStageOpen);
  const isDesktopLyricOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const isDesktopLyricLocked = usePlayerStore((s) => s.isDesktopLyricLocked);
  const setDesktopLyricOpen = usePlayerStore((s) => s.setDesktopLyricOpen);
  const setDesktopLyricLocked = usePlayerStore((s) => s.setDesktopLyricLocked);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const isPlayQueueOpen = usePlayerStore((s) => s.isPlayQueueOpen);
  const setPlayQueueOpen = usePlayerStore((s) => s.setPlayQueueOpen);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const setIsBuffering = usePlayerStore((s) => s.setIsBuffering);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const setCurrentTimeMs = usePlayerStore((s) => s.setCurrentTimeMs);
  const setTrackDurationSeconds = usePlayerStore((s) => s.setTrackDurationSeconds);
  const seekToMs = usePlayerStore((s) => s.seekToMs);
  const setStageOpen = usePlayerStore((s) => s.setStageOpen);
  const switchPlaybackSource = usePlayerStore((s) => s.switchPlaybackSource);
  const toggleFavorite = usePlayerStore((s) => s.toggleFavorite);

  const [bufferedPercent, setBufferedPercent] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const eqEngineRef = useRef<ParametricEqualizerEngine | null>(null);

  // Sync to system Media Session (Windows SMTC, macOS Now Playing, Linux MPRIS)
  useEffect(() => {
    updateNativeMediaSession({
      track: currentTrack,
      isPlaying,
      durationSec: currentTrack.durationSeconds,
      currentTimeSec: usePlayerStore.getState().currentTimeMs / 1000,
    });
  }, [currentTrack, isPlaying]);

  // 冷启动单次断点续播：仅在应用启动首次挂载历史歌曲且开启记忆时消费一次，切歌或消费后永久失效
  const initialResumePendingRef = useRef<boolean>(
    Boolean(
      usePlayerStore.getState().rememberPlaybackProgress &&
        usePlayerStore.getState().currentTimeMs > 500
    )
  );
  const prevTrackIdRef = useRef<string>(currentTrack.id);

  // 切歌生命周期同步：任何歌曲切换操作（点歌、上一曲、下一曲、循环）坚决重置音频与进度到 0
  useEffect(() => {
    if (prevTrackIdRef.current !== currentTrack.id) {
      prevTrackIdRef.current = currentTrack.id;
      initialResumePendingRef.current = false;
      const el = audioRef.current;
      if (el) {
        try {
          el.pause();
          el.currentTime = 0;
        } catch {}
      }
      setCurrentTimeMs(0);
    }
  }, [currentTrack.id, setCurrentTimeMs]);

  if (!eqEngineRef.current) {
    eqEngineRef.current = new ParametricEqualizerEngine();
  }

  useEffect(() => {
    eqEngineRef.current?.updateBands(eqBands);
  }, [eqBands]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume / 100));
  }, [volume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!currentTrack.audioUrl) {
      el.pause();
      return;
    }
    if (isPlaying) {
      eqEngineRef.current?.attach(el, eqBands);
      eqEngineRef.current?.resumeIfNeeded();
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [isPlaying, currentTrack.audioUrl]);

  useEffect(() => {
    const inTauri =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    // In Tauri, the standalone OS desktop lyric window interpolates 60fps locally,
    // so the main window only needs 40Hz rAF store updates when the fullscreen stage is open.
    const needsHighFreqStoreSync =
      isStageOpen || (!inTauri && isDesktopLyricOpen);
    if (!isPlaying || !needsHighFreqStoreSync) return;
    let rafId = 0;
    let lastDispatchedMs = -1;
    const tick = () => {
      const el = audioRef.current;
      if (el && !el.paused && el.readyState >= 1 && Number.isFinite(el.currentTime)) {
        const nowMs = Math.floor(el.currentTime * 1000);
        if (Math.abs(nowMs - lastDispatchedMs) >= 32) {
          lastDispatchedMs = nowMs;
          setCurrentTimeMs(nowMs);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, isStageOpen, isDesktopLyricOpen, setCurrentTimeMs]);

  useEffect(() => {
    return subscribeAudioSeek((targetMs) => {
      const el = audioRef.current;
      if (el && currentTrack.audioUrl) {
        el.currentTime = Math.max(0, targetMs / 1000);
      }
    });
  }, [currentTrack.audioUrl]);

  const totalDurationMs = Math.max(1000, currentTrack.durationSeconds * 1000);

  return (
    <div className="fixed bottom-3 sm:bottom-4 md:bottom-5 left-3 right-3 sm:left-6 sm:right-6 md:left-8 md:right-8 xl:left-12 xl:right-12 z-30 pointer-events-none flex flex-col-reverse md:flex-row items-stretch md:items-center justify-between gap-2 md:gap-4 select-none">
      {/* Production HTML5 Audio Engine */}
      <audio
        ref={audioRef}
        crossOrigin={
          typeof window !== 'undefined' &&
          window.location.protocol.startsWith('http')
            ? 'anonymous'
            : undefined
        }
        preload="metadata"
        src={currentTrack.audioUrl || undefined}
        onLoadedMetadata={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) {
            setTrackDurationSeconds(currentTrack.id, dur);
          }
          // 仅在应用冷启动首次加载初始歌曲且有断点时恢复一次
          if (initialResumePendingRef.current) {
            initialResumePendingRef.current = false;
            const bootMs = usePlayerStore.getState().currentTimeMs;
            if (bootMs > 500) {
              const targetSec = bootMs / 1000;
              e.currentTarget.currentTime =
                Number.isFinite(dur) && dur > 1
                  ? Math.min(dur - 0.5, targetSec)
                  : targetSec;
            }
          }
          if (isPlaying) {
            e.currentTarget.play().catch(() => {});
          }
        }}
        onDurationChange={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) {
            setTrackDurationSeconds(currentTrack.id, dur);
          }
        }}
        onTimeUpdate={(e) => {
          if (isStageOpen || e.currentTarget.readyState < 1) return;
          setCurrentTimeMs(Math.floor(e.currentTarget.currentTime * 1000));
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onCanPlay={() => setIsBuffering(false)}
        onProgress={(e) => {
          const el = e.currentTarget;
          if (el.buffered.length > 0 && el.duration > 0) {
            const end = el.buffered.end(el.buffered.length - 1);
            setBufferedPercent(Math.min(100, (end / el.duration) * 100));
          }
        }}
        onEnded={() => {
          initialResumePendingRef.current = false;
          const { playMode } = usePlayerStore.getState();
          if (playMode === 'repeat_one') {
            const el = audioRef.current;
            if (el) {
              el.currentTime = 0;
              el.play().catch(() => {});
            }
            setCurrentTimeMs(0);
          } else {
            nextTrack();
          }
        }}
      />

      {/* Bottom-Left Floating HarmonyOS Navigation Capsule (Hidden when fullscreen stage is open to save GPU backdrop-blur FBOs) */}
      {!isStageOpen && (
      <nav className="pointer-events-auto h-[54px] md:h-[62px] px-2 sm:px-3 rounded-full theme-harmony-dock backdrop-blur-2xl border flex items-center justify-around md:justify-start gap-0.5 sm:gap-1.5 shrink-0">
        {HARMONY_BOTTOM_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = tab.matchIds.includes(activeNav);
          return (
            <button
              key={tab.id}
              onClick={() => setActiveNav(tab.id)}
              className="relative flex-1 md:flex-initial px-3 lg:px-4 py-1.5 rounded-full flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              {isActive && (
                <motion.div
                  layoutId="harmony-bottom-nav-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-full dock-nav-active-pill"
                />
              )}
              <Icon
                style={isActive ? { color: 'var(--theme-accent)' } : undefined}
                className={`relative z-10 w-[18px] h-[18px] transition-colors ${
                  isActive ? '' : 'text-white/55'
                }`}
              />
              <span
                style={isActive ? { color: 'var(--theme-accent)' } : undefined}
                className={`relative z-10 text-[10.5px] font-semibold leading-none ${
                  isActive ? '' : 'text-white/55'
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>
      )}

      {/* Bottom-Right Floating HarmonyOS Vinyl Mini-Player Capsule */}
      {!isStageOpen && (
      <div className="pointer-events-auto h-[58px] md:h-[62px] pl-2.5 pr-3.5 sm:pr-4 rounded-full theme-harmony-dock backdrop-blur-2xl border flex items-center gap-3 sm:gap-4 w-full md:w-auto md:min-w-[330px] lg:min-w-[400px] md:max-w-[460px] lg:max-w-[540px] md:flex-1 relative overflow-hidden">
        {/* Subtle Bottom Progress Line Inside Capsule */}
        <MiniCapsuleProgressLine
          totalDurationMs={totalDurationMs}
          bufferedPercent={bufferedPercent}
          seekToMs={seekToMs}
        />

        {/* Left: Composite Black Vinyl Record + Circular Album Cover */}
        <div
          onClick={() => setStageOpen(true)}
          className="relative flex items-center shrink-0 cursor-pointer group pl-2"
          title="展开沉浸式歌词详情页"
        >
          {/* Peeking Black Vinyl Disc on Left */}
          <div className="absolute left-0 w-10 h-10 rounded-full bg-gradient-to-tr from-[#0B0B0D] via-[#232329] to-[#111115] ring-1 ring-black/30 shadow-md flex items-center justify-center">
            <div className="w-3.5 h-3.5 rounded-full border border-white/15 bg-[#FA2D48]/80" />
          </div>

          {/* Circular Album Cover */}
          <MiniVinylCover
            coverUrl={currentTrack.coverUrl}
            title={currentTrack.title}
            isPlaying={isPlaying}
          />
        </div>

        {/* Center: Track Title & Artist */}
        <div
          onClick={() => setStageOpen(true)}
          className="min-w-0 flex-1 cursor-pointer"
        >
          <div className="text-[13.5px] font-bold text-white truncate leading-tight">
            {currentTrack.title}
          </div>
          <div className="text-[11px] text-white/55 truncate mt-0.5">
            {currentTrack.artists.join(' / ')}
          </div>
        </div>

        {/* Right: Multi-Source Pill + Transport Controls (Heart / Play / Next / Lyrics) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Source Selector Pill */}
          <div className="hidden sm:flex items-center p-[3px] rounded-full dock-source-well gap-0.5">
            {currentTrack.bindings.map((b) => {
              const info = SOURCE_LABELS[b.source];
              const isSelected = activeSourceForPlayback === b.source;
              return (
                <button
                  key={b.source}
                  onClick={() => switchPlaybackSource(b.source)}
                  title={`切换音源: ${info.name} (${b.formatLabel})`}
                  className={`px-2.5 py-1 rounded-full text-[10.5px] font-semibold leading-none transition-all cursor-pointer ${
                    isSelected
                      ? 'dock-source-pill-active'
                      : 'text-white/60 hover:text-white'
                  }`}
                >
                  {info.short}
                </button>
              );
            })}
          </div>

          <button
            onClick={() => toggleFavorite(currentTrack.id)}
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
              currentTrack.isFavorite
                ? 'dock-btn-icon dock-btn-icon-favorited'
                : 'dock-btn-icon'
            }`}
            title="喜欢"
          >
            <Heart
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                currentTrack.isFavorite
                  ? 'text-[#FA2D48] fill-current scale-105'
                  : ''
              }`}
            />
          </button>

          <button
            onClick={togglePlay}
            className="w-9 h-9 rounded-full dock-btn-play flex items-center justify-center shrink-0 cursor-pointer"
            title={isPlaying ? '暂停' : '播放'}
          >
            {isResolvingAudio ? (
              <Loader2 className="w-4 h-4 !text-white animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4 !text-white fill-current" />
            ) : (
              <Play className="w-4 h-4 !text-white fill-current ml-0.5" />
            )}
          </button>

          <button
            onClick={nextTrack}
            className="w-8 h-8 rounded-full dock-btn-icon flex items-center justify-center shrink-0 cursor-pointer"
            title="下一首"
          >
            <SkipForward className="w-3.5 h-3.5 fill-current" />
          </button>

          <button
            onClick={cyclePlayMode}
            className="w-8 h-8 rounded-full dock-btn-icon hidden sm:flex items-center justify-center shrink-0 cursor-pointer"
            title={
              playMode === 'sequential'
                ? '列表循环'
                : playMode === 'repeat_one'
                ? '单曲循环'
                : '随机播放'
            }
          >
            {playMode === 'shuffle' ? (
              <Shuffle className="w-3.5 h-3.5" />
            ) : playMode === 'repeat_one' ? (
              <Repeat1 className="w-3.5 h-3.5 text-[#FA2D48]" />
            ) : (
              <Repeat className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            onClick={() => setPlayQueueOpen(!isPlayQueueOpen)}
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer relative ${
              isPlayQueueOpen ? 'dock-btn-play' : 'dock-btn-icon'
            }`}
            title="播放队列"
          >
            <ListMusic className="w-3.5 h-3.5" />
            {playQueue.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-[#FA2D48] text-[9px] font-bold !text-white flex items-center justify-center">
                {playQueue.length}
              </span>
            )}
          </button>

          <button
            onClick={() => setDesktopLyricOpen(!isDesktopLyricOpen)}
            title="开启 / 关闭系统桌面悬浮歌词窗口"
            className={`w-8 h-8 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 cursor-pointer ${
              isDesktopLyricOpen ? 'dock-btn-play' : 'dock-btn-icon'
            }`}
          >
            词
          </button>

          {isDesktopLyricOpen && isDesktopLyricLocked && (
            <button
              onClick={() => setDesktopLyricLocked(false)}
              title="桌面歌词当前已锁定穿透，点击解锁"
              className="w-8 h-8 rounded-full dock-btn-icon !text-amber-500 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={() => setStageOpen(!isStageOpen)}
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
              isStageOpen ? 'dock-btn-play' : 'dock-btn-icon'
            }`}
            title="展开歌词详情页"
          >
            <Music
              className={`w-3.5 h-3.5 ${isStageOpen ? '!text-white' : ''}`}
            />
          </button>
        </div>
      </div>
      )}
    </div>
  );
};
