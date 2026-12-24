import { DataFrame } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import {
  discoverMetricsForDatasource,
  discoverPrometheusLabels,
  discoverPrometheusMetrics,
} from '../../features/metrics-analysis/metricsIntelligence';
import {
  buildLogQueryForDatasource,
  discoverLogLabelsForDatasource,
  discoverLogLabelValuesForDatasource,
  isOpenSearchLike,
  runLogsIntelligence,
} from '../../features/logs-analysis/logsIntelligence';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../../features/anomaly-detection/anomalyEngine';
import { runTracesIntelligence } from '../../features/traces-analysis/tracesIntelligence';
import { buildCorrelatedEvidence } from './correlationEngine';
import {
  alignSeriesIntoBuckets,
  computeRollingCorrelation,
  computeStatisticalCorrelationBundle,
  detectChangePointIndex,
  extractTimePointsFromFrames,
  normalizeTrafficAdjustedRate,
  TimePoint,
} from './statisticalCorrelation';
import {
  CorrelatedAiReport,
  CorrelationAlgorithmName,
  DeploymentRegressionFinding,
  DiscoveredMetricSummary,
  EvidenceRecord,
  LogsAnalysisResult,
  LogsMetricsCorrelationRow,
  RedactionPolicy,
  SynchronizedBucketPoint,
  TelemetryCollectionMetadata,
  TraceAnalysisResult,
} from '../../types';
import { defaultProviderAdapterRegistry } from '../datasource/adapters/adapterRegistry';
import { defaultDataSourceQueryService } from '../datasource/dataSourceQueryService';
import { executePanelQueries, resolveTimeRangeMs } from '../datasource/datasourceService';
import { collectDashboardSnapshot } from '../dashboard/dashboardCollector';
import { getDashboardAnnotations } from '../grafana/grafanaApi';
import { buildEmptyCollectionMetadata, evaluateDataFreshness } from '../realtime/telemetryEngine';
import { redactTelemetryText, settingsToRedactionPolicy, wrapUntrustedTelemetry } from '../../utils/security';

export interface DiscoveredServiceContext {
  services: string[];
  environments: string[];
  namespaces: string[];
  metricLabels: string[];
  logLabels: string[];
  discoveredMetrics: DiscoveredMetricSummary[];
  ambiguousServicesDetected: boolean;
}

export interface RunLogsMetricsCorrelationParams {
  metricsDatasourceUid: string;
  metricsDatasourceName: string;
  metricsDatasourceType: string;
  logsDatasourceUid: string;
  logsDatasourceName: string;
  logsDatasourceType: string;
  tracesDatasourceUid?: string;
  tracesDatasourceName?: string;
  tracesDatasourceType?: string;
  dashboardUid?: string;
  panelId?: number;
  selectedMetricName?: string;
  logLabelName?: string;
  logLabelValue?: string;
  metricServiceField?: string;
  logServiceField?: string;
  traceServiceField?: string;
  service?: string;
  environment?: string;
  cluster?: string;
  namespace?: string;
  pod?: string;
  container?: string;
  host?: string;
  instance?: string;
  from: string;
  to: string;
  baselineFrom?: string;
  baselineTo?: string;
  mode: 'automatic' | 'advanced';
  customPromql?: string;
  customLogql?: string;
  statisticalMethod?: CorrelationAlgorithmName;
  bucketCount?: number;
  toleranceSec?: number;
  sensitivity?: 'low' | 'medium' | 'high' | 'strict';
  redactionPolicy?: RedactionPolicy;
  signal?: AbortSignal;
}

export interface LogsMetricsCorrelationResult {
  executedAt: string;
  queryDurationMs: number;
  serviceResolved: string;
  environmentResolved: string;
  metricQueryUsed: string;
  logQueryUsed: string;
  ambiguousCandidates: string[];
  collectionMetadata: TelemetryCollectionMetadata;
  timeline: SynchronizedBucketPoint[];
  rows: LogsMetricsCorrelationRow[];
  deploymentRegression: DeploymentRegressionFinding;
  aiReport: CorrelatedAiReport;
  evidenceRecords: EvidenceRecord[];
  logsSummary: LogsAnalysisResult | null;
  tracesSummary: TraceAnalysisResult | null;
  annotations: Array<{ time: number; text: string; tags: string[] }>;
}

