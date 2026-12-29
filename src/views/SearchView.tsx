import React, { useDeferredValue, useMemo } from 'react';
import { Search, X, Play, Clock, Trash2 } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { SourceId } from '../types/music';
import { TrackTable } from '../components/TrackTable';

const QUICK_KEYWORDS = ['林俊杰', '周杰伦', '陈奕迅', '王菲', '加州旅馆', '渡口'];

const SEARCH_SCOPES: Array<{ id: 'all' | SourceId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'huawei', label: '华为音乐' },
  { id: 'netease', label: '网易云' },
  { id: 'webdav', label: 'WebDAV' },
  { id: 'local', label: '本地' },
];

export const SearchView: React.FC = () => {
  const tracks = usePlayerStore((s) => s.tracks);
  const activeSourceFilter = usePlayerStore((s) => s.activeSourceFilter);
  const setActiveSourceFilter = usePlayerStore((s) => s.setActiveSourceFilter);
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const searchHistory = usePlayerStore((s) => s.searchHistory);
  const addSearchHistory = usePlayerStore((s) => s.addSearchHistory);
  const removeSearchHistory = usePlayerStore((s) => s.removeSearchHistory);
  const clearSearchHistory = usePlayerStore((s) => s.clearSearchHistory);
  const isSearchingCloud = usePlayerStore((s) => s.isSearchingCloud);
  const searchHuaweiCatalog = usePlayerStore((s) => s.searchHuaweiCatalog);
  const playTrackList = usePlayerStore((s) => s.playTrackList);

  const deferredQuery = useDeferredValue(searchQuery);
  const isOfflineSourceFilter =
    activeSourceFilter === 'local' || activeSourceFilter === 'webdav';

  const queryMatchedAllSources = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artists.join(' ').toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    );
  }, [tracks, deferredQuery]);

  const scopeCounts = useMemo(() => {
    const counts: Record<'all' | SourceId, number> = {
      all: queryMatchedAllSources.length,
      huawei: 0,
      netease: 0,
      webdav: 0,
      local: 0,
    };
    for (const t of queryMatchedAllSources) {
      for (const b of t.bindings) {
        counts[b.source] = (counts[b.source] || 0) + 1;
      }
    }
    return counts;
  }, [queryMatchedAllSources]);

  const matchedTracks = useMemo(() => {
    if (activeSourceFilter === 'all') return queryMatchedAllSources;
    return queryMatchedAllSources.filter((t) =>
      t.bindings.some((b) => b.source === activeSourceFilter)
    );
  }, [queryMatchedAllSources, activeSourceFilter]);

  const handleSearchSubmit = async (
    e?: React.FormEvent,
    customKeyword?: string
  ) => {
    if (e) e.preventDefault();
    const target = (customKeyword ?? searchQuery).trim();
    if (!target) return;
    addSearchHistory(target);
    if (isOfflineSourceFilter) return;
    await searchHuaweiCatalog(target);
  };

  return (
    <div className="space-y-6 select-none">
      {/* Clean Search Input */}
      <div className="space-y-3.5">
        <h1 className="text-[26px] font-bold tracking-[-0.025em] text-[var(--theme-text)]">
          全域检索
        </h1>

        <form onSubmit={(e) => void handleSearchSubmit(e)}>
          <label htmlFor="unified-search-input" className="sr-only">
            搜索歌曲、歌手或专辑
          </label>
          <div className="h-11 px-4 rounded-[13px] inset-group flex items-center gap-2.5 focus-within:border-[var(--theme-border-strong)] transition-colors">
            <Search className="w-4 h-4 text-[var(--theme-muted)] shrink-0" />
            <input
              id="unified-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索歌曲、歌手或专辑..."
              className="w-full bg-transparent text-[14px] text-[var(--theme-text)] placeholder:text-[var(--theme-muted)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索"
                className="text-[var(--theme-muted)] hover:text-[var(--theme-text)] shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            {!isOfflineSourceFilter && searchQuery.trim() && (
              <button
                type="submit"
                disabled={isSearchingCloud}
                className="h-7.5 px-3.5 rounded-lg btn-harmony-primary disabled:opacity-40 text-[12px] font-medium shrink-0 cursor-pointer"
              >
                {isSearchingCloud ? '搜索中...' : '在线搜索'}
              </button>
            )}
          </div>
        </form>

        {/* Recent Search History (Persisted locally) */}
        {searchHistory.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap text-[12px]">
            <span className="inline-flex items-center gap-1 text-[var(--theme-muted)] shrink-0">
              <Clock className="w-3 h-3" />
              <span>最近搜索：</span>
            </span>
            {searchHistory.map((item) => (
              <span
                key={item}
                className="group inline-flex items-center gap-1 pl-3 pr-1.5 py-1 rounded-full bg-[var(--theme-subtle)] hover:bg-[var(--theme-hover)] text-[var(--theme-text)] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery(item);
                    void handleSearchSubmit(undefined, item);
                  }}
                  className="cursor-pointer max-w-[160px] truncate"
                >
                  {item}
                </button>
                <button
                  type="button"
                  onClick={() => removeSearchHistory(item)}
                  aria-label={`删除搜索记录 ${item}`}
                  className="w-4 h-4 rounded-full flex items-center justify-center text-[var(--theme-muted)] hover:text-[var(--theme-text)] opacity-60 group-hover:opacity-100 cursor-pointer"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={clearSearchHistory}
              title="清空搜索历史"
              className="ml-1 inline-flex items-center gap-1 text-[11.5px] text-[var(--theme-muted)] hover:text-[var(--theme-text)] cursor-pointer transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>清空</span>
            </button>
          </div>
        )}

        {/* Quiet Quick Keywords */}
        <div className="flex items-center gap-2 flex-wrap text-[12px]">
          <span className="text-[var(--theme-muted)]">常用：</span>
          {QUICK_KEYWORDS.map((kw) => (
            <button
              type="button"
              key={kw}
              onClick={() => {
                setSearchQuery(kw);
                if (!isOfflineSourceFilter) {
                  void handleSearchSubmit(undefined, kw);
                }
              }}
              className="px-3 py-1 rounded-full bg-[var(--theme-subtle)] hover:bg-[var(--theme-hover)] text-[var(--theme-secondary)] hover:text-[var(--theme-text)] transition-colors cursor-pointer"
            >
              {kw}
            </button>
          ))}
        </div>
      </div>

      {/* Borderless Source Scope Pills + Play Action */}
      <div className="space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {SEARCH_SCOPES.map((scope) => {
              const active = activeSourceFilter === scope.id;
              return (
                <button
                  type="button"
                  key={scope.id}
                  onClick={() => setActiveSourceFilter(scope.id)}
                  className={`px-3.5 py-1.5 rounded-full text-[13px] flex items-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'font-semibold bg-[var(--theme-text)] text-[var(--theme-surface)]'
                      : 'font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                  }`}
                >
                  <span>{scope.label}</span>
                  <span className="text-[11px] font-mono-tabular opacity-75">
                    {scopeCounts[scope.id]}
                  </span>
                </button>
              );
            })}
          </div>

          {matchedTracks.length > 0 && (
            <button
              type="button"
              onClick={() => playTrackList(matchedTracks, 0, false)}
              className="h-7.5 px-3 rounded-lg btn-harmony-secondary text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>播放全部</span>
            </button>
          )}
        </div>

        <TrackTable tracks={matchedTracks} />
      </div>
    </div>
  );
};
