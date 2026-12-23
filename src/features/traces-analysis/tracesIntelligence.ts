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
  data?: Array<{
    traceID?: string;
    spans?: Array<{
      traceID?: string;
      spanID?: string;
      operationName?: string;
      duration?: number;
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

  const healthyDurations: number[] = [];
  const affectedDurations: number[] = [];
  const allDurations: number[] = [];
  const criticalPathDurations: number[] = [];
  const spanIssues: TraceSpanIssue[] = [];
  const edgeMap = new Map<string, { parent: string; child: string; callCount: number; errorCount: number; durations: number[] }>();
  const serviceAgg = new Map<string, { durations: number[]; errorCount: number }>();

  let failedTracesCount = 0;
  let retrySpanCount = 0;
  let timeoutPropagationDetected = false;
  let clockSkewDetected = false;
  const rootServices = new Map<string, number>();
  const originServices = new Map<string, number>();

  const inspectMax = Math.min(traceIdsToInspect.length, Math.min(20, limit));
  for (const t of traceIdsToInspect.slice(0, inspectMax)) {
    try {
      const detail = await getBackendSrv().get<TempoTraceDetail>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/traces/${encodeURIComponent(t.traceID)}`
      );
      const analysis = analyzeTempoTraceDetail(t.traceID, detail, minDurationMs);
      const traceDur = t.durationMs ?? analysis.criticalPathDurationMs;
      allDurations.push(traceDur);
      criticalPathDurations.push(analysis.criticalPathDurationMs);

      if (analysis.hasFailure) {
        failedTracesCount++;
        affectedDurations.push(traceDur);
      } else {
        healthyDurations.push(traceDur);
      }

      if (analysis.rootServiceName) {
        rootServices.set(analysis.rootServiceName, (rootServices.get(analysis.rootServiceName) ?? 0) + 1);
      }
      if (analysis.originService) {
        originServices.set(analysis.originService, (originServices.get(analysis.originService) ?? 0) + 1);
      }
      retrySpanCount += analysis.retrySpanCount;
      timeoutPropagationDetected = timeoutPropagationDetected || analysis.timeoutPropagationDetected;
      clockSkewDetected = clockSkewDetected || analysis.clockSkewDetected;

      const filteredIssues = analysis.issues.filter((iss) => {
        if (operationFilter && !iss.operationName.toLowerCase().includes(operationFilter)) {
          return false;
        }
        if (statusFilter === 'errors_only') {
          return iss.category === 'failed_span' || iss.category === 'timeout_propagation' || iss.category === 'retry_storm';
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
        const edgeDur = analysis.edgeDurations?.[key] ?? [];
        if (cur) {
          cur.callCount += edge.callCount;
          cur.errorCount += edge.errorCount;
          cur.durations.push(...edgeDur);
        } else {
          edgeMap.set(key, { ...edge, durations: [...edgeDur] });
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

  const p95DurationMs = percentile(allDurations, 0.95);
  const maxDurationMs = allDurations.length > 0 ? Math.max(...allDurations) : null;
  const criticalPathDurationMs = percentile(criticalPathDurations, 0.95);

  const healthyMedian = percentile(healthyDurations, 0.5);
  const affectedMedian = percentile(affectedDurations, 0.5);
  const slowdownFactor =
    healthyMedian !== null && healthyMedian > 0 && affectedMedian !== null
      ? Number((affectedMedian / healthyMedian).toFixed(2))
      : null;

  const serviceDependencies = Array.from(edgeMap.values())
    .map((e) => ({
      parent: e.parent,
      child: e.child,
      callCount: e.callCount,
      errorCount: e.errorCount,
      p95Ms: percentile(e.durations, 0.95),
    }))
    .sort((a, b) => b.errorCount - a.errorCount || b.callCount - a.callCount);

  const serviceStats = Array.from(serviceAgg.entries())
    .map(([svcName, stats]) => {
      const p95Ms = percentile(stats.durations, 0.95) ?? 0;
      const maxMs = stats.durations.length > 0 ? Number(Math.max(...stats.durations).toFixed(2)) : 0;
      return {
        serviceName: svcName,
        spanCount: stats.durations.length,
        errorCount: stats.errorCount,
        p95Ms,
        maxMs,
      };
    })
    .sort((a, b) => b.errorCount - a.errorCount || b.p95Ms - a.p95Ms);

  const rootServiceName = Array.from(rootServices.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
  const originService = Array.from(originServices.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];

  const sortedIssues = spanIssues.sort((a, b) => b.durationMs - a.durationMs).slice(0, 50);
  const topBottleneck = sortedIssues[0];
  const upstreamServices = Array.from(
    new Set(serviceDependencies.filter((d) => d.child === originService).map((d) => d.parent))
  );

  const diagnosticAnswers: Array<{ question: string; answer: string }> = [
    {
      question: 'Which service received the original request?',
      answer: rootServiceName ?? 'Not identifiable (no root span returned)',
    },
    {
      question: 'Which service or dependency first exhibited abnormal behavior?',
      answer: originService ?? 'No definitive fault origin identified in sampled spans',
    },
    {
      question: 'Which span consumed the most critical-path time?',
      answer: topBottleneck
        ? `${topBottleneck.serviceName}::${topBottleneck.operationName} (${topBottleneck.durationMs}ms)`
        : 'None above threshold',
    },
    {
      question: 'Which dependency failed?',
      answer: (() => {
        const failedByChild = new Map<string, { errors: number; callers: Set<string> }>();
        for (const d of serviceDependencies) {
          if (d.errorCount <= 0) {
            continue;
          }
          const cur = failedByChild.get(d.child) ?? { errors: 0, callers: new Set<string>() };
          cur.errors += d.errorCount;
          cur.callers.add(d.parent);
          failedByChild.set(d.child, cur);
        }
        return (
          Array.from(failedByChild.entries())
            .sort((a, b) => b[1].errors - a[1].errors)
            .map(([child, info]) => `${child} (${info.errors} failed calls from ${Array.from(info.callers).join(', ')})`)
            .join('; ') || 'No failing child dependency spans observed'
        );
      })(),
    },
    {
      question: 'Which upstream services were affected?',
      answer: upstreamServices.length > 0 ? upstreamServices.join(', ') : 'None observed',
    },
    {
      question: 'Was failure caused by latency, errors, retries, or resource exhaustion?',
      answer: [
        failedTracesCount > 0 ? `${failedTracesCount} trace(s) errored` : null,
        timeoutPropagationDetected ? 'timeout propagation observed' : null,
        retrySpanCount > 0 ? `${retrySpanCount} retry bursts detected` : null,
        slowdownFactor ? `affected traces ${slowdownFactor}x slower than healthy baseline` : null,
      ]
        .filter(Boolean)
        .join('; ') || 'Latency without explicit span errors',
    },
    {
      question: 'Is the observed failure origin or downstream symptom?',
      answer:
        originService && rootServiceName && originService !== rootServiceName
          ? `Upstream failure on ${rootServiceName} appears to be a symptom propagating from ${originService}.`
          : originService
            ? `${originService} appears to be the fault origin.`
            : 'Insufficient trace depth to isolate origin vs symptom.',
    },
    {
      question: 'What supporting logs & metrics should be inspected?',
      answer: traceIdsToInspect.length > 0 ? `Correlate trace IDs (${traceIdsToInspect.slice(0, 3).map((t) => t.traceID).join(', ')}) in your log store (Loki / OpenSearch) and service RED metrics over ${from}..${to}.` : 'No trace IDs available.',
    },
  ];

  const correlatedSignals: string[] = [];
  if (failedTracesCount > 0) {
    correlatedSignals.push(`${failedTracesCount} inspected trace(s) contain error spans; correlate trace IDs with error logs (Loki / OpenSearch) over ${from}..${to}.`);
  }
  if (timeoutPropagationDetected) {
    correlatedSignals.push('Timeout propagation detected from child dependency spans to parent callers.');
  }
  if (retrySpanCount > 0) {
    correlatedSignals.push(`Detected ${retrySpanCount} repeated sibling retry calls amplifying downstream latency.`);
  }
  if (clockSkewDetected) {
    correlatedSignals.push('Clock skew detected between parent and child span start timestamps; critical-path order verified by span hierarchy.');
  }
  if (spanIssues.some((s) => s.category === 'db_bottleneck')) {
    correlatedSignals.push('Database span latency exceeded threshold; correlate with DB connection pool and lock metrics.');
  }

  return {
    datasourceUid,
    datasourceName,
    tracesAnalyzed: traceIdsToInspect.length,
    failedTracesCount,
    p95DurationMs,
    maxDurationMs,
    criticalPathDurationMs,
    rootServiceName,
    originService,
    retrySpanCount,
    timeoutPropagationDetected,
    clockSkewDetected,
    baselineComparison: {
      healthyTraceCount: healthyDurations.length,
      healthyMedianDurationMs: healthyMedian,
      affectedMedianDurationMs: affectedMedian,
      slowdownFactor,
    },
    traceIds: traceIdsToInspect.slice(0, 20).map((t) => t.traceID),
    diagnosticAnswers,
    serviceDependencies,
    serviceStats,
    spanIssues: sortedIssues,
    correlatedSignals,
  };
}

interface NormalizedSpan {
  spanId: string;
  parentSpanId: string;
  serviceName: string;
  opName: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  isError: boolean;
  statusCode: string;
  errorMessage?: string;
  isDb: boolean;
  isExternal: boolean;
}

function mergeTimeIntervalsMs(spans: NormalizedSpan[]): number {
  const valid = spans
    .filter((s) => s.startMs > 0 && s.endMs >= s.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (valid.length === 0) {
    return spans.length > 0 ? Math.max(...spans.map((s) => s.durationMs)) : 0;
  }
  let mergedMs = 0;
  let curStart = valid[0].startMs;
  let curEnd = valid[0].endMs;
  for (let i = 1; i < valid.length; i++) {
    if (valid[i].startMs <= curEnd) {
      curEnd = Math.max(curEnd, valid[i].endMs);
    } else {
      mergedMs += curEnd - curStart;
      curStart = valid[i].startMs;
      curEnd = valid[i].endMs;
    }
  }
  mergedMs += curEnd - curStart;
  return Number(mergedMs.toFixed(2));
}

export function analyzeTempoTraceDetail(
  traceId: string,
  detail: TempoTraceDetail,
  minSlowMs = 500
): {
  hasFailure: boolean;
  criticalPathDurationMs: number;
  rootServiceName?: string;
  originService?: string;
  retrySpanCount: number;
  timeoutPropagationDetected: boolean;
  clockSkewDetected: boolean;
  issues: TraceSpanIssue[];
  edges: Array<{ parent: string; child: string; callCount: number; errorCount: number }>;
  edgeDurations: Record<string, number[]>;
  serviceMetrics: Array<{ serviceName: string; durations: number[]; errorCount: number }>;
} {
  const spanMap = new Map<string, NormalizedSpan>();
  const flatSpans: NormalizedSpan[] = [];

  const resourceContainers = detail.batches ?? detail.resourceSpans ?? [];
  for (const batch of resourceContainers) {
    const svcAttr = batch.resource?.attributes?.find((a) => a.key === 'service.name');
    const serviceName = svcAttr?.value?.stringValue || 'unknown-service';

    for (const ss of batch.scopeSpans ?? []) {
      for (const sp of ss.spans ?? []) {
        const spanId = sp.spanId || '';
        const startNs = Number(sp.startTimeUnixNano || 0);
        const endNs = Number(sp.endTimeUnixNano || 0);
        const startMs = startNs > 0 ? startNs / 1e6 : 0;
        const endMs = endNs > startNs ? endNs / 1e6 : startMs;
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

        const isDb = attrs.some((a) => a.key === 'db.system' || a.key === 'db.system.name' || a.key === 'db.statement' || a.key === 'db.query.text');
        const isExternal = attrs.some((a) => a.key === 'http.url' || a.key === 'url.full' || a.key === 'rpc.service' || a.key === 'peer.service' || a.key === 'server.address');

        const norm: NormalizedSpan = {
          spanId,
          parentSpanId: sp.parentSpanId || '',
          serviceName,
          opName: sp.name || 'unnamed-span',
          startMs,
          endMs,
          durationMs,
          isError,
          statusCode: isError ? 'ERROR' : 'OK',
          errorMessage: sp.status?.message,
          isDb,
          isExternal,
        };
        if (spanId) {
          spanMap.set(spanId, norm);
        }
        flatSpans.push(norm);
      }
    }
  }

  if (flatSpans.length === 0 && Array.isArray(detail.data)) {
    for (const jTrace of detail.data) {
      const processes = jTrace.processes ?? {};
      for (const jSpan of jTrace.spans ?? []) {
        const spanId = jSpan.spanID || '';
        const parentRef = jSpan.references?.find((r) => r.refType === 'CHILD_OF');
        const serviceName = (jSpan.processID && processes[jSpan.processID]?.serviceName) || 'unknown-service';
        const durationMs = Number(((jSpan.duration ?? 0) / 1000).toFixed(2));
        const startMs = jSpan.startTime ? jSpan.startTime / 1000 : 0;
        const endMs = startMs + durationMs;
        const tags = jSpan.tags ?? [];
        const isError = tags.some((t) => t.key === 'error' && Boolean(t.value));
        const isDb = tags.some((t) => t.key === 'db.system' || t.key === 'db.statement' || t.key === 'db.type');
        const isExternal = tags.some((t) => t.key === 'http.url' || t.key === 'peer.service');

        const norm: NormalizedSpan = {
          spanId,
          parentSpanId: parentRef?.spanID || '',
          serviceName,
          opName: jSpan.operationName || 'unnamed-span',
          startMs,
          endMs,
          durationMs,
          isError,
          statusCode: isError ? 'ERROR' : 'OK',
          isDb,
          isExternal,
        };
        if (spanId) {
          spanMap.set(spanId, norm);
        }
        flatSpans.push(norm);
      }
    }
  }

  let hasFailure = false;
  let retrySpanCount = 0;
  let timeoutPropagationDetected = false;
  let clockSkewDetected = false;
  const issues: TraceSpanIssue[] = [];
  const edgeCounter = new Map<string, { parent: string; child: string; callCount: number; errorCount: number; durations: number[] }>();
  const serviceAgg = new Map<string, { durations: number[]; errorCount: number }>();

  // Detect retry bursts: >= 2 sibling spans under same parent+service+normalizedOp or explicit attempt/retry naming
  const siblingRetryCounts = new Map<string, number>();
  for (const s of flatSpans) {
    if (s.parentSpanId) {
      const normOp = s.opName.replace(/\s*\(attempt\s*\d+\)|\s*#\d+|\s*retry\s*\d*/gi, '').trim().toLowerCase();
      const k = `${s.parentSpanId}::${s.serviceName}::${normOp}`;
      siblingRetryCounts.set(k, (siblingRetryCounts.get(k) ?? 0) + 1);
    }
  }

  // Track which failing spans have failing child spans (so leaf failing spans are fault origin candidates)
  const parentsWithFailingChild = new Set<string>();
  for (const s of flatSpans) {
    if (s.isError && s.parentSpanId) {
      parentsWithFailingChild.add(s.parentSpanId);
    }
  }

  const rootSpan = flatSpans.find((s) => !s.parentSpanId) ?? [...flatSpans].sort((a, b) => a.startMs - b.startMs)[0];
  let originCandidate: NormalizedSpan | undefined;

  for (const s of flatSpans) {
    const svcStat = serviceAgg.get(s.serviceName) ?? { durations: [], errorCount: 0 };
    svcStat.durations.push(s.durationMs);
    if (s.isError) {
      svcStat.errorCount += 1;
      hasFailure = true;
    }
    serviceAgg.set(s.serviceName, svcStat);

    const parent = s.parentSpanId ? spanMap.get(s.parentSpanId) : undefined;
    if (parent) {
      if (parent.startMs > 0 && s.startMs > 0 && s.startMs < parent.startMs - 1) {
        clockSkewDetected = true;
      }
      if (parent.isError && s.isError && /timeout|deadline exceeded/i.test(`${s.errorMessage ?? ''} ${parent.errorMessage ?? ''}`)) {
        timeoutPropagationDetected = true;
      }
      if (parent.serviceName !== s.serviceName) {
        const key = `${parent.serviceName}->${s.serviceName}`;
        const cur = edgeCounter.get(key) ?? { parent: parent.serviceName, child: s.serviceName, callCount: 0, errorCount: 0, durations: [] };
        cur.callCount += 1;
        cur.durations.push(s.durationMs);
        if (s.isError) {
          cur.errorCount += 1;
        }
        edgeCounter.set(key, cur);
      }
    }

    const normOp = s.opName.replace(/\s*\(attempt\s*\d+\)|\s*#\d+|\s*retry\s*\d*/gi, '').trim().toLowerCase();
    const retryKey = s.parentSpanId ? `${s.parentSpanId}::${s.serviceName}::${normOp}` : '';
    const isRetrySuspected =
      Boolean(retryKey && (siblingRetryCounts.get(retryKey) ?? 0) >= 2) ||
      /\battempt\s*[2-9]\b|\bretry\b/i.test(s.opName);
    if (isRetrySuspected) {
      retrySpanCount += 1;
    }

    const isOriginCandidate = s.isError && !parentsWithFailingChild.has(s.spanId);
    if (isOriginCandidate && (!originCandidate || s.durationMs > originCandidate.durationMs)) {
      originCandidate = s;
    }

    if (s.isError || s.durationMs >= minSlowMs || isRetrySuspected) {
      const category: TraceSpanIssue['category'] =
        parent?.isError && s.isError && /timeout|deadline/i.test(`${s.errorMessage ?? ''} ${parent.errorMessage ?? ''}`)
          ? 'timeout_propagation'
          : isRetrySuspected
            ? 'retry_storm'
            : s.isError
              ? 'failed_span'
              : s.isDb
                ? 'db_bottleneck'
                : s.isExternal
                  ? 'external_api_delay'
                  : 'slow_span';

      issues.push({
        traceId,
        spanId: s.spanId,
        parentSpanId: s.parentSpanId || undefined,
        serviceName: s.serviceName,
        operationName: s.opName,
        durationMs: s.durationMs,
        statusCode: s.statusCode,
        errorMessage: s.errorMessage,
        isRetrySuspected,
        isOriginCandidate,
        category,
      });
    }
  }

  return {
    hasFailure,
    criticalPathDurationMs: mergeTimeIntervalsMs(flatSpans),
    rootServiceName: rootSpan?.serviceName,
    originService: originCandidate?.serviceName ?? issues.find((i) => i.category === 'db_bottleneck' || i.category === 'failed_span')?.serviceName,
    retrySpanCount,
    timeoutPropagationDetected,
    clockSkewDetected,
    issues,
    edges: Array.from(edgeCounter.values()).map(({ parent, child, callCount, errorCount }) => ({
      parent,
      child,
      callCount,
      errorCount,
    })),
    edgeDurations: Object.fromEntries(Array.from(edgeCounter.entries()).map(([k, v]) => [k, v.durations])),
    serviceMetrics: Array.from(serviceAgg.entries()).map(([serviceName, val]) => ({
      serviceName,
      durations: val.durations,
      errorCount: val.errorCount,
    })),
  };
}

function percentile(values: number[], pct: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * pct));
  return Number(sorted[idx].toFixed(2));
}
