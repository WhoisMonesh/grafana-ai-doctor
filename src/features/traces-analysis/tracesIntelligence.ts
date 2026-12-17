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

interface TempoTraceDetail {
  batches?: Array<{
    resource?: { attributes?: Array<{ key: string; value?: { stringValue?: string } }> };
    scopeSpans?: Array<{
      spans?: Array<{
        traceId?: string;
        spanId?: string;
        parentSpanId?: string;
        name?: string;
        startTimeUnixNano?: string;
        endTimeUnixNano?: string;
        status?: { code?: number | string; message?: string };
        attributes?: Array<{ key: string; value?: { stringValue?: string; intValue?: string } }>;
      }>;
    }>;
  }>;
}

export async function runTracesIntelligence(
  datasourceUid: string,
  datasourceName: string,
  serviceFilter = '',
  minDurationMs = 500,
  from = 'now-1h',
  to = 'now'
): Promise<TraceAnalysisResult> {
  const { fromMs, toMs } = resolveTimeRangeMs(from, to);
  const params = new URLSearchParams({
    start: String(Math.floor(fromMs / 1000)),
    end: String(Math.floor(toMs / 1000)),
    limit: '20',
  });
  if (serviceFilter.trim()) {
    params.set('q', `{resource.service.name="${serviceFilter.trim()}"}`);
  }

  const searchResp = await getBackendSrv().get<TempoSearchResponse>(
    `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/search?${params.toString()}`
  );

  const traces = searchResp?.traces ?? [];
  const durations: number[] = [];
  const spanIssues: TraceSpanIssue[] = [];
  const edgeMap = new Map<string, { parent: string; child: string; callCount: number; errorCount: number }>();
  let failedTracesCount = 0;

  // Inspect up to top 8 traces in detail to bound proxy latency
  for (const t of traces.slice(0, 8)) {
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
      spanIssues.push(...analysis.issues);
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
    } catch {
      // Skip individual trace fetch failures gracefully
    }
  }

  const sortedDurations = [...durations].sort((a, b) => a - b);
  const p95DurationMs =
    sortedDurations.length > 0 ? sortedDurations[Math.min(sortedDurations.length - 1, Math.floor(sortedDurations.length * 0.95))] : null;
  const maxDurationMs = sortedDurations.length > 0 ? sortedDurations[sortedDurations.length - 1] : null;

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
    tracesAnalyzed: traces.length,
    failedTracesCount,
    p95DurationMs,
    maxDurationMs,
    serviceDependencies: Array.from(edgeMap.values()).sort((a, b) => b.callCount - a.callCount),
    spanIssues: spanIssues.sort((a, b) => b.durationMs - a.durationMs).slice(0, 30),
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

  for (const batch of detail.batches ?? []) {
    const svcAttr = batch.resource?.attributes?.find((a) => a.key === 'service.name');
    const serviceName = svcAttr?.value?.stringValue || 'unknown-service';

    for (const ss of batch.scopeSpans ?? []) {
      for (const sp of ss.spans ?? []) {
        const spanId = sp.spanId || '';
        const startNs = Number(sp.startTimeUnixNano || 0);
        const endNs = Number(sp.endTimeUnixNano || 0);
        const durationMs = endNs > startNs ? Number(((endNs - startNs) / 1e6).toFixed(2)) : 0;

        const statusCodeRaw = sp.status?.code;
        const isError =
          statusCodeRaw === 2 ||
          String(statusCodeRaw).toUpperCase().includes('ERROR');

        const attrs = sp.attributes ?? [];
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

  let hasFailure = false;
  const issues: TraceSpanIssue[] = [];
  const edgeCounter = new Map<string, { parent: string; child: string; callCount: number; errorCount: number }>();

  for (const s of flatSpans) {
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
  };
}