async function discoverPrometheusLabelValues(
  datasourceUid: string,
  label: string,
  from: string,
  to: string
): Promise<string[]> {
  try {
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);
    const params = new URLSearchParams({
      start: String(Math.floor(fromMs / 1000)),
      end: String(Math.floor(toMs / 1000)),
    });
    const resp = await getBackendSrv().get<{ status?: string; data?: string[] }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/label/${encodeURIComponent(label)}/values?${params.toString()}`
    );
    return (resp?.data ?? []).slice(0, 60);
  } catch {
    return [];
  }
}

export async function discoverServicesAcrossSources(
  metricsDatasourceUid: string,
  logsDatasourceUid: string,
  from = 'now-1h',
  to = 'now',
  logsDatasourceType = 'loki',
  metricsDatasourceType = 'prometheus'
): Promise<DiscoveredServiceContext> {
  const isOs = isOpenSearchLike(logsDatasourceType);
  const isPromMetrics = /prometheus|mimir|victoriametrics/i.test(metricsDatasourceType);
  const [
    logLabels,
    metricSchema,
    metricLabels,
    discoveredMetrics,
    promSvc,
    promSvcName,
    promApp,
    promJob,
    promHost,
    promInstance,
    promEnv,
    promNs,
    lokiSvcName,
    lokiAttrSvcName,
    lokiSvc,
    lokiApp,
    lokiJob,
    lokiHost,
    lokiAttrHost,
    lokiEnv,
    lokiNs,
  ] = await Promise.all([
    logsDatasourceUid ? discoverLogLabelsForDatasource(logsDatasourceUid, logsDatasourceType, from, to) : Promise.resolve([]),
    metricsDatasourceUid && !isPromMetrics
      ? defaultDataSourceQueryService.discoverSchema(metricsDatasourceUid, metricsDatasourceType, from, to)
      : Promise.resolve({ metrics: [] as string[], labelsOrFields: [] as string[], indicesOrNamespaces: [] as string[], services: [] as string[] }),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabels(metricsDatasourceUid, from, to) : Promise.resolve([]),
    metricsDatasourceUid
      ? discoverMetricsForDatasource(metricsDatasourceUid, metricsDatasourceType, from, to)
      : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'service', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'service_name', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'app', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'job', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'host', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'instance', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'env', from, to) : Promise.resolve([]),
    metricsDatasourceUid && isPromMetrics ? discoverPrometheusLabelValues(metricsDatasourceUid, 'namespace', from, to) : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, isOs ? 'resource.service.name' : 'service_name', from, to)
      : Promise.resolve([]),
    logsDatasourceUid && isOs
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, 'Attributes.service.name', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, isOs ? 'service.name' : 'service', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, 'app', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, 'job', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, isOs ? 'host.name' : 'host', from, to)
      : Promise.resolve([]),
    logsDatasourceUid && isOs
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, 'Attributes.host.name', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, isOs ? 'deployment.environment.name' : 'env', from, to)
      : Promise.resolve([]),
    logsDatasourceUid
      ? discoverLogLabelValuesForDatasource(logsDatasourceUid, logsDatasourceType, isOs ? 'k8s.namespace.name' : 'namespace', from, to)
      : Promise.resolve([]),
  ]);

  const services = Array.from(
    new Set([
      ...lokiSvcName,
      ...lokiAttrSvcName,
      ...lokiSvc,
      ...lokiApp,
      ...lokiJob,
      ...lokiHost,
      ...lokiAttrHost,
      ...promSvc,
      ...promSvcName,
      ...promApp,
      ...promJob,
      ...promHost,
      ...promInstance,
    ].filter(Boolean))
  ).slice(0, 60);
  const environments = Array.from(new Set([...lokiEnv, ...promEnv].filter(Boolean))).slice(0, 20);
  const namespaces = Array.from(new Set([...lokiNs, ...promNs].filter(Boolean))).slice(0, 30);

  const resolvedMetricLabels = metricLabels.length > 0 ? metricLabels : metricSchema.labelsOrFields;
  return {
    services,
    environments,
    namespaces,
    metricLabels: resolvedMetricLabels.length > 0 ? resolvedMetricLabels : ['service', 'job', 'app', 'env', 'namespace', 'pod', 'instance'],
    logLabels,
    discoveredMetrics,
    ambiguousServicesDetected: services.length > 1,
  };
}

function buildValidPromqlForMetric(
  metricName: string,
  filterClauses: string[],
  discoveredLabels: string[] = []
): string {
  const selector = filterClauses.length > 0 ? `{${filterClauses.join(', ')}}` : '';
  const groupByLabels = discoveredLabels.includes('service_name') ? 'service_name, instance' : 'job, instance';
  const isCounter = /(_total|_count|_bucket|_sum|_seconds_total)$/.test(metricName);
  if (isCounter) {
    return `sum by (${groupByLabels}) (rate(${metricName}${selector}[5m]))`;
  }
  return `avg by (${groupByLabels}) (${metricName}${selector})`;
}

async function resolveAutomaticPromql(
  datasourceUid: string,
  selectedMetricName: string | undefined,
  service: string,
  namespace: string | undefined,
  pod: string | undefined,
  environment: string | undefined,
  from: string,
  to: string
): Promise<string> {
  const [discoveredMetrics, discoveredLabels] = await Promise.all([
    selectedMetricName ? Promise.resolve([] as DiscoveredMetricSummary[]) : discoverPrometheusMetrics(datasourceUid, from, to),
    discoverPrometheusLabels(datasourceUid, from, to),
  ]);

  const chosenMetric =
    selectedMetricName?.trim() ||
    [
      'http_server_request_duration_seconds_count',
      'http_requests_total',
      'http_server_requests_seconds_count',
      'http_server_request_duration_seconds_bucket',
      'http_request_duration_seconds_bucket',
      'db_client_connections_usage',
      'system_filesystem_utilization',
      'system_filesystem_usage_bytes',
      'system_memory_usage_bytes',
      'system_cpu_load_average_1m',
      'node_filesystem_avail_bytes',
      'windows_logical_disk_free_bytes',
      'node_cpu_seconds_total',
      'windows_cpu_time_total',
      'node_memory_MemAvailable_bytes',
      'windows_os_physical_memory_free_bytes',
      'container_cpu_usage_seconds_total',
      'process_cpu_seconds_total',
      'container_memory_working_set_bytes',
      'up',
    ].find((preferred) => discoveredMetrics.some((m) => m.name === preferred)) ||
    discoveredMetrics[0]?.name ||
    'up';

  const clauses: string[] = [];
  if (service) {
    const svcLabel =
      ['service_name', 'service', 'app', 'host', 'hostname', 'nodename', 'instance', 'job', 'container'].find((l) =>
        discoveredLabels.includes(l)
      ) || 'job';
    clauses.push(`${svcLabel}=~".*${service.replace(/"/g, '\\"')}.*"`);
  }
  const nsLabel = ['service_namespace', 'k8s_namespace_name', 'namespace'].find((l) => discoveredLabels.includes(l));
  if (namespace && (discoveredLabels.length === 0 || nsLabel)) {
    clauses.push(`${nsLabel || 'namespace'}="${namespace.replace(/"/g, '\\"')}"`);
  }
  const podLabel = ['k8s_pod_name', 'pod'].find((l) => discoveredLabels.includes(l));
  if (pod && (discoveredLabels.length === 0 || podLabel)) {
    clauses.push(`${podLabel || 'pod'}=~"${pod.replace(/"/g, '\\"')}.*"`);
  }
  const envLabel = ['deployment_environment_name', 'deployment_environment', 'env'].find((l) => discoveredLabels.includes(l));
  if (environment && (discoveredLabels.length === 0 || envLabel)) {
    clauses.push(`${envLabel || 'env'}="${environment.replace(/"/g, '\\"')}"`);
  }

  return buildValidPromqlForMetric(chosenMetric, clauses, discoveredLabels);
}

