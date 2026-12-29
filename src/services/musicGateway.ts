import {
  apiUrl,
  initBridgePort,
  isTauriRuntime,
  rewriteBridgeUrl,
} from './gateway/bridgeRuntime';
import {
  abortGatewayChannel,
  acquireChannelAbortSignal,
  clearGatewayCaches,
  dedupeInflightRequest,
  getGatewayTelemetryStats,
} from './gateway/requestOrchestrator';
import { huaweiGatewayMethods } from './gateway/huaweiGateway';
import { neteaseGatewayMethods } from './gateway/neteaseGateway';
import { localWebdavGatewayMethods } from './gateway/localWebdavGateway';

export type {
  GatewayTelemetryStats,
  HuaweiPlaylistDetailResult,
  HuaweiRecommendedPlaylistCard,
  HuaweiSessionStatus,
  LocalScanResult,
  NeteaseSessionStatus,
  ResolvedStreamResult,
  SyncedHuaweiLibrary,
  SyncedNeteaseLibrary,
  SyncedWebdavLibrary,
  WebdavSessionStatus,
} from './gateway/types';

export {
  isTauriRuntime,
  initBridgePort,
  apiUrl,
  rewriteBridgeUrl,
  dedupeInflightRequest,
  acquireChannelAbortSignal,
  abortGatewayChannel,
  clearGatewayCaches,
  getGatewayTelemetryStats,
};

/**
 * Unified Multi-Source Music Gateway Service
 * Composed from focused source adapters (`huaweiGateway`, `neteaseGateway`, `localWebdavGateway`)
 * with memory-bounded LRU caches, in-flight Promise deduplication, and `AbortController` superseding.
 */
export const musicGateway = {
  ...huaweiGatewayMethods,
  ...neteaseGatewayMethods,
  ...localWebdavGatewayMethods,
};
