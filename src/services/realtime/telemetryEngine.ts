import { DataFrame } from '@grafana/data';
import { config } from '@grafana/runtime';
import { DataFreshnessStatus, TelemetryCollectionMetadata } from '../../types';
import { extractLatestTimestampFromFrames, resolveTimeRangeMs } from '../datasource/datasourceService';

export type TelemetrySourceKind =
  | 'prometheus'
  | 'mimir'
  | 'loki'
  | 'tempo'
  | 'jaeger'
  | 'cloudwatch'
  | 'azure_monitor'
  | 'google_cloud_monitoring'
  | 'influxdb'
  | 'graphite'
  | 'sql'
  | 'unknown';

export interface DatasourceCapabilityProfile {
  kind: TelemetrySourceKind;
  signalCategory: 'metrics' | 'logs' | 'traces' | 'unknown';
  supportsPromQL: boolean;
  supportsLogQL: boolean;
  supportsTraceQL: boolean;
  supportsMetricMetadata: boolean;
  supportsLabelDiscovery: boolean;
}

export function detectDatasourceCapabilities(dsType: string): DatasourceCapabilityProfile {
  const lower = (dsType || '').toLowerCase();
  if (lower.includes('mimir')) {
    return {
      kind: 'mimir',
      signalCategory: 'metrics',
      supportsPromQL: true,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: true,
      supportsLabelDiscovery: true,
    };
  }
  if (lower.includes('prometheus')) {
    return {
      kind: 'prometheus',
      signalCategory: 'metrics',
      supportsPromQL: true,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: true,
      supportsLabelDiscovery: true,
    };
  }
  if (lower.includes('loki')) {
    return {
      kind: 'loki',
      signalCategory: 'logs',
      supportsPromQL: false,
      supportsLogQL: true,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: true,
    };
  }
  if (lower.includes('tempo')) {
    return {
      kind: 'tempo',
      signalCategory: 'traces',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: true,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: true,
    };
  }
  if (lower.includes('jaeger') || lower.includes('zipkin') || lower.includes('xray')) {
    return {
      kind: 'jaeger',
      signalCategory: 'traces',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (lower.includes('cloudwatch')) {
    return {
      kind: 'cloudwatch',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (lower.includes('azure')) {
    return {
      kind: 'azure_monitor',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (lower.includes('stackdriver') || lower.includes('google-cloud')) {
    return {
      kind: 'google_cloud_monitoring',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (lower.includes('influx')) {
    return {
      kind: 'influxdb',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (lower.includes('graphite')) {
    return {
      kind: 'graphite',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  if (/sql|postgres|mysql|mssql|clickhouse|sqlite|snowflake|bigquery/.test(lower)) {
    return {
      kind: 'sql',
      signalCategory: 'metrics',
      supportsPromQL: false,
      supportsLogQL: false,
      supportsTraceQL: false,
      supportsMetricMetadata: false,
      supportsLabelDiscovery: false,
    };
  }
  return {
    kind: 'unknown',
    signalCategory: 'unknown',
    supportsPromQL: false,
    supportsLogQL: false,
    supportsTraceQL: false,
    supportsMetricMetadata: false,
    supportsLabelDiscovery: false,
  };
}

export async function runBounded<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = 4,
  signal?: AbortSignal
): Promise<T[]> {
  if (tasks.length === 0) {
    return [];
  }
  const safeConcurrency = Math.max(1, Math.min(concurrency, tasks.length));
  const results = new Array<T>(tasks.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < tasks.length) {
      if (signal?.aborted) {
        throw new Error('Telemetry collection aborted.');
      }
      const idx = nextIndex++;
      results[idx] = await tasks[idx]();
    }
  }

  await Promise.all(Array.from({ length: safeConcurrency }, () => worker()));
  return results;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

const telemetryCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const MAX_CACHE_ENTRIES = 80;
const DEFAULT_CACHE_TTL_MS = 15_000;

function getPermissionScopePrefix(): string {
  try {
    const bootUser = config?.bootData?.user;
    const orgId = bootUser?.orgId ?? 0;
    const login = bootUser?.login || 'anon';
    return `org:${orgId}:user:${login}`;
  } catch {
    return 'org:0:user:anon';
  }
}

export function clearTelemetryCache(): void {
  telemetryCache.clear();
  inFlightRequests.clear();
}

export interface CachedCollectOptions {
  ttlMs?: number;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface CachedCollectResult<T> {
  data: T;
  cacheHit: boolean;
  deduplicated: boolean;
  durationMs: number;
}

export async function collectWithDedupeAndCache<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  options: CachedCollectOptions = {}
): Promise<CachedCollectResult<T>> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    throw new Error('Telemetry collection cancelled.');
  }

  const scopedKey = `${getPermissionScopePrefix()}::${cacheKey}`;
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = Date.now();

  if (!options.forceRefresh && ttlMs > 0) {
    const hit = telemetryCache.get(scopedKey);
    if (hit && hit.expiresAt > now) {
      return {
        data: hit.value as T,
        cacheHit: true,
        deduplicated: false,
        durationMs: Date.now() - startedAt,
      };
    }
    if (hit) {
      telemetryCache.delete(scopedKey);
    }
  }

  const existingInFlight = inFlightRequests.get(scopedKey);
  if (existingInFlight && !options.forceRefresh) {
    const data = (await existingInFlight) as T;
    return {
      data,
      cacheHit: false,
      deduplicated: true,
      durationMs: Date.now() - startedAt,
    };
  }

  const workPromise = (async () => {
    try {
      const value = await fetcher();
      if (ttlMs > 0 && !options.signal?.aborted) {
        if (telemetryCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = telemetryCache.keys().next().value;
          if (oldestKey) {
            telemetryCache.delete(oldestKey);
          }
        }
        telemetryCache.set(scopedKey, { expiresAt: Date.now() + ttlMs, value });
      }
      return value;
    } finally {
      inFlightRequests.delete(scopedKey);
    }
  })();

  inFlightRequests.set(scopedKey, workPromise);
  const data = await workPromise;
  return {
    data,
    cacheHit: false,
    deduplicated: false,
    durationMs: Date.now() - startedAt,
  };
}

export function evaluateDataFreshness(
  frames: DataFrame[],
  from: string,
  to: string,
  errors: string[] = [],
  expectedMaxLagSec = 300
): { status: DataFreshnessStatus; latestSampleAgeSec: number | null } {
  if (errors.length > 0 && frames.length === 0) {
    return { status: 'error', latestSampleAgeSec: null };
  }
  const latestMs = extractLatestTimestampFromFrames(frames);
  if (latestMs === null) {
    const hasRows = frames.some((f) => f.length > 0);
    return { status: hasRows ? 'partial' : 'empty', latestSampleAgeSec: null };
  }

  const { toMs } = resolveTimeRangeMs(from, to);
  const lagSec = Math.max(0, Math.round((toMs - latestMs) / 1000));
  if (lagSec > expectedMaxLagSec * 2) {
    return { status: 'stale', latestSampleAgeSec: lagSec };
  }
  if (lagSec > expectedMaxLagSec) {
    return { status: 'delayed', latestSampleAgeSec: lagSec };
  }
  if (errors.length > 0) {
    return { status: 'partial', latestSampleAgeSec: lagSec };
  }
  return { status: 'fresh', latestSampleAgeSec: lagSec };
}

export function computeTelemetryFingerprint(parts: Array<string | number | undefined | null>): string {
  const input = parts.map((p) => String(p ?? '')).join('|');
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildEmptyCollectionMetadata(overrides: Partial<TelemetryCollectionMetadata> = {}): TelemetryCollectionMetadata {
  return {
    collectedAt: new Date().toISOString(),
    queryDurationMs: 0,
    freshnessStatus: 'empty',
    latestSampleAgeSec: null,
    cacheHit: false,
    deduplicated: false,
    cancelled: false,
    sampled: false,
    missingSignals: [],
    errors: [],
    ...overrides,
  };
}
