import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Play, Pause, Shuffle, RefreshCw, Maximize2 } from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  HuaweiRecommendedPlaylistCard,
  musicGateway,
} from '../services/musicGateway';
import { toThumbnailCoverUrl, TrackTable } from '../components/TrackTable';

const COVER_FALLBACK_SVG =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240' viewBox='0 0 240 240'><rect width='240' height='240' fill='%231d1f26'/><circle cx='120' cy='120' r='56' fill='none' stroke='%233a3f4d' stroke-width='1.5'/><circle cx='120' cy='120' r='10' fill='%233a3f4d'/></svg>";

const onCoverImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.currentTarget;
  if (img.dataset.fallbackApplied) return;
  img.dataset.fallbackApplied = '1';
  img.src = COVER_FALLBACK_SVG;
};

type TrackFilterTab = 'all' | 'favorites' | 'lossless' | 'artists';

const DEFAULT_HUAWEI_RECOMMENDED_PLAYLISTS: HuaweiRecommendedPlaylistCard[] = [
  {
    id: 'pl_hw_LWPp-V39aVeVP9IRL',
    sourcePlaylistId: 'LWPp-V39aVeVP9IRL',
    title: '那些年单曲循环过的华语歌',
    description: '经典华语流行精选',
    playCount: '630.4万',
    trackCount: 57,
    coverUrl:
      'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_pgcsonglistcover_100_1/3/v3/fpEuFm2WQRKAlD0dbQkyzw/b47fe3a1-d2f0-45ae-9a5c-80b6129720a1.jpg/music_pgcsonglistcover_500x500.webp',
  },
  {
    id: 'pl_hw_MaD_RNL1AAJ9pR6gT',
    sourcePlaylistId: 'MaD_RNL1AAJ9pR6gT',
    title: '环球音乐·华语精选',
    description: '环球唱片华语金曲',
    playCount: '3616.8万',
    trackCount: 68,
    coverUrl:
      'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_pgcsonglistcover_100_1/0/v3/GFK31hk6Tq-aDFCvPAVwRQ/e0e353d0-f67a-4c02-91c3-2531438a54c3.jpg/music_pgcsonglistcover_500x500.webp',
  },
  {
    id: 'pl_hw_u.MIJnNpl_u9NsaljIn',
    sourcePlaylistId: 'u.MIJnNpl_u9NsaljIn',
    title: '自己买花，自己长大',
    description: '独立人声与原声吉他',
    playCount: '1938.9万',
    trackCount: 30,
    coverUrl:
      'https://music-pics-drcn.dbankcdn.cn/image/d8/5c/F97CA101DC4DD4ECE715D19FFBA6C999_middleImage.jpg',
  },
  {
    id: 'pl_hw_u.MH2uscz9HzxbaLlSI',
    sourcePlaylistId: 'u.MH2uscz9HzxbaLlSI',
    title: '90 后老歌仓库',
    description: '黄金年代经典录音',
    playCount: '2836.9万',
    trackCount: 30,
    coverUrl:
      'https://music-pics-drcn.dbankcdn.cn/image/aa/a1/DD673B6698D18893DA135571B8854E38_bigIcon.jpg',
  },
  {
    id: 'pl_hw_u.NKO5y2uQsrxR35KoS',
    sourcePlaylistId: 'u.NKO5y2uQsrxR35KoS',
    title: '让歌声给岁月写满柔情',
    description: '温暖抒情人声精选',
    playCount: '2017.1万',
    trackCount: 20,
    coverUrl:
      'https://music-pics-drcn.dbankcdn.cn/image/90/42/28708724C1C97BB09398395E2F83A82A_middleImage.jpg',
  },
];

const RECOMMENDATION_TOPICS = [
  '华语精选',
  '治愈华语',
  '粤语经典',
  '欧美流行',
  '热门歌单',
];

