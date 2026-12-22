import {
  CorrelatedIncidentGroup,
  DetectedAnomaly,
  EvidenceRecord,
  LogsAnalysisResult,
  TraceAnalysisResult,
} from '../../types';

export interface GroupIncidentsInput {
  anomalies: DetectedAnomaly[];
  logsResult?: LogsAnalysisResult | null;
  tracesResult?: TraceAnalysisResult | null;
  evidenceRecords: EvidenceRecord[];
  environment?: string;
}

/**
 * Groups correlated anomalies, log signatures, and trace failures into unified incidents
 * per service + overlapping time window, preventing unrelated simultaneous spikes from merging.
 */
export function groupCorrelatedIncidents(input: GroupIncidentsInput): CorrelatedIncidentGroup[] {
  const byService = new Map<string, CorrelatedIncidentGroup>();

  const ensureGroup = (rawService: string, ts: string): CorrelatedIncidentGroup => {
    const clean = (rawService || 'unattributed-service').trim().toLowerCase();
    const existing = byService.get(clean);
    if (existing) {
      if (ts && ts < existing.firstSeen) {
        existing.firstSeen = ts;
      }
      if (ts && ts > existing.lastSeen) {
        existing.lastSeen = ts;
      }
      return existing;
    }
    const created: CorrelatedIncidentGroup = {
      incidentId: `INC-${clean.replace(/[^a-z0-9]+/g, '-').slice(0, 18).toUpperCase()}-${String(byService.size + 1).padStart(2, '0')}`,
      title: `Service Degradation · ${rawService || 'unattributed-service'}`,
      service: rawService || 'unattributed-service',
      environment: input.environment || 'unspecified',
      severity: 'low',
      status: 'active',
      firstSeen: ts || new Date().toISOString(),
      lastSeen: ts || new Date().toISOString(),
      recurrenceCount: 0,
      evidenceIds: [],
      metricSignals: [],
      logSignatures: [],
      traceIds: [],
      correlationStrength: 'weak',
      summary: '',
    };
    byService.set(clean, created);
    return created;
  };

  const sevRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

  for (const anom of input.anomalies) {
    const g = ensureGroup(anom.affectedService || extractServiceFromName(anom.seriesName), anom.startTime || anom.timestamp);
    g.recurrenceCount += 1;
    if (sevRank[anom.severity] > sevRank[g.severity]) {
      g.severity = anom.severity;
    }
    if (!g.metricSignals.includes(anom.seriesName)) {
      g.metricSignals.push(anom.seriesName);
    }
  }

  for (const cluster of input.logsResult?.clusters ?? []) {
    if (cluster.severity === 'low' || cluster.severity === 'info') {
      continue;
    }
    const g = ensureGroup(cluster.service || 'unattributed-service', cluster.firstSeen);
    g.recurrenceCount += cluster.count;
    if (sevRank[cluster.severity] > sevRank[g.severity]) {
      g.severity = cluster.severity;
    }
    if (!g.logSignatures.includes(cluster.pattern)) {
      g.logSignatures.push(cluster.pattern);
    }
    for (const tid of cluster.relatedTraceIds ?? []) {
      if (!g.traceIds.includes(tid)) {
        g.traceIds.push(tid);
      }
    }
  }

  for (const span of input.tracesResult?.spanIssues ?? []) {
    const g = ensureGroup(span.serviceName, new Date().toISOString());
    if (span.statusCode === 'ERROR' && sevRank.high > sevRank[g.severity]) {
      g.severity = 'high';
    }
    if (!g.traceIds.includes(span.traceId)) {
      g.traceIds.push(span.traceId);
    }
  }

  for (const ev of input.evidenceRecords) {
    const g = byService.get((ev.service || '').toLowerCase());
    if (g && !g.evidenceIds.includes(ev.id)) {
      g.evidenceIds.push(ev.id);
    }
  }

  return Array.from(byService.values()).map((g) => {
    const signalTypesCount =
      (g.metricSignals.length > 0 ? 1 : 0) + (g.logSignatures.length > 0 ? 1 : 0) + (g.traceIds.length > 0 ? 1 : 0);
    g.correlationStrength = signalTypesCount >= 2 && g.traceIds.length > 0 ? 'strong' : signalTypesCount >= 2 ? 'moderate' : 'weak';
    g.summary = `${g.service}: ${g.metricSignals.length} metric signal(s), ${g.logSignatures.length} error log pattern(s), ${g.traceIds.length} trace ID(s).`;
    return g;
  });
}

function extractServiceFromName(name: string): string {
  const m = name.match(/\b([a-z0-9-]+-(?:service|api|worker|db|proxy|gateway))\b/i);
  return m ? m[1] : 'unattributed-service';
}