export async function runLogsMetricsCorrelation(
  params: RunLogsMetricsCorrelationParams
): Promise<LogsMetricsCorrelationResult> {
  const startedAtMs = Date.now();
  const policy = params.redactionPolicy ?? settingsToRedactionPolicy();
  const { fromMs, toMs } = resolveTimeRangeMs(params.from, params.to);
  const durationMs = Math.max(60_000, toMs - fromMs);
  const baseFrom = params.baselineFrom || String(fromMs - durationMs);
  const baseTo = params.baselineTo || String(fromMs);

  const serviceResolved = (params.service || '').trim();
  const environmentResolved = (params.environment || '').trim() || 'unspecified';

  // 1. Discover ambiguity if automatic mode and no service specified
  let ambiguousCandidates: string[] = [];
  if (params.mode === 'automatic' && !serviceResolved && !params.dashboardUid) {
    const discovered = await discoverServicesAcrossSources(
      params.metricsDatasourceUid,
      params.logsDatasourceUid,
      params.from,
      params.to,
      params.logsDatasourceType,
      params.metricsDatasourceType
    );
    if (discovered.services.length > 1) {
      ambiguousCandidates = discovered.services.slice(0, 12);
    }
  }

  // 2. Determine Metric Query (inherit dashboard panel query if provided, or custom PromQL, or service discovery)
  let metricQueryUsed = (params.customPromql || '').trim();
  let metricFrames: DataFrame[] = [];
  let baselineMetricFrames: DataFrame[] = [];
  const queryErrors: string[] = [];

  if (params.dashboardUid && !metricQueryUsed) {
    try {
      const snap = await collectDashboardSnapshot(params.dashboardUid, {
        executeQueries: true,
        fromOverride: params.from,
        toOverride: params.to,
      });
      const panel = params.panelId ? snap.panels.find((p) => p.id === params.panelId) : snap.panels[0];
      if (panel) {
        metricQueryUsed = panel.targets[0]?.rawExpr || panel.title;
        metricFrames = panel.frames;
        const baseSnap = await collectDashboardSnapshot(params.dashboardUid, {
          executeQueries: true,
          fromOverride: baseFrom,
          toOverride: baseTo,
        });
        const basePanel = baseSnap.panels.find((p) => p.id === panel.id);
        baselineMetricFrames = basePanel?.frames ?? [];
      }
    } catch (err) {
      queryErrors.push(err instanceof Error ? err.message : 'Dashboard panel metric collection failed.');
    }
  }

  if (metricFrames.length === 0 && params.metricsDatasourceUid) {
    const dsTypeLower = params.metricsDatasourceType.toLowerCase();
    const isPromLike = dsTypeLower.includes('prometheus') || dsTypeLower.includes('mimir') || dsTypeLower.includes('victoriametrics');
    if (!metricQueryUsed) {
      if (isPromLike) {
        metricQueryUsed = await resolveAutomaticPromql(
          params.metricsDatasourceUid,
          params.selectedMetricName,
          serviceResolved,
          params.namespace,
          params.pod,
          params.environment,
          params.from,
          params.to
        );
      } else if (/opensearch|elastic/.test(dsTypeLower)) {
        metricQueryUsed = params.selectedMetricName && params.selectedMetricName !== '@timestamp'
          ? `${params.selectedMetricName}:*`
          : serviceResolved
            ? `"${serviceResolved}"`
            : '*';
      } else if (dsTypeLower.includes('loki')) {
        const svcClause = serviceResolved
          ? `{${params.metricServiceField?.trim() || 'service'}=~".*${serviceResolved.replace(/"/g, '\\"')}.*"}`
          : '{job=~".+"}';
        metricQueryUsed = `sum(count_over_time(${svcClause}[5m]))`;
      } else {
        metricQueryUsed = params.selectedMetricName?.trim() || serviceResolved || '*';
      }
    }

    const metricAdapter = defaultProviderAdapterRegistry.resolveAdapter({
      uid: params.metricsDatasourceUid,
      name: params.metricsDatasourceName,
      type: params.metricsDatasourceType,
    });
    const buildMetricRawTarget = (expr: string, refId: string) =>
      metricAdapter.buildQueryPayload({
        refId,
        datasourceUid: params.metricsDatasourceUid,
        datasourceType: params.metricsDatasourceType,
        capability: 'metrics',
        expression: expr,
        editorOptions:
          params.selectedMetricName && params.selectedMetricName !== '@timestamp'
            ? { metricField: params.selectedMetricName, aggregation: 'avg' }
            : { aggregation: 'date_histogram', timeField: '@timestamp' },
      });

    let [mOutcome, bOutcome] = await Promise.all([
      executePanelQueries(
        [
          {
            refId: 'M',
            datasourceUid: params.metricsDatasourceUid,
            datasourceType: params.metricsDatasourceType,
            rawExpr: metricQueryUsed,
            rawTarget: buildMetricRawTarget(metricQueryUsed, 'M'),
          },
        ],
        params.metricsDatasourceUid,
        params.from,
        params.to,
        undefined,
        { signal: params.signal }
      ),
      executePanelQueries(
        [
          {
            refId: 'MB',
            datasourceUid: params.metricsDatasourceUid,
            datasourceType: params.metricsDatasourceType,
            rawExpr: metricQueryUsed,
            rawTarget: buildMetricRawTarget(metricQueryUsed, 'MB'),
          },
        ],
        params.metricsDatasourceUid,
        baseFrom,
        baseTo,
        undefined,
        { signal: params.signal }
      ),
    ]);

    // If filtered metric query returned empty on automatic mode, fall back cleanly to the unfiltered metric name so user gets telemetry instead of empty series
    if (mOutcome.frames.length === 0 && params.mode === 'automatic' && metricQueryUsed.includes('{')) {
      const unfilteredQuery = metricQueryUsed.replace(/\{[^}]*\}/, '');
      const retryM = await executePanelQueries(
        [{ refId: 'M2', datasourceUid: params.metricsDatasourceUid, datasourceType: params.metricsDatasourceType, rawExpr: unfilteredQuery }],
        params.metricsDatasourceUid,
        params.from,
        params.to,
        undefined,
        { signal: params.signal }
      );
      if (retryM.frames.length > 0) {
        mOutcome = retryM;
        metricQueryUsed = unfilteredQuery;
        bOutcome = await executePanelQueries(
          [{ refId: 'MB2', datasourceUid: params.metricsDatasourceUid, datasourceType: params.metricsDatasourceType, rawExpr: unfilteredQuery }],
          params.metricsDatasourceUid,
          baseFrom,
          baseTo,
          undefined,
          { signal: params.signal }
        );
      }
    }
    metricFrames = mOutcome.frames;
    baselineMetricFrames = bOutcome.frames;
    queryErrors.push(...mOutcome.errors);
  }

  // 3. Determine Log Query & Execute Logs Intelligence
  let logQueryUsed = (params.customLogql || '').trim();
  let logsSummary: LogsAnalysisResult | null = null;
  if (params.logsDatasourceUid) {
    if (!logQueryUsed) {
      const availableLabels = await discoverLogLabelsForDatasource(
        params.logsDatasourceUid,
        params.logsDatasourceType,
        params.from,
        params.to
      );
      const isOs = isOpenSearchLike(params.logsDatasourceType);
      const svcLabel =
        params.logServiceField?.trim() ||
        params.logLabelName ||
        (isOs
          ? undefined
          : ['service_name', 'service', 'app', 'host', 'hostname', 'instance', 'job'].find((l) => availableLabels.includes(l)) ||
            availableLabels[0]);
      const lblVal = params.logLabelValue || serviceResolved || undefined;
      const nsField = ['k8s.namespace.name', 'namespace'].find((l) => availableLabels.includes(l));
      logQueryUsed = buildLogQueryForDatasource(params.logsDatasourceType, {
        labelName: lblVal && svcLabel ? svcLabel : undefined,
        labelValue: lblVal && svcLabel ? lblVal : undefined,
        secondaryLabelName: params.namespace && nsField ? nsField : undefined,
        secondaryLabelValue: params.namespace || undefined,
        focusPreset: 'errors',
        includeText: !svcLabel && lblVal ? lblVal : undefined,
        caseInsensitive: true,
        fallbackLabels: availableLabels,
      });
    }
    try {
      logsSummary = await runLogsIntelligence(
        params.logsDatasourceUid,
        params.logsDatasourceName,
        logQueryUsed,
        policy,
        params.from,
        params.to,
        {
          maxLines: 1500,
          datasourceType: params.logsDatasourceType,
          includeBaselineComparison: true,
          signal: params.signal,
        }
      );
    } catch (err) {
      queryErrors.push(err instanceof Error ? err.message : 'Log query execution failed.');
    }
  }

  // 4. Optional Traces & Dashboard Annotations
  const [tracesSummary, annotations] = await Promise.all([
    params.tracesDatasourceUid
      ? runTracesIntelligence(params.tracesDatasourceUid, params.tracesDatasourceName || 'Traces', serviceResolved, 400, params.from, params.to, {
          datasourceType: params.tracesDatasourceType || 'tempo',
        }).catch(() => null)
      : Promise.resolve(null),
    getDashboardAnnotations(params.dashboardUid || '', fromMs, toMs),
  ]);

  // 5. Statistical Alignment & Anomaly Detection
  const anomalyCfg = getAnomalyConfig(params.sensitivity ?? 'medium', Math.round(durationMs / 60_000), 'combined');
  const metricAnomalies = detectAnomaliesInFrames(metricFrames, anomalyCfg, metricQueryUsed);
  const metricPts = extractTimePointsFromFrames(metricFrames, serviceResolved || undefined);
  const baselinePts = extractTimePointsFromFrames(baselineMetricFrames, serviceResolved || undefined);

  const logTimePts: TimePoint[] = (logsSummary?.timeBuckets ?? []).map((tb) => ({
    tsMs: Date.parse(tb.timestamp),
    val: tb.errors,
  }));

  const bucketCount = Math.max(8, Math.min(48, params.bucketCount ?? 20));
  const aligned = alignSeriesIntoBuckets(metricPts, logTimePts, fromMs, toMs, bucketCount);
  const rolling = computeRollingCorrelation(aligned.x, aligned.y, 5);
  const baseMeanMetric =
    baselinePts.length > 0 ? Number((baselinePts.reduce((a, b) => a + b.val, 0) / baselinePts.length).toFixed(4)) : null;

  const metricAnomalyTimes = metricAnomalies.map((a) => Date.parse(a.timestamp)).filter(Number.isFinite);
  const logBurstTimes = (logsSummary?.timeBuckets ?? [])
    .filter((tb) => tb.errors >= 3)
    .map((tb) => Date.parse(tb.timestamp))
    .filter(Number.isFinite);

  const statsBundle = computeStatisticalCorrelationBundle(
    aligned.x,
    aligned.y,
    aligned.samplingIntervalSec,
    aligned.missingDataPercent,
    params.statisticalMethod ?? 'cross_correlation_lag',
    metricAnomalyTimes,
    logBurstTimes,
    (params.toleranceSec ?? 120) * 1000
  );

  // Build Synchronized Timeline Points
  const metricChangeIdx = detectChangePointIndex(aligned.x);
  const logChangeIdx = detectChangePointIndex(aligned.y);
  const bucketStepMs = Math.max(5_000, Math.floor(durationMs / bucketCount));

  const timeline: SynchronizedBucketPoint[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const startMs = fromMs + i * bucketStepMs;
    const endMs = i === bucketCount - 1 ? toMs + 1 : startMs + bucketStepMs;
    const bucketMetrics = metricPts.filter((p) => p.tsMs >= startMs && p.tsMs < endMs).map((p) => p.val);
    const mVal =
      bucketMetrics.length > 0 ? Number((bucketMetrics.reduce((a, b) => a + b, 0) / bucketMetrics.length).toFixed(4)) : null;

    const matchingLogBucket = (logsSummary?.timeBuckets ?? []).filter((tb) => {
      const t = Date.parse(tb.timestamp);
      return t >= startMs && t < endMs;
    });
    const logErr = matchingLogBucket.reduce((sum, b) => sum + b.errors, 0);
    const logTot = matchingLogBucket.reduce((sum, b) => sum + b.total, 0);
    const matchingAnn = annotations.find((a) => a.time >= startMs && a.time < endMs);
    const matchingSigs = (logsSummary?.clusters ?? [])
      .filter((c) => {
        const ls = Date.parse(c.lastSeen);
        return ls >= startMs && ls < endMs;
      })
      .map((c) => c.pattern.slice(0, 70))
      .slice(0, 3);

    timeline.push({
      timestampMs: startMs,
      timestampIso: new Date(startMs).toISOString(),
      metricValue: mVal,
      baselineMetricValue: baseMeanMetric,
      metricSeriesName: metricQueryUsed,
      logTotal: logTot,
      logErrorCount: logErr,
      logBaselineErrorCount:
        logsSummary?.baselineErrorCount !== undefined ? Number((logsSummary.baselineErrorCount / bucketCount).toFixed(2)) : null,
      rollingCorrelation: rolling[i] ?? null,
      trafficAdjustedErrorRatio: normalizeTrafficAdjustedRate(logErr, mVal),
      hasMetricAnomaly:
        metricAnomalyTimes.some((mt) => mt >= startMs && mt < endMs) || (metricChangeIdx !== null && metricChangeIdx === i),
      hasLogBurst: logErr >= 3 || (logChangeIdx !== null && logChangeIdx === i),
      hasTraceError: Boolean(tracesSummary && tracesSummary.failedTracesCount > 0 && logErr > 0),
      annotationLabel: matchingAnn ? matchingAnn.text : undefined,
      matchedLogSignatures: matchingSigs,
    });
  }

  // 6. Evidence Registry & Cross-Signal Correlation
  const evidenceOut = buildCorrelatedEvidence({
    timeRange: { from: params.from, to: params.to },
    logsResult: logsSummary,
    tracesResult: tracesSummary,
    anomalies: metricAnomalies,
    panelContext: metricFrames.length > 0
      ? [
          {
            panelTitle: metricQueryUsed || 'Selected Metrics Series',
            datasourceUid: params.metricsDatasourceUid,
            serviceGuess: serviceResolved || 'unknown-service',
            summaryText: `Samples=${metricPts.length}, latest=${metricPts[metricPts.length - 1]?.val ?? 'N/A'}, baseline=${baseMeanMetric ?? 'N/A'}`,
          },
        ]
      : [],
  });

  // 7. Build Filterable & Sortable Correlation Results Table Rows
  const currentMetricVal = metricPts.length > 0 ? metricPts[metricPts.length - 1].val : null;
  const metricDeviationPercent =
    baseMeanMetric !== null && baseMeanMetric !== 0 && currentMetricVal !== null
      ? Number((((currentMetricVal - baseMeanMetric) / Math.abs(baseMeanMetric)) * 100).toFixed(2))
      : null;

  const rows: LogsMetricsCorrelationRow[] = (logsSummary?.clusters ?? []).slice(0, 25).map((cl, idx) => {
    const absCoeff = Math.abs(statsBundle.coefficient ?? 0);
    const matchesService = Boolean(serviceResolved && (cl.service || '').toLowerCase() === serviceResolved.toLowerCase());
    const strength =
      (absCoeff >= 0.65 && statsBundle.sampleCount >= 6) || (matchesService && cl.isNewSignature && metricAnomalies.length > 0)
        ? 'strong'
        : absCoeff >= 0.35 || matchesService
          ? 'moderate'
          : 'weak';

    const evidenceIds = [
      ...evidenceOut.evidenceRecords.filter((e) => e.signalType === 'metric' || e.signalType === 'anomaly').slice(0, 2).map((e) => e.id),
      ...evidenceOut.evidenceRecords.filter((e) => e.signalType === 'log' && e.sanitizedSummary.includes(cl.pattern.slice(0, 30))).slice(0, 2).map((e) => e.id),
    ];

    return {
      correlationId: `LMC-${String(idx + 1).padStart(3, '0')}`,
      metricName: metricQueryUsed || 'No Metric Query',
      metricQuery: metricQueryUsed,
      logSignature: cl.pattern,
      logQuery: logQueryUsed,
      logFingerprint: cl.fingerprint,
      service: cl.service || serviceResolved || 'unknown-service',
      environment: environmentResolved,
      metricBaseline: baseMeanMetric,
      currentMetricValue: currentMetricVal,
      metricDeviationPercent,
      logBaselineFrequency: cl.baselineCount ?? null,
      currentLogFrequency: cl.count,
      firstAbnormalTimestamp: cl.firstSeen,
      correlationStrength: strength,
      evidenceQuality: logsSummary?.sampledDisclosure ? 'sampled' : metricFrames.length === 0 ? 'partial' : 'complete',
      probableRelationship:
        statsBundle.sampleCount < 5
          ? 'Insufficient metric buckets to establish statistical correlation'
          : `${statsBundle.precedence.replace(/_/g, ' ')} (r=${statsBundle.coefficient ?? 'N/A'}, lag=${statsBundle.timeLagSec}s)`,
      investigationStatus:
        metricFrames.length === 0 || !logsSummary
          ? 'insufficient_data'
          : strength === 'strong'
            ? 'confirmed_correlated'
            : strength === 'moderate'
              ? 'open'
              : 'inconclusive',
      statistics: statsBundle,
      supportingEvidenceIds: evidenceIds,
    };
  });

  // 8. Deployment Regression Detection
  const deployAnn = annotations.find((a) => /deploy|release|rollout|version/i.test(`${a.text} ${a.tags.join(' ')}`));
  const newSigCount = (logsSummary?.clusters ?? []).filter((c) => c.isNewSignature).length;
  const deployRegression: DeploymentRegressionFinding = deployAnn
    ? {
        detected: true,
        versionOrAnnotation: deployAnn.text,
        deployTimestamp: new Date(deployAnn.time).toISOString(),
        newErrorSignaturesCount: newSigCount,
        metricDeltaPercent: metricDeviationPercent,
        traceLatencyDeltaPercent:
          tracesSummary?.baselineComparison?.slowdownFactor !== undefined && tracesSummary.baselineComparison.slowdownFactor !== null
            ? Number(((tracesSummary.baselineComparison.slowdownFactor - 1) * 100).toFixed(1))
            : null,
        assessment: newSigCount > 0 || (metricDeviationPercent !== null && Math.abs(metricDeviationPercent) >= 25)
          ? 'supported_regression_hypothesis'
          : 'coincidental_or_unconfirmed',
        explanation:
          newSigCount > 0
            ? `Deployment marker "${deployAnn.text}" at ${new Date(deployAnn.time).toISOString()} preceded ${newSigCount} new error signature(s) and metric shift of ${metricDeviationPercent ?? 'N/A'}%.`
            : `Deployment marker "${deployAnn.text}" occurred in the window without new error signatures.`,
        evidenceIds: evidenceOut.evidenceRecords.slice(0, 4).map((e) => e.id),
      }
    : {
        detected: false,
        newErrorSignaturesCount: newSigCount,
        metricDeltaPercent: metricDeviationPercent,
        traceLatencyDeltaPercent: null,
        assessment: 'no_deployment_markers',
        explanation:
          newSigCount > 0
            ? `No dashboard deployment annotation found, though ${newSigCount} new log signature(s) appeared relative to baseline.`
            : 'No deployment annotations or new deployment error signatures observed.',
        evidenceIds: [],
      };

  // 9. Structured 17-Question Correlated AI / Deterministic Report
  const firstAnomalyTs =
    metricAnomalies[0]?.startTime || metricAnomalies[0]?.timestamp || logsSummary?.clusters[0]?.firstSeen || 'Not observed';
  const missingSignals: string[] = [];
  if (metricFrames.length === 0) {
    missingSignals.push('Metric series returned 0 samples');
  }
  if (!logsSummary || logsSummary.totalLinesAnalyzed === 0) {
    missingSignals.push('Log query returned 0 log lines');
  }
  if (!tracesSummary) {
    missingSignals.push('Traces (optional or unavailable)');
  }

  const metricIds = evidenceOut.evidenceRecords.filter((e) => e.signalType === 'metric' || e.signalType === 'anomaly').map((e) => e.id).slice(0, 3);
  const logIds = evidenceOut.evidenceRecords.filter((e) => e.signalType === 'log').map((e) => e.id).slice(0, 3);
  const allCitedIds = Array.from(new Set([...metricIds, ...logIds]));

  const hasCorrelation = rows.some((r) => r.correlationStrength === 'strong');
  const confidenceCategory: CorrelatedAiReport['confidenceCategory'] =
    metricFrames.length === 0 || !logsSummary || logsSummary.totalLinesAnalyzed === 0
      ? 'insufficient_evidence'
      : hasCorrelation && metricAnomalies.length > 0
        ? 'strongly_supported'
        : rows.length > 0
          ? 'possible'
          : 'insufficient_evidence';

  const topCluster = logsSummary?.clusters[0];
  const answers: CorrelatedAiReport['answers'] = [
    {
      question: '1. What exactly happened & which service is affected?',
      answer:
        rows.length > 0
          ? `Service ${serviceResolved || topCluster?.service || 'unknown'} emitted ${logsSummary?.errorLineCount ?? 0} error events across ${rows.length} patterns alongside ${metricAnomalies.length} metric anomalies.`
          : 'Insufficient combined signal activity to confirm an incident.',
      evidenceIds: allCitedIds,
    },
    {
      question: '2. When did the problem start & which signal changed first?',
      answer: `First observed abnormality at ${firstAnomalyTs}. Cross-correlation lag precedence: ${statsBundle.precedence.replace(/_/g, ' ')} (lag=${statsBundle.timeLagSec}s, method=${statsBundle.method}).`,
      evidenceIds: metricIds,
    },
    {
      question: '3. Are the logs and metrics related & what evidence establishes it?',
      answer:
        statsBundle.coefficient !== null
          ? `Computed ${statsBundle.method} coefficient r=${statsBundle.coefficient} over n=${statsBundle.sampleCount} aligned buckets (${statsBundle.samplingIntervalSec}s step). ${statsBundle.causalDisclaimer}`
          : `Could not compute significant coefficient: ${statsBundle.limitations.join(' ') || 'insufficient data'}.`,
      evidenceIds: allCitedIds,
    },
    {
      question: '4. What is the most likely root cause & is it app, infra, or dependency?',
      answer:
        topCluster && (topCluster.category === 'connection_pool' || topCluster.category === 'database' || topCluster.category === 'timeout')
          ? `Probable dependency/connection saturation (${topCluster.category}): "${topCluster.pattern.slice(0, 120)}"${tracesSummary?.originService ? ` (trace fault origin candidate: ${tracesSummary.originService}, failedTraces=${tracesSummary.failedTracesCount})` : ''}. Verify DB pool limits and downstream latency.`
          : topCluster && (topCluster.category === 'oom' || topCluster.category === 'disk_io' || topCluster.category === 'k8s_pod')
            ? `Infrastructure resource pressure (${topCluster.category}) paired with metric shift (${metricDeviationPercent ?? 'N/A'}%).`
            : tracesSummary && tracesSummary.failedTracesCount > 0
              ? `Traces show ${tracesSummary.failedTracesCount} failed trace(s) originating near ${tracesSummary.originService || 'downstream dependency'} alongside metric shift (${metricDeviationPercent ?? 'N/A'}%). Inspect correlated spans and error logs to confirm causal chain.`
              : 'Insufficient mechanistic evidence to definitively isolate root cause without deeper trace/runtime context.',
      evidenceIds: allCitedIds,
    },
    {
      question: '5. What should the engineer investigate & confirm first?',
      answer: `Inspect ${logIds[0] || 'top log cluster'} alongside PromQL \`${metricQueryUsed}\` and execute follow-up LogQL \`${logQueryUsed}\`.`,
      evidenceIds: logIds,
    },
  ];

  // Sanitized prompt context preserved for optional streaming LLM enrichment in UI
  void redactTelemetryText(wrapUntrustedTelemetry('logs_metrics', JSON.stringify(rows.slice(0, 5))), policy);

  const freshness = evaluateDataFreshness(metricFrames, params.from, params.to, queryErrors);
  const collectionMetadata = buildEmptyCollectionMetadata({
    collectedAt: new Date(startedAtMs).toISOString(),
    queryDurationMs: Date.now() - startedAtMs,
    freshnessStatus: freshness.status,
    latestSampleAgeSec: freshness.latestSampleAgeSec,
    sampled: Boolean(logsSummary?.sampledDisclosure),
    samplingNote: logsSummary?.sampledDisclosure,
    missingSignals,
    errors: queryErrors,
  });

  return {
    executedAt: new Date(startedAtMs).toISOString(),
    queryDurationMs: Date.now() - startedAtMs,
    serviceResolved: serviceResolved || 'All Discovered Services',
    environmentResolved,
    metricQueryUsed,
    logQueryUsed,
    ambiguousCandidates,
    collectionMetadata,
    timeline,
    rows,
    deploymentRegression: deployRegression,
    aiReport: {
      summary:
        confidenceCategory === 'insufficient_evidence'
          ? `Insufficient overlapping telemetry (${missingSignals.join('; ') || 'insufficient samples'}) to prove correlation.`
          : `Analyzed ${metricPts.length} metric samples and ${logsSummary?.totalLinesAnalyzed ?? 0} log entries for ${serviceResolved || 'selected target'}; ${rows.filter((r) => r.correlationStrength === 'strong').length} strong correlation candidate(s).`,
      rootCauseAssessment: answers[3].answer,
      confidenceCategory,
      answers,
      deploymentRegression: deployRegression,
      contradictoryEvidence: statsBundle.limitations,
      missingInformation: missingSignals,
      generatedBy: 'deterministic_fallback',
    },
    evidenceRecords: evidenceOut.evidenceRecords,
    logsSummary,
    tracesSummary,
    annotations,
  };
}