const FEATURED_ARTISTS = [
  {
    name: '林俊杰',
    avatar:
      'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=200&auto=format&fit=crop&q=80',
  },
  {
    name: '周杰伦',
    avatar:
      'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=200&auto=format&fit=crop&q=80',
  },
  {
    name: '陈奕迅',
    avatar:
      'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=200&auto=format&fit=crop&q=80',
  },
  {
    name: '王力宏',
    avatar:
      'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=200&auto=format&fit=crop&q=80',
  },
  {
    name: '王菲',
    avatar:
      'https://images.unsplash.com/photo-1459749411175-04bf5292ceea?w=200&auto=format&fit=crop&q=80',
  },
];

export const FavoritesView: React.FC = () => {
  const tracks = usePlayerStore((s) => s.tracks);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const setStageOpen = usePlayerStore((s) => s.setStageOpen);
  const activeSourceFilter = usePlayerStore((s) => s.activeSourceFilter);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const searchHuaweiCatalog = usePlayerStore((s) => s.searchHuaweiCatalog);
  const openCuratedPlaylist = usePlayerStore((s) => s.openCuratedPlaylist);

  const [filterTab, setFilterTab] = useState<TrackFilterTab>('all');
  const [artistFilter, setArtistFilter] = useState<string | null>(null);
  const [recommendedCards, setRecommendedCards] = useState<
    HuaweiRecommendedPlaylistCard[]
  >(DEFAULT_HUAWEI_RECOMMENDED_PLAYLISTS);
  const [topicIdx, setTopicIdx] = useState<number>(0);
  const [isRefreshingRecs, setIsRefreshingRecs] = useState<boolean>(false);
  const recSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++recSeqRef.current;
    const loader =
      activeSourceFilter === 'netease'
        ? musicGateway.fetchNeteaseRecommendations()
        : musicGateway.fetchHuaweiRecommendations('华语精选');
    loader.then((list) => {
      if (seq === recSeqRef.current && list.length >= 5) {
        setRecommendedCards(list.slice(0, 5));
      }
    });
  }, [activeSourceFilter]);

  const refreshRecommendations = async () => {
    if (isRefreshingRecs) return;
    const seq = ++recSeqRef.current;
    setIsRefreshingRecs(true);
    const nextIdx = (topicIdx + 1) % RECOMMENDATION_TOPICS.length;
    setTopicIdx(nextIdx);
    try {
      const list =
        activeSourceFilter === 'netease'
          ? await musicGateway.fetchNeteaseRecommendations()
          : await musicGateway.fetchHuaweiRecommendations(
              RECOMMENDATION_TOPICS[nextIdx]
            );
      if (seq === recSeqRef.current && list.length >= 5) {
        setRecommendedCards(list.slice(0, 5));
      }
    } finally {
      if (seq === recSeqRef.current) {
        setIsRefreshingRecs(false);
      }
    }
  };

  const hasRealNcmTracks = useMemo(
    () => tracks.some((t) => t.id.startsWith('ncm_')),
    [tracks]
  );
  const hasRealHwTracks = useMemo(
    () => tracks.some((t) => t.id.startsWith('hw_')),
    [tracks]
  );

  const sourceFilteredTracks = useMemo(
    () =>
      activeSourceFilter === 'all'
        ? tracks
        : activeSourceFilter === 'netease'
          ? hasRealNcmTracks
            ? tracks.filter((t) => t.id.startsWith('ncm_'))
            : tracks.filter((t) =>
                t.bindings.some((b) => b.source === 'netease')
              )
          : activeSourceFilter === 'huawei'
            ? hasRealHwTracks
              ? tracks.filter((t) => t.id.startsWith('hw_'))
              : tracks.filter((t) =>
                  t.bindings.some((b) => b.source === 'huawei')
                )
            : tracks.filter((t) =>
                t.bindings.some((b) => b.source === activeSourceFilter)
              ),
    [tracks, activeSourceFilter, hasRealNcmTracks, hasRealHwTracks]
  );

  const isNeteaseMode = activeSourceFilter === 'netease';

  const filteredTableTracks = useMemo(() => {
    let base = sourceFilteredTracks;
    if (filterTab === 'favorites') {
      base = base.filter((t) => t.isFavorite);
    } else if (filterTab === 'lossless') {
      base = base.filter((t) =>
        t.bindings.some((b) => b.quality === 'hires' || b.quality === 'lossless')
      );
    }
    if (!artistFilter) return base;
    const needle = artistFilter.toLowerCase();
    return base.filter((t) =>
      t.artists.some((a) => a.toLowerCase().includes(needle))
    );
  }, [sourceFilteredTracks, filterTab, artistFilter]);

  const buildTrackSlice = (offset: number, count: number): string[] => {
    if (sourceFilteredTracks.length === 0) return [];
    const rotated = [
      ...sourceFilteredTracks.slice(offset % sourceFilteredTracks.length),
      ...sourceFilteredTracks.slice(0, offset % sourceFilteredTracks.length),
    ];
    return rotated.slice(0, Math.min(count, rotated.length)).map((t) => t.id);
  };

  const spotlightStations = [
    {
      id: isNeteaseMode ? 'pl_ncm_3778678' : 'pl_hero_listen_now',
      sourcePlaylistId: isNeteaseMode ? '3778678' : 'N0dkEOhQ6HMFtiDAb',
      kind: (isNeteaseMode ? 'imported' : 'local') as 'imported' | 'local',
      title: isNeteaseMode ? '热歌电台' : '继续聆听',
      subtitle: sourceFilteredTracks[0]
        ? `${sourceFilteredTracks[0].title} · ${sourceFilteredTracks[0].artists.join('/')}`
        : '华语流行精选',
      coverUrl:
        sourceFilteredTracks[0]?.coverUrl ||
        'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_pgcsonglistcover_100_1/ec/v3/Xc6DsPobTyqPXJx__K65lg/732edf4c-b19d-49fd-814d-b7402d032543.jpg/music_pgcsonglistcover_500x500.webp',
      trackIds: buildTrackSlice(0, 25),
    },
    {
      id: isNeteaseMode ? 'pl_ncm_19723756' : 'pl_hero_daily_30',
      sourcePlaylistId: isNeteaseMode ? '19723756' : 'u.Mese7_VQp0taJIdcK',
      kind: (isNeteaseMode ? 'imported' : 'local') as 'imported' | 'local',
      title: '每日 30 首',
      subtitle: sourceFilteredTracks[1]
        ? `${sourceFilteredTracks[1].title} · ${sourceFilteredTracks[1].artists.join('/')}`
        : '每日更新推荐曲目',
      coverUrl:
        sourceFilteredTracks[1]?.coverUrl ||
        'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_pgcsonglistcover_100_1/3a/v3/n-3pdnO7TU6SAZM9QQfayg/30f7e79a-75e9-4dde-81e9-8a4040406cf6.jpg/music_pgcsonglistcover_500x500.webp',
      trackIds: [],
    },
    {
      id: isNeteaseMode ? 'pl_ncm_3779629' : 'pl_hero_new_releases',
      sourcePlaylistId: isNeteaseMode ? '3779629' : 'O4PIWQ-1wQD9T9k-F',
      kind: (isNeteaseMode ? 'imported' : 'local') as 'imported' | 'local',
      title: '华语新声',
      subtitle: sourceFilteredTracks[2]
        ? `${sourceFilteredTracks[2].title} · ${sourceFilteredTracks[2].artists.join('/')}`
        : '近期发行单曲',
      coverUrl:
        sourceFilteredTracks[2]?.coverUrl ||
        'https://contentcenter-drcn.dbankcdn.cn/img/pub_1/HW-Music_pgcsonglistcover_100_1/fe/v3/UxWSW8twQ9iswdT47gEwmg/b8bc9588-31fc-4324-a61a-3eff11c70c12.jpg/music_pgcsonglistcover_500x500.webp',
      trackIds: [],
    },
    {
      id: isNeteaseMode ? 'pl_ncm_2884035' : 'pl_hero_heartbeat_radar',
      sourcePlaylistId: isNeteaseMode ? '2884035' : 'u.M_uZkeuvWMKgF2oyJ',
      kind: (isNeteaseMode ? 'imported' : 'local') as 'imported' | 'local',
      title: '心动雷达',
      subtitle: sourceFilteredTracks[3]
        ? `${sourceFilteredTracks[3].title} · ${sourceFilteredTracks[3].artists.join('/')}`
        : '独立人声与器乐',
      coverUrl:
        sourceFilteredTracks[3]?.coverUrl ||
        'https://music-pics-drcn.dbankcdn.cn/image/11/3f/D953BC2059A798D535B2952CE704AC58_middleImage.jpg',
      trackIds: [],
    },
  ];

  const FILTER_TABS: Array<{ id: TrackFilterTab; label: string }> = [
    { id: 'all', label: '全部曲目' },
    { id: 'favorites', label: '我喜欢' },
    { id: 'lossless', label: '无损' },
    { id: 'artists', label: '歌手' },
  ];

  const heroTrack = currentTrack || sourceFilteredTracks[0];
  const heroPrimaryBinding = heroTrack?.bindings?.[0];

  return (
    <div className="space-y-11 select-none">
      {/* Section 1: Adaptive Translucent Editorial Hero (Harmonious in Light & Dark) */}
      <section className="space-y-4">
        <div className="flex items-end justify-between gap-2">
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[var(--theme-text)] leading-none">
            现在就听
          </h1>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 sm:gap-5 items-stretch">
          {/* Left 7 cols on xl: Theme-Adaptive Atmospheric Frosted Artwork Hero */}
          {heroTrack && (
            <div className="xl:col-span-7 relative rounded-[26px] inset-group squircle overflow-hidden p-4 sm:p-5 flex flex-row items-center gap-4 sm:gap-6 shadow-[inset_0_1px_0_var(--theme-specular),var(--theme-shadow-sm)]">
              {/* Gentle Blurred Cover Color Wash (Adapts cleanly to Light & Dark) */}
              <img
                src={heroTrack.coverUrl}
                alt=""
                aria-hidden="true"
                onError={onCoverImgError}
                className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-3xl opacity-[0.16] dark:opacity-[0.3] saturate-150"
              />
              <div
                aria-hidden="true"
                style={{
                  background:
                    'linear-gradient(125deg, color-mix(in srgb, var(--theme-surface) 74%, transparent) 0%, color-mix(in srgb, var(--theme-surface) 58%, transparent) 58%, color-mix(in srgb, var(--theme-surface) 82%, transparent) 100%)',
                }}
                className="pointer-events-none absolute inset-0"
              />

              <button
                type="button"
                onClick={() => setStageOpen(true)}
                aria-label={`展开 ${heroTrack.title} 全屏舞台`}
                className="relative z-10 w-24 h-24 sm:w-36 sm:h-36 rounded-[14px] overflow-hidden shrink-0 artwork-frame bg-[var(--theme-subtle)] group cursor-pointer"
              >
                <img
                  src={heroTrack.coverUrl}
                  alt={heroTrack.title}
                  onError={onCoverImgError}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                />
                <span className="absolute inset-0 bg-black/0 group-hover:bg-black/32 transition-colors flex items-center justify-center">
                  <Maximize2 className="w-5 h-5 !text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                </span>
              </button>

              <div className="relative z-10 min-w-0 flex-1 flex flex-col justify-between gap-3 sm:gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-medium text-[var(--theme-secondary)]">
                      {isPlaying ? '正在播放' : '焦点推荐'}
                    </span>
                    {heroPrimaryBinding?.formatLabel && (
                      <span className="badge-lossless">
                        {heroPrimaryBinding.formatLabel}
                      </span>
                    )}
                  </div>

                  <h2 className="text-[19px] sm:text-[24px] font-bold tracking-[-0.025em] text-[var(--theme-text)] line-clamp-1">
                    {heroTrack.title}
                  </h2>
                  <p className="text-[12.5px] sm:text-[13.5px] text-[var(--theme-secondary)] line-clamp-1">
                    {heroTrack.artists.join(' / ')} · {heroTrack.album}
                  </p>
                </div>

                <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="h-8.5 sm:h-9 px-4 sm:px-5 rounded-full btn-harmony-primary text-[12.5px] sm:text-[13px] font-semibold flex items-center gap-1.5 sm:gap-2 cursor-pointer"
                  >
                    {isPlaying ? (
                      <>
                        <Pause className="w-3.5 h-3.5 fill-current" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>继续播放</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setStageOpen(true)}
                    className="h-8.5 sm:h-9 px-3.5 sm:px-4 rounded-full btn-harmony-secondary text-[12.5px] sm:text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline sm:inline">沉浸舞台</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Right 5 cols on xl: Equal-height 2x2 Grid strictly flush with Left Hero top & bottom */}
          <div className="xl:col-span-5 grid grid-cols-1 sm:grid-cols-2 auto-rows-fr gap-3.5 h-full">
            {spotlightStations.map((st) => (
              <div
                key={st.id}
                onClick={() =>
                  void openCuratedPlaylist({
                    id: st.id,
                    sourcePlaylistId: st.sourcePlaylistId,
                    kind: st.kind,
                    name: st.title,
                    description: st.subtitle,
                    coverUrl: st.coverUrl,
                    trackIds: st.trackIds,
                  })
                }
                className="group h-full rounded-[20px] squircle bg-[var(--theme-subtle)] hover:bg-[var(--theme-hover)] p-2.5 flex items-center gap-3.5 cursor-pointer transition-colors"
              >
                <div className="relative w-14 h-14 rounded-[10px] overflow-hidden shrink-0 bg-[var(--theme-elevated)] ring-1 ring-[var(--theme-cover-ring)]">
                  <img
                    src={st.coverUrl}
                    alt={st.title}
                    onError={onCoverImgError}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.06]"
                  />
                  <button
                    type="button"
                    aria-label={`播放 ${st.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void openCuratedPlaylist({
                        id: st.id,
                        sourcePlaylistId: st.sourcePlaylistId,
                        kind: st.kind,
                        name: st.title,
                        description: st.subtitle,
                        coverUrl: st.coverUrl,
                        trackIds: st.trackIds,
                        autoPlayFirst: true,
                      });
                    }}
                    className="absolute inset-0 bg-black/38 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer"
                  >
                    <Play className="w-4 h-4 !text-white fill-current ml-0.5" />
                  </button>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-semibold text-[var(--theme-text)] truncate">
                    {st.title}
                  </div>
                  <div className="text-[11.5px] text-[var(--theme-secondary)] truncate mt-0.5">
                    {st.subtitle}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 2: Curated Playlists Gallery */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[19px] font-bold tracking-[-0.02em] text-[var(--theme-text)]">
            精选歌单
          </h2>
          <button
            type="button"
            onClick={() => void refreshRecommendations()}
            disabled={isRefreshingRecs}
            className="text-[12px] font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isRefreshingRecs ? 'animate-spin' : ''}`}
            />
            <span>换一批</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
          {recommendedCards.map((card) => (
            <div
              key={card.id}
              onClick={() =>
                void openCuratedPlaylist({
                  id: card.id,
                  sourcePlaylistId: card.sourcePlaylistId,
                  kind: card.id.startsWith('pl_ncm_') ? 'imported' : 'local',
                  name: card.title,
                  description: card.description,
                  coverUrl: card.coverUrl,
                  trackIds: [],
                })
              }
              className="group cursor-pointer space-y-2.5"
            >
              <div className="aspect-square rounded-xl overflow-hidden relative bg-[var(--theme-subtle)] artwork-frame">
                <img
                  src={toThumbnailCoverUrl(card.coverUrl)}
                  alt={card.title}
                  loading="lazy"
                  onError={onCoverImgError}
                  className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]"
                />
                <button
                  type="button"
                  aria-label={`播放 ${card.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openCuratedPlaylist({
                      id: card.id,
                      sourcePlaylistId: card.sourcePlaylistId,
                      kind: card.id.startsWith('pl_ncm_')
                        ? 'imported'
                        : 'local',
                      name: card.title,
                      description: card.description,
                      coverUrl: card.coverUrl,
                      trackIds: [],
                      autoPlayFirst: true,
                    });
                  }}
                  className="absolute bottom-3 right-3 w-9 h-9 rounded-full btn-play-fab flex items-center justify-center opacity-0 translate-y-1.5 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                </button>
              </div>
              <div className="px-0.5">
                <p className="text-[13.5px] font-medium text-[var(--theme-text)] line-clamp-1">
                  {card.title}
                </p>
                <p className="text-[11.5px] font-mono-tabular text-[var(--theme-muted)] mt-0.5">
                  {card.trackCount} 首
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3: Borderless Pill Filter Tabs + TrackTable */}
      <section className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          {/* Soft Pill Filter Tabs */}
          <div className="flex items-center gap-1.5">
            {FILTER_TABS.map((tab) => {
              const active = filterTab === tab.id;
              return (
                <button
                  type="button"
                  key={tab.id}
                  onClick={() => {
                    setFilterTab(tab.id);
                    if (tab.id !== 'artists') setArtistFilter(null);
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-[13px] transition-colors cursor-pointer ${
                    active
                      ? 'font-semibold bg-[var(--theme-text)] text-[var(--theme-surface)]'
                      : 'font-medium text-[var(--theme-secondary)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-subtle)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Quiet Playback Actions */}
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-mono-tabular text-[var(--theme-muted)] mr-1">
              {filteredTableTracks.length} 首
            </span>
            <button
              type="button"
              onClick={() => playTrackList(filteredTableTracks, 0, true)}
              disabled={filteredTableTracks.length === 0}
              className="h-8 px-3.5 rounded-[9px] btn-harmony-secondary disabled:opacity-40 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>随机</span>
            </button>
            <button
              type="button"
              onClick={() => playTrackList(filteredTableTracks, 0, false)}
              disabled={filteredTableTracks.length === 0}
              className="h-8 px-4 rounded-[9px] btn-harmony-primary disabled:opacity-40 text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>播放全部</span>
            </button>
          </div>
        </div>

        {/* Minimal Artist Row when '歌手' tab is selected */}
        {filterTab === 'artists' && (
          <div className="flex items-center gap-2.5 flex-wrap py-1">
            {FEATURED_ARTISTS.map((art) => {
              const selected = artistFilter === art.name;
              return (
                <button
                  type="button"
                  key={art.name}
                  onClick={() => {
                    if (selected) {
                      setArtistFilter(null);
                    } else {
                      setArtistFilter(art.name);
                      void searchHuaweiCatalog(art.name);
                    }
                  }}
                  className={`pr-3.5 pl-1.5 py-1 rounded-full flex items-center gap-2 text-[12.5px] transition-colors cursor-pointer border ${
                    selected
                      ? 'border-[var(--theme-accent)] bg-[var(--theme-accent)]/12 text-[var(--theme-text)] font-semibold'
                      : 'border-[var(--theme-border)] bg-[var(--theme-surface)] hover:bg-[var(--theme-subtle)] text-[var(--theme-secondary)] hover:text-[var(--theme-text)]'
                  }`}
                >
                  <img
                    src={art.avatar}
                    alt={art.name}
                    className="w-6 h-6 rounded-full object-cover"
                  />
                  <span>{art.name}</span>
                </button>
              );
            })}
          </div>
        )}

        <AnimatePresence mode="wait">
          <motion.div
            key={`${filterTab}-${artistFilter || 'all'}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          >
            <TrackTable tracks={filteredTableTracks} />
          </motion.div>
        </AnimatePresence>
      </section>
    </div>
  );
};
