import {
  CorrelationLink,
  DependencyNodeKind,
  DetectedAnomaly,
  EvidenceRecord,
  LabelMappingConfig,
  LogsAnalysisResult,
  MetricsAnalysisResult,
  ServiceDependencyEdge,
  ServiceDependencyGraph,
  ServiceDependencyNode,
  TraceAnalysisResult,
  UnifiedIncidentTimelineEvent,
} from '../../types';
import { EvidenceRegistry } from './evidenceRegistry';
import { DEFAULT_LABEL_MAPPINGS, normalizeTelemetryLabels } from './labelNormalizer';

export interface CorrelateTelemetryInput {
  timeRange: { from: string; to: string };
  metricsResult?: MetricsAnalysisResult | null;
  logsResult?: LogsAnalysisResult | null;
  tracesResult?: TraceAnalysisResult | null;
  anomalies?: DetectedAnomaly[];
  panelContext?: Array<{
    panelTitle: string;
    datasourceUid?: string;
    serviceGuess?: string;
    summaryText: string;
  }>;
  labelMappings?: LabelMappingConfig;
}

export interface CorrelationEngineOutput {
  evidenceRecords: EvidenceRecord[];
  correlationLinks: CorrelationLink[];
  timelineEvents: UnifiedIncidentTimelineEvent[];
  dependencyGraph: ServiceDependencyGraph;
  registry: EvidenceRegistry;
}

function inferServiceFromText(text: string): string {
  const m = text.match(/\b([a-z0-9-]+-(?:service|api|worker|db|postgres|redis|kafka|gateway|proxy))\b/i);
  return m ? m[1].toLowerCase() : 'unknown-service';
}

function classifyDependencyKind(name: string): DependencyNodeKind {
  const lower = name.toLowerCase();
  if (/postgres|mysql|mariadb|mongo|redis|dynamo|sqlite|clickhouse|oracle|db/.test(lower)) {
    return 'database';
  }
  if (/kafka|rabbit|rmq|sqs|pubsub|nats|queue|broker/.test(lower)) {
    return 'queue';
  }
  if (/stripe|twilio|external|oauth|api\.|googleapis|amazonaws|thirdparty/.test(lower)) {
    return 'external_api';
  }
  if (/kube|node|ingress|nginx|envoy|disk|host/.test(lower)) {
    return 'infrastructure';
  }
  return 'service';
}

