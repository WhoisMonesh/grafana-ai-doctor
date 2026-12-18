import { getBackendSrv } from '@grafana/runtime';
import { TraceAnalysisResult, TraceSpanIssue } from '../../types';
import { resolveTimeRangeMs } from '../../services/datasource/datasourceService';

interface TempoSearchResponse {
  traces?: Array<{
    traceID: string;
    rootServiceName?: string;
    rootTraceName?: string;
    durationMs?: number;
    startTimeUnixNano?: string;
  }>;
}

interface TempoSpanLike {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  status?: { code?: number | string; message?: string };
  attributes?: Array<{ key: string; value?: { stringValue?: string; intValue?: string } }>;
}

interface TempoTraceDetail {
  batches?: Array<{
    resource?: { attributes?: Array<{ key: string; value?: { stringValue?: string } }> };
    scopeSpans?: Array<{ spans?: TempoSpanLike[] }>;
  }>;
  resourceSpans?: Array<{
    resource?: { attributes?: Array<{ key: string; value?: { stringValue?: string } }> };
    scopeSpans?: Array<{ spans?: TempoSpanLike[] }>;
  }>;
  // Jaeger trace JSON support
  data?: Array<{
    traceID?: string;
    spans?: Array<{
      traceID?: string;
      spanID?: string;
      operationName?: string;
      duration?: number; // microseconds
      startTime?: number;
      processID?: string;
      references?: Array<{ refType?: string; spanID?: string }>;
      tags?: Array<{ key: string; value?: unknown }>;
    }>;
    processes?: Record<string, { serviceName?: string }>;
  }>;
}

export type TraceStatusFilter = 'all' | 'errors_only' | 'slow_only' | 'db_only' | 'external_only';

export interface RunTracesOptions {
  operationFilter?: string;
  statusFilter?: TraceStatusFilter;
  maxDurationMs?: number;
  limit?: number;
  traceId?: string;
  customQuery?: string;
  datasourceType?: string;
}

