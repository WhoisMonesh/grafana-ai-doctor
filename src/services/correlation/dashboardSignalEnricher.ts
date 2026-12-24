import {
  CorrelationLink,
  DashboardSnapshot,
  DetectedAnomaly,
  EvidenceRecord,
  LogsAnalysisResult,
  PanelSnapshot,
  RedactionPolicy,
  TraceAnalysisResult,
} from '../../types';
import {
  buildLogQueryForDatasource,
  discoverLogLabelsForDatasource,
  runLogsIntelligence,
} from '../../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../../features/traces-analysis/tracesIntelligence';
import { defaultDataSourceDiscoveryService } from '../datasource/dataSourceDiscoveryService';
import { buildCorrelatedEvidence } from './correlationEngine';

export interface EnrichedSnapshotSignals {
  logsResult?: LogsAnalysisResult;
  tracesResult?: TraceAnalysisResult;
  evidenceRecords: EvidenceRecord[];
  correlationLinks: CorrelationLink[];
  extractedEntities: string[];
  dataSourcesQueried: string[];
}

function extractEntitiesFromPanels(panels: PanelSnapshot[], variables: DashboardSnapshot['variables'] = []): string[] {
  const entities = new Set<string>();
  const priorityLabelKeys = [
    'service_name',
    'service.name',
    'service',
    'app',
    'host',
    'hostname',
    'host.name',
    'nodename',
    'computer',
    'instance',
    'pod',
    'k8s_pod_name',
    'mountpoint',
    'volume',
    'device',
    'pool_name',
    'job',
  ];

  for (const p of panels) {
    for (const stat of p.dataSummary.numericStats.slice(0, 12)) {
      if (!stat.labels) {
        continue;
      }
      for (const k of priorityLabelKeys) {
        const val = stat.labels[k];
        if (val && val !== 'unknown' && val.length >= 2) {
          entities.add(val);
        }
      }
    }
  }

  for (const v of variables) {
    if (v.currentValue && !v.currentValue.startsWith('$') && v.currentValue.toLowerCase() !== 'all') {
      entities.add(v.currentValue);
    }
  }

  return Array.from(entities).slice(0, 8);
}

/**
 * Automatically enriches a Dashboard or Panel snapshot with matching Log (OpenSearch/Loki)
 * and Trace (Tempo/Jaeger) telemetry so AI analysis always correlates metrics + logs + traces.
 */
export async function enrichSnapshotWithCorrelatedSignals(
  snapshot: DashboardSnapshot,
  redactionPolicy: RedactionPolicy,
  options: {
    panelId?: number;
    anomalies?: DetectedAnomaly[];
    logDatasourceUid?: string;
    traceDatasourceUid?: string;
  } = {}
): Promise<EnrichedSnapshotSignals> {
  const scopedPanels =
    options.panelId !== undefined ? snapshot.panels.filter((p) => p.id === options.panelId) : snapshot.panels;
  const extractedEntities = extractEntitiesFromPanels(scopedPanels, snapshot.variables);
  const discoverySnap = await defaultDataSourceDiscoveryService.discover().catch(() => null);
  const datasources = discoverySnap?.datasources ?? [];
  const logCapable = datasources.filter(
    (d) => d.capabilities.logs?.status === 'supported' || d.capabilities.logs?.status === 'configured_manually'
  );
  const traceCapable = datasources.filter(
    (d) => d.capabilities.traces?.status === 'supported' || d.capabilities.traces?.status === 'configured_manually'
  );

  const panelLogDsUid = scopedPanels.find((p) =>
    logCapable.some((ld) => ld.uid === p.datasourceRef?.uid)
  )?.datasourceRef?.uid;
  const panelTraceDsUid = scopedPanels.find((p) =>
    traceCapable.some((td) => td.uid === p.datasourceRef?.uid)
  )?.datasourceRef?.uid;

  const logDs =
    logCapable.find((d) => d.uid === (options.logDatasourceUid || panelLogDsUid)) || logCapable[0];
  const traceDs =
    traceCapable.find((d) => d.uid === (options.traceDatasourceUid || panelTraceDsUid)) || traceCapable[0];

  const from = snapshot.timeRange.from || 'now-1h';
  const to = snapshot.timeRange.to || 'now';
  const entityHint = extractedEntities.find((e) => !e.startsWith('/')) || '';

  const dataSourcesQueried: string[] = [];

  const logsPromise = logDs
    ? (async () => {
        dataSourcesQueried.push(`${logDs.name} (${logDs.type})`);
        const labels = await discoverLogLabelsForDatasource(logDs.uid, logDs.type, from, to);
        const focusedQuery = buildLogQueryForDatasource(logDs.type, {
          fallbackLabels: labels,
          focusPreset: 'errors',
          includeText: entityHint || undefined,
          caseInsensitive: true,
        });
        let res = await runLogsIntelligence(logDs.uid, logDs.name, focusedQuery, redactionPolicy, from, to, {
          maxLines: 600,
          datasourceType: logDs.type,
          includeBaselineComparison: false,
        });
        // If entity-scoped filter returned zero lines (common on host/metric labels that differ slightly from log fields), widen cleanly to error logs in the same window
        if (res.totalLinesAnalyzed === 0 && entityHint) {
          const broadQuery = buildLogQueryForDatasource(logDs.type, {
            fallbackLabels: labels,
            focusPreset: 'errors',
            caseInsensitive: true,
          });
          res = await runLogsIntelligence(logDs.uid, logDs.name, broadQuery, redactionPolicy, from, to, {
            maxLines: 600,
            datasourceType: logDs.type,
            includeBaselineComparison: false,
          });
        }
        return res;
      })().catch(() => undefined)
    : Promise.resolve(undefined);

  const tracesPromise = traceDs
    ? (async () => {
        dataSourcesQueried.push(`${traceDs.name} (${traceDs.type})`);
        return runTracesIntelligence(traceDs.uid, traceDs.name, '', 300, from, to, {
          datasourceType: traceDs.type,
        });
      })().catch(() => undefined)
    : Promise.resolve(undefined);

  const [logsResult, tracesResult] = await Promise.all([logsPromise, tracesPromise]);

  const panelContext = scopedPanels.map((p) => ({
    panelTitle: p.title,
    datasourceUid: p.targets[0]?.datasourceUid,
    summaryText:
      p.queryErrors.length > 0
        ? `Query errors: ${p.queryErrors.join('; ')}`
        : p.dataSummary.numericStats[0]
          ? `Series ${p.dataSummary.numericStats[0].fieldName} latest=${p.dataSummary.numericStats[0].latest} max=${p.dataSummary.numericStats[0].max}`
          : `Rows=${p.dataSummary.totalRows}`,
  }));

  const correlated = buildCorrelatedEvidence({
    timeRange: { from, to },
    logsResult,
    tracesResult,
    anomalies: options.anomalies ?? [],
    panelContext,
  });

  return {
    logsResult,
    tracesResult,
    evidenceRecords: correlated.evidenceRecords,
    correlationLinks: correlated.correlationLinks,
    extractedEntities,
    dataSourcesQueried,
  };
}