function parseTimestampMs(ts: string): number {
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildCorrelatedEvidence(input: CorrelateTelemetryInput): CorrelationEngineOutput {
  const registry = new EvidenceRegistry();
  const mapping = input.labelMappings ?? DEFAULT_LABEL_MAPPINGS;
  const nowIso = new Date().toISOString();

  // 1. Register Metric checks & panel observations
  if (input.metricsResult) {
    for (const chk of input.metricsResult.executedChecks) {
      if (chk.status === 'empty' && chk.latestValue == null) {
        continue;
      }
      const inferredSvc = inferServiceFromText(`${chk.label} ${chk.query}`);
      registry.add({
        signalType: 'metric',
        datasourceUid: input.metricsResult.datasourceUid,
        datasourceName: input.metricsResult.datasourceName,
        service: inferredSvc,
        resourceIdentity: chk.label,
        timestamp: nowIso,
        timeRange: input.timeRange,
        queryRef: chk.query,
        observedValue:
          chk.status === 'error'
            ? `Query error: ${chk.error ?? 'unknown'}`
            : chk.latestValue !== null && chk.latestValue !== undefined
              ? `${chk.latestValue}${chk.unit ? ` ${chk.unit}` : ''}`
              : 'No data',
        rawSummary: `[${chk.label}] status=${chk.status}${chk.latestValue != null ? `, latest=${chk.latestValue}` : ''}`,
        dimensions: { service: inferredSvc, resourceAttributes: {} },
        dataQuality: chk.status === 'ok' ? 'complete' : 'missing',
      });
    }
  }

  for (const panel of input.panelContext ?? []) {
    registry.add({
      signalType: 'metric',
      datasourceUid: panel.datasourceUid || 'dashboard-panel',
      service: panel.serviceGuess || inferServiceFromText(`${panel.panelTitle} ${panel.summaryText}`),
      resourceIdentity: panel.panelTitle,
      timestamp: nowIso,
      timeRange: input.timeRange,
      queryRef: `panel:${panel.panelTitle}`,
      observedValue: panel.summaryText.slice(0, 140),
      rawSummary: `${panel.panelTitle}: ${panel.summaryText}`,
      dataQuality: 'complete',
    });
  }

  // 2. Register Statistical Anomalies
  const fallbackMetricsDsUid = input.metricsResult?.datasourceUid || input.panelContext?.[0]?.datasourceUid;
  for (const anomaly of input.anomalies ?? []) {
    const svc = anomaly.affectedService || inferServiceFromText(anomaly.seriesName);
    registry.add({
      signalType: 'anomaly',
      datasourceUid: fallbackMetricsDsUid || 'correlation-engine',
      service: svc,
      resourceIdentity: anomaly.seriesName,
      timestamp: anomaly.startTime || anomaly.timestamp || nowIso,
      timeRange: input.timeRange,
      queryRef: anomaly.panelTitle || anomaly.seriesName,
      observedValue: anomaly.observedValue !== null ? String(anomaly.observedValue) : 'Missing',
      baselineValue: `mean ${anomaly.baselineMean} (±${anomaly.baselineStdDev})`,
      rawSummary: `${anomaly.type} on ${anomaly.seriesName}: ${anomaly.evidence}`,
      dimensions: { service: svc, resourceAttributes: {} },
      dataQuality: anomaly.type === 'missing_telemetry' ? 'missing' : 'complete',
    });
  }

  // 3. Register Log Clusters
  if (input.logsResult) {
    for (const cluster of input.logsResult.clusters.slice(0, 20)) {
      const dims = normalizeTelemetryLabels(cluster.labels, mapping);
      const svc = cluster.service || dims.service || inferServiceFromText(cluster.pattern);
      const corrIds = [
        ...(cluster.relatedTraceIds ?? []),
        ...(cluster.relatedRequestIds ?? []),
        ...(dims.traceId ? [dims.traceId] : []),
        ...(dims.requestId ? [dims.requestId] : []),
      ];
      registry.add({
        signalType: 'log',
        datasourceUid: input.logsResult.datasourceUid,
        datasourceName: input.logsResult.datasourceName,
        service: svc,
        resourceIdentity: cluster.podOrInstance || dims.pod || svc,
        timestamp: cluster.lastSeen || cluster.firstSeen || nowIso,
        timeRange: input.timeRange,
        queryRef: input.logsResult.queryUsed,
        observedValue: `${cluster.count} occurrences (${cluster.category})`,
        baselineValue:
          cluster.baselineCount !== undefined && cluster.baselineCount !== null
            ? `${cluster.baselineCount} baseline${cluster.changePercent !== null && cluster.changePercent !== undefined ? ` (${cluster.changePercent > 0 ? '+' : ''}${cluster.changePercent}%)` : ''}`
            : undefined,
        rawSummary: `${cluster.pattern} | Example: ${cluster.redactedExampleLine}`,
        correlationIds: corrIds,
        dimensions: {
          ...dims,
          service: svc,
          namespace: cluster.namespace || dims.namespace,
          pod: cluster.podOrInstance || dims.pod,
          httpStatusCode: cluster.httpStatus || dims.httpStatusCode,
          errorType: cluster.exceptionType || dims.errorType,
        },
        dataQuality: input.logsResult.sampledDisclosure ? 'sampled' : 'complete',
      });
    }
  }

  // 4. Register Trace Span Issues
  if (input.tracesResult) {
    for (const span of input.tracesResult.spanIssues.slice(0, 25)) {
      registry.add({
        signalType: 'trace',
        datasourceUid: input.tracesResult.datasourceUid,
        datasourceName: input.tracesResult.datasourceName,
        service: span.serviceName,
        resourceIdentity: `${span.serviceName}::${span.operationName}`,
        timestamp: nowIso,
        timeRange: input.timeRange,
        queryRef: `traceId=${span.traceId}`,
        observedValue: `${span.durationMs}ms status=${span.statusCode} (${span.category})`,
        rawSummary: `${span.serviceName} -> ${span.operationName} (${span.durationMs}ms, ${span.statusCode})${span.errorMessage ? `: ${span.errorMessage}` : ''}`,
        correlationIds: [span.traceId, span.spanId],
        dimensions: {
          service: span.serviceName,
          traceId: span.traceId,
          spanId: span.spanId,
          resourceAttributes: {},
        },
        dataQuality: 'complete',
      });
    }
  }

  // 5. Cross-Signal Correlation Engine
  const allRecords = registry.getAll();
  const correlationLinks: CorrelationLink[] = [];
  const existingPairs = new Set<string>();

  for (let i = 0; i < allRecords.length; i++) {
    const a = allRecords[i];
    for (let j = i + 1; j < allRecords.length; j++) {
      const b = allRecords[j];
      if (a.signalType === b.signalType) {
        continue;
      }

      const pairKey = `${a.id}:${b.id}`;
      if (existingPairs.has(pairKey)) {
        continue;
      }

      const sharedIds = a.correlationIds.filter((id) => b.correlationIds.includes(id));
      const samePod =
        Boolean(a.dimensions?.pod && b.dimensions?.pod) &&
        a.dimensions?.pod === b.dimensions?.pod;
      const sameService =
        a.service !== 'unknown-service' &&
        b.service !== 'unknown-service' &&
        a.service.toLowerCase() === b.service.toLowerCase();

      const tA = parseTimestampMs(a.timestamp);
      const tB = parseTimestampMs(b.timestamp);
      const timeDiffSec = tA > 0 && tB > 0 ? Math.abs(tA - tB) / 1000 : 0;
      const withinCloseWindow = timeDiffSec <= 300;

      if (sharedIds.length > 0) {
        existingPairs.add(pairKey);
        const cor = registry.add({
          signalType: 'correlation',
          datasourceUid: 'correlation-engine',
          service: sameService ? a.service : `${a.service} <-> ${b.service}`,
          resourceIdentity: sharedIds[0],
          timestamp: a.timestamp,
          timeRange: input.timeRange,
          queryRef: `shared-id:${sharedIds[0]}`,
          observedValue: `Direct Trace/Request ID match (${sharedIds[0]})`,
          rawSummary: `Exact correlation ID ${sharedIds[0]} links ${a.id} (${a.signalType}) and ${b.id} (${b.signalType}).`,
          correlationIds: sharedIds,
          dataQuality: 'complete',
        });
        correlationLinks.push({
          id: `link-${correlationLinks.length + 1}`,
          evidenceId: cor.id,
          sourceEvidenceId: a.id,
          targetEvidenceId: b.id,
          sourceSignal: a.signalType,
          targetSignal: b.signalType,
          strength: 'strong',
          relationshipType: 'direct_trace_id',
          isDirect: true,
          matchedDimensions: ['traceId/requestId', ...(sameService ? ['service'] : [])],
          reason: `Shared exact identifier (${sharedIds[0]}) across ${a.signalType} and ${b.signalType}.`,
          causalDisclaimer: 'Direct request linkage verified; direction of fault depends on span parent-child hierarchy.',
        });
      } else if (sameService && samePod && withinCloseWindow) {
        existingPairs.add(pairKey);
        const cor = registry.add({
          signalType: 'correlation',
          datasourceUid: 'correlation-engine',
          service: a.service,
          resourceIdentity: a.dimensions?.pod || a.service,
          timestamp: a.timestamp,
          timeRange: input.timeRange,
          queryRef: `pod:${a.dimensions?.pod}`,
          observedValue: `Service + Pod + Time match`,
          rawSummary: `${a.id} (${a.signalType}) and ${b.id} (${b.signalType}) occurred on pod ${a.dimensions?.pod} (${a.service}) within ${Math.round(timeDiffSec)}s.`,
          dataQuality: 'complete',
        });
        correlationLinks.push({
          id: `link-${correlationLinks.length + 1}`,
          evidenceId: cor.id,
          sourceEvidenceId: a.id,
          targetEvidenceId: b.id,
          sourceSignal: a.signalType,
          targetSignal: b.signalType,
          strength: 'strong',
          relationshipType: 'service_pod_window',
          isDirect: false,
          matchedDimensions: ['service', 'pod', 'time_window'],
          reason: `Matched service=${a.service}, pod=${a.dimensions?.pod} within ${Math.round(timeDiffSec)}s.`,
          causalDisclaimer: 'Strong contextual alignment on the same pod; confirm causal mechanism with logs/spans.',
        });
      } else if (sameService && withinCloseWindow) {
        existingPairs.add(pairKey);
        const cor = registry.add({
          signalType: 'correlation',
          datasourceUid: 'correlation-engine',
          service: a.service,
          resourceIdentity: a.service,
          timestamp: a.timestamp,
          timeRange: input.timeRange,
          queryRef: `service:${a.service}`,
          observedValue: `Service + Time match`,
          rawSummary: `${a.id} (${a.signalType}) and ${b.id} (${b.signalType}) both implicate service ${a.service} within the investigation window.`,
          dataQuality: 'complete',
        });
        correlationLinks.push({
          id: `link-${correlationLinks.length + 1}`,
          evidenceId: cor.id,
          sourceEvidenceId: a.id,
          targetEvidenceId: b.id,
          sourceSignal: a.signalType,
          targetSignal: b.signalType,
          strength: 'moderate',
          relationshipType: 'service_time_window',
          isDirect: false,
          matchedDimensions: ['service', 'time_window'],
          reason: `Matched service=${a.service} in investigation window.`,
          causalDisclaimer: 'Contextual correlation only; verify whether both reflect the same incident or independent failures.',
        });
      } else if (correlationLinks.length < 15 && withinCloseWindow && (a.signalType === 'anomaly' || b.signalType === 'anomaly')) {
        existingPairs.add(pairKey);
        const cor = registry.add({
          signalType: 'correlation',
          datasourceUid: 'correlation-engine',
          service: `${a.service} / ${b.service}`,
          resourceIdentity: 'time-window',
          timestamp: a.timestamp,
          timeRange: input.timeRange,
          queryRef: `window:${Math.round(timeDiffSec)}s`,
          observedValue: `Temporal overlap (${Math.round(timeDiffSec)}s apart)`,
          rawSummary: `Temporal overlap between ${a.id} (${a.service}) and ${b.id} (${b.service}); no shared service or trace ID.`,
          dataQuality: 'partial',
        });
        correlationLinks.push({
          id: `link-${correlationLinks.length + 1}`,
          evidenceId: cor.id,
          sourceEvidenceId: a.id,
          targetEvidenceId: b.id,
          sourceSignal: a.signalType,
          targetSignal: b.signalType,
          strength: 'weak',
          relationshipType: 'timestamp_only',
          isDirect: false,
          matchedDimensions: ['timestamp_only'],
          reason: `Occurred within ${Math.round(timeDiffSec)}s without matching service or trace identifiers.`,
          causalDisclaimer: 'Temporal overlap only — NOT evidence of causation.',
        });
      }
    }
  }

  // 6. Build Unified Incident Timeline from real timestamps
  const timelineEvents: UnifiedIncidentTimelineEvent[] = [];
  for (const record of allRecords) {
    if (record.signalType === 'correlation') {
      continue;
    }
    const severity =
      record.signalType === 'anomaly' || record.observedValue.toLowerCase().includes('error')
        ? 'high'
        : 'medium';
    timelineEvents.push({
      id: `evt-${record.id}`,
      timestamp: record.timestamp,
      signalType: record.signalType,
      title: `${record.signalType.toUpperCase()} · ${record.service} (${record.resourceIdentity})`,
      detail: record.sanitizedSummary,
      service: record.service,
      severity,
      evidenceId: record.id,
    });
  }
  timelineEvents.sort((a, b) => parseTimestampMs(a.timestamp) - parseTimestampMs(b.timestamp));

  // 7. Build Service Dependency & Failure Propagation Graph (observed traces + clearly tagged inferred cross-signal nodes)
  const nodeMap = new Map<string, ServiceDependencyNode>();
  const ensureNode = (serviceName: string, observed: boolean): ServiceDependencyNode => {
    const clean = serviceName.trim() || 'unknown-service';
    const existing = nodeMap.get(clean);
    if (existing) {
      if (observed) {
        existing.observed = true;
      }
      return existing;
    }
    const created: ServiceDependencyNode = {
      id: clean,
      label: clean,
      kind: classifyDependencyKind(clean),
      requestCount: 0,
      errorCount: 0,
      errorRatePercent: 0,
      p95LatencyMs: null,
      maxLatencyMs: null,
      suspectedOrigin: false,
      affectedUpstream: false,
      telemetryCoverage: [],
      evidenceIds: [],
      observed,
    };
    nodeMap.set(clean, created);
    return created;
  };

  const edges: ServiceDependencyEdge[] = [];
  if (input.tracesResult) {
    for (const stat of input.tracesResult.serviceStats ?? []) {
      const node = ensureNode(stat.serviceName, true);
      node.requestCount += stat.spanCount;
      node.errorCount += stat.errorCount;
      node.errorRatePercent =
        node.requestCount > 0 ? Number(((node.errorCount / node.requestCount) * 100).toFixed(1)) : 0;
      node.p95LatencyMs = stat.p95Ms;
      node.maxLatencyMs = stat.maxMs;
      if (!node.telemetryCoverage.includes('traces')) {
        node.telemetryCoverage.push('traces');
      }
    }

    for (const dep of input.tracesResult.serviceDependencies ?? []) {
      ensureNode(dep.parent, true);
      ensureNode(dep.child, true);
      edges.push({
        id: `edge-${edges.length + 1}`,
        source: dep.parent,
        target: dep.child,
        callCount: dep.callCount,
        errorCount: dep.errorCount,
        errorRatePercent: dep.callCount > 0 ? Number(((dep.errorCount / dep.callCount) * 100).toFixed(1)) : 0,
        p95LatencyMs: dep.p95Ms ?? null,
        observed: true,
        reason: 'Directly observed parent -> child span edge from Tempo trace data.',
      });
    }
  }

  // Attach metrics/log coverage & evidence references to nodes
  for (const record of allRecords) {
    if (record.signalType === 'correlation' || record.service === 'unknown-service') {
      continue;
    }
    const node = ensureNode(record.service, record.signalType === 'trace');
    if (!node.evidenceIds.includes(record.id)) {
      node.evidenceIds.push(record.id);
    }
    const covSignal: 'metrics' | 'logs' | 'traces' | null =
      record.signalType === 'metric' || record.signalType === 'anomaly'
        ? 'metrics'
        : record.signalType === 'log'
          ? 'logs'
          : record.signalType === 'trace'
            ? 'traces'
            : null;
    if (covSignal && !node.telemetryCoverage.includes(covSignal)) {
      node.telemetryCoverage.push(covSignal);
    }
  }

  // Mark suspected origin service (prioritizing originService from trace path)
  const originService =
    input.tracesResult?.originService ||
    Array.from(nodeMap.values())
      .filter((n) => n.errorCount > 0 || n.evidenceIds.some((id) => id.startsWith('LOG-') || id.startsWith('ANM-')))
      .sort((a, b) => b.errorRatePercent - a.errorRatePercent || b.evidenceIds.length - a.evidenceIds.length)[0]?.id;

  const propagationPath: string[] = [];
  if (originService && nodeMap.has(originService)) {
    const originNode = nodeMap.get(originService)!;
    originNode.suspectedOrigin = true;
    propagationPath.push(originService);
    for (const edge of edges) {
      if (edge.target === originService && nodeMap.has(edge.source)) {
        const up = nodeMap.get(edge.source)!;
        up.affectedUpstream = true;
        if (!propagationPath.includes(edge.source)) {
          propagationPath.unshift(edge.source);
        }
      }
    }
  }

  const nodes = Array.from(nodeMap.values());
  const observedCount = edges.filter((e) => e.observed).length + nodes.filter((n) => n.observed).length;
  const inferredCount = edges.filter((e) => !e.observed).length + nodes.filter((n) => !n.observed).length;

  return {
    evidenceRecords: allRecords,
    correlationLinks,
    timelineEvents: timelineEvents.slice(0, 120),
    dependencyGraph: {
      nodes,
      edges,
      suspectedOriginService: originService,
      propagationPath,
      inferredCount,
      observedCount,
    },
    registry,
  };
}

export function formatCorrelationSummaryForPrompt(output: CorrelationEngineOutput): string {
  const evidenceLines = output.evidenceRecords
    .filter((r) => r.signalType !== 'correlation')
    .slice(0, 35)
    .map(
      (r) =>
        `- [${r.id}] (${r.signalType.toUpperCase()} | svc=${r.service} | ${r.dataQuality}) ${r.observedValue} — ${r.sanitizedSummary.slice(0, 180)}`
    );

  const linkLines = output.correlationLinks
    .slice(0, 15)
    .map(
      (l) =>
        `- [${l.evidenceId}] strength=${l.strength} (${l.relationshipType}): ${l.sourceEvidenceId} <-> ${l.targetEvidenceId} — ${l.reason}`
    );

  return [
    '=== VERIFIED EVIDENCE REGISTRY (cite ONLY these exact IDs) ===',
    evidenceLines.length > 0 ? evidenceLines.join('\n') : 'No telemetry evidence records collected.',
    '',
    '=== CROSS-SIGNAL CORRELATIONS ===',
    linkLines.length > 0 ? linkLines.join('\n') : 'No cross-signal correlations established.',
  ].join('\n');
}
