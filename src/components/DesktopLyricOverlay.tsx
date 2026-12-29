import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { usePlayerStore } from '../store/usePlayerStore';
import { subscribeAudioSeek } from '../services/audioEngine';
import { findActiveLyricIndex } from '../utils/lyricUtils';
import {
  DesktopLyricStageContent,
  isTauriRuntime,
  LYRIC_CHANNEL_NAME,
  LyricActionPayload,
  LyricSyncFullPayload,
  LyricSyncTickPayload,
} from './DesktopLyricStandaloneWindow';

/**
 * In-page Browser Desktop Lyric Preview:
 * Uses an adaptive quantized selector so standard LRC lines re-render ONLY when the active line changes
 * (~0.25Hz), while HMRC/TTML word-by-word lines sweep smoothly at ~30Hz.
 */
const BrowserDesktopLyricPreview: React.FC = () => {
  const isLocked = usePlayerStore((s) => s.isDesktopLyricLocked);
  const setOpen = usePlayerStore((s) => s.setDesktopLyricOpen);
  const setLocked = usePlayerStore((s) => s.setDesktopLyricLocked);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const adjustLyricOffset = usePlayerStore((s) => s.adjustLyricOffset);

  const adaptiveCurrentTimeMs = usePlayerStore((s) => {
    const lyrics = s.currentTrack.lyrics;
    if (!lyrics || lyrics.length === 0) return 0;
    const eff = Math.max(0, s.currentTimeMs + s.lyricOffsetMs);
    const idx = findActiveLyricIndex(lyrics, eff);
    if (idx >= 0 && lyrics[idx]?.words?.length) {
      return Math.floor(s.currentTimeMs / 32) * 32;
    }
    return idx >= 0 ? Math.max(0, lyrics[idx].timeMs - s.lyricOffsetMs) : 0;
  });

  return (
    <motion.div
      drag={!isLocked}
      dragMomentum={false}
      initial={{ opacity: 0, y: 12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.96 }}
      className={`fixed bottom-24 left-1/2 -translate-x-1/2 z-[70] min-w-[360px] max-w-[min(88vw,840px)] ${
        isLocked ? 'pointer-events-none' : ''
      }`}
    >
      <DesktopLyricStageContent
        track={currentTrack}
        currentTimeMs={adaptiveCurrentTimeMs}
        lyricOffsetMs={lyricOffsetMs}
        isPlaying={isPlaying}
        isLocked={isLocked}
        isStandaloneWindow={false}
        onTogglePlay={togglePlay}
        onPrev={prevTrack}
        onNext={nextTrack}
        onAdjustOffset={adjustLyricOffset}
        onToggleLock={setLocked}
        onClose={() => setOpen(false)}
      />
    </motion.div>
  );
};

/**
 * Mounted in the Main Player Window (`App.tsx`).
 * - In Tauri desktop runtime: manages the independent OS-level `"desktop-lyric"` window
 *   and streams low-frequency drift-syncs via Tauri IPC (zero React currentTimeMs re-renders).
 * - In browser preview mode: renders an in-page floating preview and communicates via BroadcastChannel.
 */