export async function discoverTraceServices(datasourceUid: string, datasourceType = 'tempo'): Promise<string[]> {
  const dsTypeLower = datasourceType.toLowerCase();
  if (dsTypeLower.includes('jaeger')) {
    try {
      const resp = await getBackendSrv().get<{ data?: string[] }>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/services`
      );
      return (resp?.data ?? []).slice(0, 100);
    } catch {
      return [];
    }
  }

  for (const endpoint of [
    `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v2/search/tag/resource.service.name/values`,
    `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/search/tag/service.name/values`,
  ]) {
    try {
      const resp = await getBackendSrv().get<{ tagValues?: Array<{ value?: string } | string> }>(endpoint);
      const values = (resp?.tagValues ?? [])
        .map((v) => (typeof v === 'string' ? v : v?.value || ''))
        .filter(Boolean);
      if (values.length > 0) {
        return Array.from(new Set(values)).slice(0, 100);
      }
    } catch {
      // Try next endpoint
    }
  }
  return [];
}

export async function runTracesIntelligence(
  datasourceUid: string,
  datasourceName: string,
  serviceFilter = '',
  minDurationMs = 500,
  from = 'now-1h',
  to = 'now',
  options: RunTracesOptions = {}
): Promise<TraceAnalysisResult> {
  const { fromMs, toMs } = resolveTimeRangeMs(from, to);
  const limit = Math.max(5, Math.min(100, options.limit ?? 25));
  const statusFilter = options.statusFilter ?? 'all';
  const operationFilter = (options.operationFilter || '').trim().toLowerCase();
  const maxFilterMs = options.maxDurationMs && options.maxDurationMs > 0 ? options.maxDurationMs : undefined;
  const dsType = (options.datasourceType || 'tempo').toLowerCase();

  let traceIdsToInspect: Array<{ traceID: string; durationMs?: number }> = [];

  if (options.traceId?.trim()) {
    traceIdsToInspect = [{ traceID: options.traceId.trim() }];
  } else if (dsType.includes('jaeger')) {
    const jParams = new URLSearchParams({
      start: String(fromMs * 1000),
      end: String(toMs * 1000),
      limit: String(limit),
    });
    if (serviceFilter.trim()) {
      jParams.set('service', serviceFilter.trim());
    }
    if (operationFilter) {
      jParams.set('operation', options.operationFilter!.trim());
    }
    if (minDurationMs > 0) {
      jParams.set('minDuration', `${minDurationMs}ms`);
    }
    const jResp = await getBackendSrv().get<{ data?: Array<{ traceID: string }> }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/traces?${jParams.toString()}`
    );
    traceIdsToInspect = (jResp?.data ?? []).map((t) => ({ traceID: t.traceID }));
  } else {
    const params = new URLSearchParams({
      start: String(Math.floor(fromMs / 1000)),
      end: String(Math.floor(toMs / 1000)),
      limit: String(limit),
    });

    if (options.customQuery?.trim()) {
      params.set('q', options.customQuery.trim());
    } else {
      const clauses: string[] = [];
      if (serviceFilter.trim()) {
        clauses.push(`resource.service.name="${serviceFilter.trim()}"`);
      }
      if (options.operationFilter?.trim()) {
        clauses.push(`name="${options.operationFilter.trim()}"`);
      }
      if (statusFilter === 'errors_only') {
        clauses.push('status=error');
      }
      if (clauses.length > 0) {
        params.set('q', `{${clauses.join(' && ')}}`);
      }
      if (minDurationMs > 0 && statusFilter !== 'errors_only') {
        params.set('minDuration', `${minDurationMs}ms`);
      }
      if (maxFilterMs) {
        params.set('maxDuration', `${maxFilterMs}ms`);
      }
    }

    let searchResp: TempoSearchResponse | null = null;
    try {
      searchResp = await getBackendSrv().get<TempoSearchResponse>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/search?${params.toString()}`
      );
    } catch {
      // Fallback for older Tempo versions without TraceQL `q` parameter support
      const legacyParams = new URLSearchParams({
        start: String(Math.floor(fromMs / 1000)),
        end: String(Math.floor(toMs / 1000)),
        limit: String(limit),
      });
      if (serviceFilter.trim()) {
        legacyParams.set('tags', `service.name=${serviceFilter.trim()}`);
      }
      if (minDurationMs > 0) {
        legacyParams.set('minDuration', `${minDurationMs}ms`);
      }
      searchResp = await getBackendSrv().get<TempoSearchResponse>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/search?${legacyParams.toString()}`
      );
    }

    traceIdsToInspect = (searchResp?.traces ?? []).map((t) => ({
      traceID: t.traceID,
      durationMs: t.durationMs,
    }));
  }

  const durations: number[] = [];
  const spanIssues: TraceSpanIssue[] = [];
  const edgeMap = new Map<string, { parent: string; child: string; callCount: number; errorCount: number }>();
  const serviceAgg = new Map<string, { durations: number[]; errorCount: number }>();
  let failedTracesCount = 0;

  const inspectMax = Math.min(traceIdsToInspect.length, Math.min(20, limit));
  for (const t of traceIdsToInspect.slice(0, inspectMax)) {
    if (typeof t.durationMs === 'number') {
      durations.push(t.durationMs);
    }

    try {
      const detail = await getBackendSrv().get<TempoTraceDetail>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/traces/${encodeURIComponent(t.traceID)}`
      );
      const analysis = analyzeTempoTraceDetail(t.traceID, detail, minDurationMs);
      if (analysis.hasFailure) {
        failedTracesCount++;
      }

      const filteredIssues = analysis.issues.filter((iss) => {
        if (operationFilter && !iss.operationName.toLowerCase().includes(operationFilter)) {
          return false;
        }
        if (statusFilter === 'errors_only') {
          return iss.category === 'failed_span';
        }
        if (statusFilter === 'slow_only') {
          return iss.durationMs >= minDurationMs;
        }
        if (statusFilter === 'db_only') {
          return iss.category === 'db_bottleneck';
        }
        if (statusFilter === 'external_only') {
          return iss.category === 'external_api_delay';
        }
        return true;
      });

      spanIssues.push(...filteredIssues);

      for (const edge of analysis.edges) {
        const key = `${edge.parent}->${edge.child}`;
        const cur = edgeMap.get(key);
        if (cur) {
          cur.callCount += edge.callCount;
          cur.errorCount += edge.errorCount;
        } else {
          edgeMap.set(key, { ...edge });
        }
      }

      for (const sv of analysis.serviceMetrics) {
        const cur = serviceAgg.get(sv.serviceName) ?? { durations: [], errorCount: 0 };
        cur.durations.push(...sv.durations);
        cur.errorCount += sv.errorCount;
        serviceAgg.set(sv.serviceName, cur);
      }
    } catch {
      // Skip individual trace fetch failures gracefully
    }
  }

  const sortedDurations = [...durations].sort((a, b) => a - b);
  const p95DurationMs =
    sortedDurations.length > 0 ? sortedDurations[Math.min(sortedDurations.length - 1, Math.floor(sortedDurations.length * 0.95))] : null;
  const maxDurationMs = sortedDurations.length > 0 ? sortedDurations[sortedDurations.length - 1] : null;

  const serviceStats = Array.from(serviceAgg.entries())
    .map(([svcName, stats]) => {
      const sorted = [...stats.durations].sort((a, b) => a - b);
      const p95Ms = sorted.length > 0 ? Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2)) : 0;
      const maxMs = sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0;
      return {
        serviceName: svcName,
        spanCount: stats.durations.length,
        errorCount: stats.errorCount,
        p95Ms,
        maxMs,
      };
    })
    .sort((a, b) => b.errorCount - a.errorCount || b.p95Ms - a.p95Ms);

  const correlatedSignals: string[] = [];
  if (failedTracesCount > 0) {
    correlatedSignals.push(`${failedTracesCount} inspected trace(s) contain error spans; inspect matching Loki error logs over ${from}..${to}.`);
  }
  if (spanIssues.some((s) => s.category === 'db_bottleneck')) {
    correlatedSignals.push('Database span latency exceeded threshold; correlate with DB connection pool and lock metrics.');
  }
  if (spanIssues.some((s) => s.category === 'external_api_delay')) {
    correlatedSignals.push('External HTTP/RPC dependency latency detected; correlate with upstream availability metrics.');
  }

  return {
    datasourceUid,
    datasourceName,
    tracesAnalyzed: traceIdsToInspect.length,
    failedTracesCount,
    p95DurationMs,
    maxDurationMs,
    serviceDependencies: Array.from(edgeMap.values()).sort((a, b) => b.callCount - a.callCount),
    serviceStats,
    spanIssues: spanIssues.sort((a, b) => b.durationMs - a.durationMs).slice(0, 50),
    correlatedSignals,
  };
}

export function analyzeTempoTraceDetail(
  traceId: string,
  detail: TempoTraceDetail,
  minSlowMs = 500
): {
  hasFailure: boolean;
  issues: TraceSpanIssue[];
  edges: Array<{ parent: string; child: string; callCount: number; errorCount: number }>;
  serviceMetrics: Array<{ serviceName: string; durations: number[]; errorCount: number }>;
} {
  const spanServiceMap = new Map<string, string>();
  const flatSpans: Array<{
    spanId: string;
    parentSpanId: string;
    serviceName: string;
    opName: string;
    durationMs: number;
    isError: boolean;
    statusCode: string;
    errorMessage?: string;
    isDb: boolean;
    isExternal: boolean;
  }> = [];

  const resourceContainers = detail.batches ?? detail.resourceSpans ?? [];
  for (const batch of resourceContainers) {
    const svcAttr = batch.resource?.attributes?.find((a) => a.key === 'service.name');
    const serviceName = svcAttr?.value?.stringValue || 'unknown-service';

    for (const ss of batch.scopeSpans ?? []) {
      for (const sp of ss.spans ?? []) {
        const spanId = sp.spanId || '';
        const startNs = Number(sp.startTimeUnixNano || 0);
        const endNs = Number(sp.endTimeUnixNano || 0);
        const durationMs = endNs > startNs ? Number(((endNs - startNs) / 1e6).toFixed(2)) : 0;

        const statusCodeRaw = sp.status?.code;
        const attrs = sp.attributes ?? [];
        const hasErrorTag = attrs.some((a) => a.key === 'error' && String(a.value?.stringValue || '') === 'true');
        const httpStatusAttr = attrs.find((a) => a.key === 'http.status_code' || a.key === 'http.response.status_code');
        const httpStatus = Number(httpStatusAttr?.value?.intValue || httpStatusAttr?.value?.stringValue || 0);
        const isError =
          statusCodeRaw === 2 ||
          String(statusCodeRaw).toUpperCase().includes('ERROR') ||
          hasErrorTag ||
          httpStatus >= 500;

        const isDb = attrs.some((a) => a.key === 'db.system' || a.key === 'db.statement');
        const isExternal = attrs.some((a) => a.key === 'http.url' || a.key === 'rpc.service' || a.key === 'peer.service');

        if (spanId) {
          spanServiceMap.set(spanId, serviceName);
        }
        flatSpans.push({
          spanId,
          parentSpanId: sp.parentSpanId || '',
          serviceName,
          opName: sp.name || 'unnamed-span',
          durationMs,
          isError,
          statusCode: isError ? 'ERROR' : 'OK',
          errorMessage: sp.status?.message,
          isDb,
          isExternal,
        });
      }
    }
  }

  // Jaeger format support
  if (flatSpans.length === 0 && Array.isArray(detail.data)) {
    for (const jTrace of detail.data) {
      const processes = jTrace.processes ?? {};
      for (const jSpan of jTrace.spans ?? []) {
        const spanId = jSpan.spanID || '';
        const parentRef = jSpan.references?.find((r) => r.refType === 'CHILD_OF');
        const serviceName = (jSpan.processID && processes[jSpan.processID]?.serviceName) || 'unknown-service';
        const durationMs = Number(((jSpan.duration ?? 0) / 1000).toFixed(2));
        const tags = jSpan.tags ?? [];
        const isError = tags.some((t) => t.key === 'error' && Boolean(t.value));
        const isDb = tags.some((t) => t.key === 'db.system' || t.key === 'db.statement' || t.key === 'db.type');
        const isExternal = tags.some((t) => t.key === 'http.url' || t.key === 'peer.service');

        if (spanId) {
          spanServiceMap.set(spanId, serviceName);
        }
        flatSpans.push({
          spanId,
          parentSpanId: parentRef?.spanID || '',
          serviceName,
          opName: jSpan.operationName || 'unnamed-span',
          durationMs,
          isError,
          statusCode: isError ? 'ERROR' : 'OK',
          isDb,
          isExternal,
        });
      }
    }
  }

  let hasFailure = false;
  const issues: TraceSpanIssue[] = [];
  const edgeCounter = new Map<string, { parent: string; child: string; callCount: number; errorCount: number }>();
  const serviceAgg = new Map<string, { durations: number[]; errorCount: number }>();

  for (const s of flatSpans) {
    const svcStat = serviceAgg.get(s.serviceName) ?? { durations: [], errorCount: 0 };
    svcStat.durations.push(s.durationMs);
    if (s.isError) {
      svcStat.errorCount += 1;
    }
    serviceAgg.set(s.serviceName, svcStat);

    if (s.parentSpanId && spanServiceMap.has(s.parentSpanId)) {
      const parentSvc = spanServiceMap.get(s.parentSpanId)!;
      if (parentSvc !== s.serviceName) {
        const key = `${parentSvc}->${s.serviceName}`;
        const cur = edgeCounter.get(key) ?? { parent: parentSvc, child: s.serviceName, callCount: 0, errorCount: 0 };
        cur.callCount += 1;
        if (s.isError) {
          cur.errorCount += 1;
        }
        edgeCounter.set(key, cur);
      }
    }

    if (s.isError) {
      hasFailure = true;
    }

    if (s.isError || s.durationMs >= minSlowMs) {
      issues.push({
        traceId,
        spanId: s.spanId,
        serviceName: s.serviceName,
        operationName: s.opName,
        durationMs: s.durationMs,
        statusCode: s.statusCode,
        errorMessage: s.errorMessage,
        category: s.isError
          ? 'failed_span'
          : s.isDb
            ? 'db_bottleneck'
            : s.isExternal
              ? 'external_api_delay'
              : 'slow_span',
      });
    }
  }

  return {
    hasFailure,
    issues,
    edges: Array.from(edgeCounter.values()),
    serviceMetrics: Array.from(serviceAgg.entries()).map(([serviceName, val]) => ({
      serviceName,
      durations: val.durations,
      errorCount: val.errorCount,
    })),
  };
}