export const DesktopLyricOverlay: React.FC = () => {
  const isOpen = usePlayerStore((s) => s.isDesktopLyricOpen);
  const isLocked = usePlayerStore((s) => s.isDesktopLyricLocked);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const inTauri = isTauriRuntime();

  // 1. Open / Close the native OS-level Tauri window when `isOpen` changes
  useEffect(() => {
    if (!inTauri) return;
    void invoke('set_desktop_lyric_open', {
      open: isOpen,
      locked: usePlayerStore.getState().isDesktopLyricLocked,
    }).catch(() => {});
  }, [inTauri, isOpen]);

  // 2. Sync OS-level click-through (`set_ignore_cursor_events`) when `isLocked` changes
  useEffect(() => {
    if (!inTauri || !isOpen) return;
    void invoke('set_desktop_lyric_locked', { locked: isLocked }).catch(
      () => {}
    );
  }, [inTauri, isOpen, isLocked]);

  // 3. Strict Tauri IPC vs BroadcastChannel listener split (prevents duplicate action triggers)
  useEffect(() => {
    const handleAction = (payload: LyricActionPayload) => {
      if (!payload || typeof payload !== 'object') return;
      const st = usePlayerStore.getState();
      switch (payload.action) {
        case 'request-sync': {
          const fullPayload: LyricSyncFullPayload = {
            kind: 'full',
            track: st.currentTrack,
            currentTimeMs: st.currentTimeMs,
            lyricOffsetMs: st.lyricOffsetMs,
            isPlaying: st.isPlaying,
            isLocked: st.isDesktopLyricLocked,
          };
          if (inTauri) {
            void emit('desktop-lyric-sync', fullPayload);
          } else {
            try {
              channelRef.current?.postMessage(fullPayload);
            } catch {
              // ignore
            }
          }
          break;
        }
        case 'toggle-play':
          st.togglePlay();
          break;
        case 'prev':
          st.prevTrack();
          break;
        case 'next':
          st.nextTrack();
          break;
        case 'offset':
          if (typeof payload.value === 'number') {
            st.adjustLyricOffset(payload.value);
          }
          break;
        case 'lock':
          if (typeof payload.value === 'boolean') {
            st.setDesktopLyricLocked(payload.value);
          }
          break;
        case 'close':
          st.setDesktopLyricOpen(false);
          break;
      }
    };

    if (!inTauri) {
      let bc: BroadcastChannel | null = null;
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(LYRIC_CHANNEL_NAME);
        channelRef.current = bc;
        bc.onmessage = (ev) => {
          if (ev.data && typeof ev.data.action === 'string') {
            handleAction(ev.data as LyricActionPayload);
          }
        };
      }
      return () => {
        bc?.close();
        channelRef.current = null;
      };
    }

    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = <T,>(event: string, cb: (payload: T) => void) => {
      listen<T>(event, (ev) => cb(ev.payload))
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch(() => {});
    };

    register<LyricActionPayload>('desktop-lyric-action', handleAction);
    register('desktop-lyric-closed', () => {
      usePlayerStore.getState().setDesktopLyricOpen(false);
    });
    register('tray-toggle-desktop-lyric-lock', () => {
      const currLocked = usePlayerStore.getState().isDesktopLyricLocked;
      usePlayerStore.getState().setDesktopLyricLocked(!currLocked);
    });

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [inTauri]);

  // 4. Broadcast full track + lyrics snapshot whenever track or playback flags change
  useEffect(() => {
    if (!isOpen) return;
    const nowTime = usePlayerStore.getState().currentTimeMs;
    const fullPayload: LyricSyncFullPayload = {
      kind: 'full',
      track: currentTrack,
      currentTimeMs: nowTime,
      lyricOffsetMs,
      isPlaying,
      isLocked,
    };
    if (inTauri) {
      void emit('desktop-lyric-sync', fullPayload);
    } else {
      try {
        channelRef.current?.postMessage(fullPayload);
      } catch {
        // ignore
      }
    }
  }, [
    inTauri,
    isOpen,
    currentTrack,
    currentTrack.lyrics,
    lyricOffsetMs,
    isPlaying,
    isLocked,
  ]);

  // 5. Imperative store & seek subscription for low-frequency IPC drift sync (zero idle IPC when paused)
  useEffect(() => {
    if (!isOpen) return;
    let lastSentWallMs = 0;
    let lastSentTimeMs = usePlayerStore.getState().currentTimeMs;

    const pushTick = (timeMs: number, force = false) => {
      const st = usePlayerStore.getState();
      if (!force && !st.isPlaying) return;
      const nowWall = performance.now();
      if (
        !force &&
        Math.abs(timeMs - lastSentTimeMs) < 400 &&
        nowWall - lastSentWallMs < 1200
      ) {
        return;
      }
      lastSentTimeMs = timeMs;
      lastSentWallMs = nowWall;
      const tickPayload: LyricSyncTickPayload = {
        kind: 'tick',
        currentTimeMs: timeMs,
        lyricOffsetMs: st.lyricOffsetMs,
        isPlaying: st.isPlaying,
        isLocked: st.isDesktopLyricLocked,
      };
      if (inTauri) {
        void emit('desktop-lyric-tick', tickPayload);
      } else {
        try {
          channelRef.current?.postMessage(tickPayload);
        } catch {
          // ignore
        }
      }
    };

    const unsubStore = usePlayerStore.subscribe((state, prevState) => {
      if (state.currentTimeMs !== prevState.currentTimeMs && state.isPlaying) {
        pushTick(state.currentTimeMs, false);
      }
    });
    const unsubSeek = subscribeAudioSeek((seekMs) => {
      pushTick(seekMs, true);
    });

    return () => {
      unsubStore();
      unsubSeek();
    };
  }, [inTauri, isOpen]);

  if (inTauri) {
    return null;
  }

  return (
    <AnimatePresence>
      {isOpen && <BrowserDesktopLyricPreview />}
    </AnimatePresence>
  );
};
