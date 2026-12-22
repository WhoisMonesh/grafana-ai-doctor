import { getBackendSrv } from '@grafana/runtime';
import {
  DiscoveredMetricSummary,
  GoldenSignalsSummary,
  MetricsAnalysisResult,
  PanelNumericSeriesStat,
} from '../../types';
import { executePanelQueries, resolveTimeRangeMs } from '../../services/datasource/datasourceService';

export async function discoverPrometheusLabels(
  datasourceUid: string,
  from = 'now-1h',
  to = 'now'
): Promise<string[]> {
  try {
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);
    const params = new URLSearchParams({
      start: String(Math.floor(fromMs / 1000)),
      end: String(Math.floor(toMs / 1000)),
    });
    const resp = await getBackendSrv().get<{ status?: string; data?: string[] }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/labels?${params.toString()}`
    );
    const list = (resp?.data ?? []).filter((l) => l !== '__name__');
    if (list.length > 0) {
      return list.slice(0, 100);
    }
  } catch {
    // Fallback to unbounded endpoint below
  }
  try {
    const resp = await getBackendSrv().get<{ status?: string; data?: string[] }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/labels`
    );
    return (resp?.data ?? []).filter((l) => l !== '__name__').slice(0, 100);
  } catch {
    return [];
  }
}

export async function discoverPrometheusMetrics(
  datasourceUid: string,
  from = 'now-1h',
  to = 'now'
): Promise<DiscoveredMetricSummary[]> {
  if (!datasourceUid) {
    return [];
  }
  try {
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);
    const params = new URLSearchParams({
      start: String(Math.floor(fromMs / 1000)),
      end: String(Math.floor(toMs / 1000)),
    });

    const [boundedResp, metadataResp] = await Promise.all([
      getBackendSrv()
        .get<{ status?: string; data?: string[] }>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/label/__name__/values?${params.toString()}`
        )
        .catch(() => null),
      getBackendSrv()
        .get<{ status?: string; data?: Record<string, Array<{ type?: string; help?: string }>> }>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/metadata`
        )
        .catch(() => null),
    ]);

    let names = boundedResp?.data ?? [];
    if (names.length === 0) {
      const unboundedResp = await getBackendSrv()
        .get<{ status?: string; data?: string[] }>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/label/__name__/values`
        )
        .catch(() => null);
      names = unboundedResp?.data ?? [];
    }

    const metadataMap = metadataResp?.data ?? {};
    if (names.length === 0) {
      names = Object.keys(metadataMap);
    }

    const priorityWeight = (cat: DiscoveredMetricSummary['category']): number => {
      switch (cat) {
        case 'http_rate':
        case 'errors':
        case 'latency':
        case 'cpu':
        case 'memory':
        case 'disk':
        case 'database':
        case 'kubernetes':
          return 0;
        case 'availability':
          return 1;
        default:
          return 2;
      }
    };

    return names
      .slice(0, 500)
      .map((name) => {
        const meta = metadataMap[name]?.[0];
        return {
          name,
          type: meta?.type,
          help: meta?.help,
          labels: [],
          category: categorizeMetricName(name),
        };
      })
      .sort((a, b) => priorityWeight(a.category) - priorityWeight(b.category) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function categorizeMetricName(name: string): DiscoveredMetricSummary['category'] {
  const n = name.toLowerCase();
  if (/cpu|throttl/.test(n)) {
    return 'cpu';
  }
  if (/mem|rss|working_set|oom/.test(n)) {
    return 'memory';
  }
  if (/disk|fs_|filesystem|blk|iops|volume|drive/.test(n)) {
    return 'disk';
  }
  if (/net|network|socket|tcp|transmit|receive|bytes/.test(n)) {
    return 'network';
  }
  if (/error|5xx|fail|exception/.test(n)) {
    return 'errors';
  }
  if (/latency|duration|seconds_bucket|response_time/.test(n)) {
    return 'latency';
  }
  if (/http_requests|request_total|requests_total|rps/.test(n)) {
    return 'http_rate';
  }
  if (/db_|postgres|mysql|redis|sql|connection|pool/.test(n)) {
    return 'database';
  }
  if (/kube_|container_|pod_|apiserver|node_/.test(n)) {
    return 'kubernetes';
  }
  if (/^up$|availability|probe_success/.test(n)) {
    return 'availability';
  }
  return 'other';
}

export async function runMetricsIntelligence(
  datasourceUid: string,
  datasourceName: string,
  datasourceType: string,
  from = 'now-1h',
  to = 'now'
): Promise<MetricsAnalysisResult> {
  const lower = datasourceType.toLowerCase();
  const isPromLike = lower.includes('prometheus') || lower.includes('mimir') || lower.includes('victoriametrics');
  const discoveredMetrics = isPromLike ? await discoverPrometheusMetrics(datasourceUid, from, to) : [];
  const discoveredSet = new Set(discoveredMetrics.map((m) => m.name));

  const candidateQueries = buildCandidateQueriesForDatasource(datasourceType, discoveredSet);
  const executedChecks: MetricsAnalysisResult['executedChecks'] = [];
  const findings: string[] = [];

  for (const check of candidateQueries.slice(0, 8)) {
    const outcome = await executePanelQueries(
      [{ refId: 'A', datasourceUid, datasourceType, rawExpr: check.query }],
      datasourceUid,
      from,
      to
    );
    const topStat = outcome.summary.numericStats[0];
    const latestValue = topStat?.latest ?? null;
    executedChecks.push({
      label: check.title,
      query: check.query,
      status: outcome.status,
      latestValue,
      error: outcome.errors[0],
    });

    if (outcome.status === 'error') {
      findings.push(`Check "${check.title}" failed: ${outcome.errors[0] || 'execution error'}`);
    } else if (outcome.status === 'ok' && latestValue !== null) {
      if (check.title.includes('Availability') && latestValue < 1) {
        findings.push(`Target availability check reported ${latestValue} (< 1.0) on ${topStat?.fieldName}.`);
      }
      if (check.title.includes('Pod Restarts') && latestValue > 0) {
        findings.push(`Detected ${latestValue} recent Kubernetes pod restarts on ${topStat?.fieldName}.`);
      }
      if (check.title.includes('Disk') && latestValue >= 85) {
        findings.push(`High disk utilization (${latestValue}%) detected on ${topStat?.fieldName}.`);
      }
    }
  }

  if (isPromLike && discoveredMetrics.length === 0) {
    findings.push('Metric discovery returned 0 metric names (check data source permissions or scrape targets).');
  }

  return {
    datasourceUid,
    datasourceName,
    datasourceType,
    discoveredMetricCount: discoveredMetrics.length,
    discoveredMetrics,
    executedChecks,
    findings,
    generatedQueries: candidateQueries,
  };
}

export async function runAdhocMetricQuery(
  datasourceUid: string,
  datasourceType: string,
  rawQuery: string,
  from = 'now-1h',
  to = 'now'
): Promise<{
  status: 'ok' | 'empty' | 'error';
  errors: string[];
  totalRows: number;
  series: PanelNumericSeriesStat[];
}> {
  const outcome = await executePanelQueries(
    [{ refId: 'A', datasourceUid, datasourceType, rawExpr: rawQuery }],
    datasourceUid,
    from,
    to
  );
  return {
    status: outcome.status,
    errors: outcome.errors,
    totalRows: outcome.summary.totalRows,
    series: outcome.summary.numericStats,
  };
}

export function buildCandidateQueriesForDatasource(
  datasourceType: string,
  discoveredMetricNames: Set<string>
): Array<{ title: string; query: string; purpose: string }> {
  const t = datasourceType.toLowerCase();

  if (t.includes('prometheus') || t.includes('mimir')) {
    const queries: Array<{ title: string; query: string; purpose: string }> = [];
    if (discoveredMetricNames.size === 0 || discoveredMetricNames.has('up')) {
      queries.push({
        title: 'Service Availability (up)',
        query: 'avg by (job, instance) (up)',
        purpose: 'Verify scrape target reachability across jobs',
      });
    }
    if (discoveredMetricNames.has('node_filesystem_avail_bytes') && discoveredMetricNames.has('node_filesystem_size_bytes')) {
      queries.push({
        title: 'Linux Disk Utilization (%)',
        query: '100 - (node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / clamp_min(node_filesystem_size_bytes{fstype!~"tmpfs|overlay"}, 1) * 100)',
        purpose: 'Identify full or nearly exhausted filesystems/mountpoints',
      });
    }
    if (discoveredMetricNames.has('windows_logical_disk_free_bytes') && discoveredMetricNames.has('windows_logical_disk_size_bytes')) {
      queries.push({
        title: 'Windows Logical Disk Utilization (%)',
        query: '100 - (windows_logical_disk_free_bytes / clamp_min(windows_logical_disk_size_bytes, 1) * 100)',
        purpose: 'Detect saturated Windows drive letters (e.g. C:, D:, Z:)',
      });
    }
    if (discoveredMetricNames.has('kubelet_volume_stats_used_bytes') && discoveredMetricNames.has('kubelet_volume_stats_capacity_bytes')) {
      queries.push({
        title: 'Kubernetes PVC Disk Utilization (%)',
        query: 'kubelet_volume_stats_used_bytes / clamp_min(kubelet_volume_stats_capacity_bytes, 1) * 100',
        purpose: 'Monitor persistent volume claim saturation across pods',
      });
    }
    if (discoveredMetricNames.has('process_cpu_seconds_total') || discoveredMetricNames.has('container_cpu_usage_seconds_total')) {
      const m = discoveredMetricNames.has('container_cpu_usage_seconds_total')
        ? 'container_cpu_usage_seconds_total'
        : 'process_cpu_seconds_total';
      queries.push({
        title: 'CPU Utilization Rate',
        query: `sum by (namespace, pod, instance) (rate(${m}[5m]))`,
        purpose: 'Identify CPU saturation and throttling candidates',
      });
    }
    if (discoveredMetricNames.has('container_memory_working_set_bytes') || discoveredMetricNames.has('process_resident_memory_bytes')) {
      const m = discoveredMetricNames.has('container_memory_working_set_bytes')
        ? 'container_memory_working_set_bytes'
        : 'process_resident_memory_bytes';
      queries.push({
        title: 'Memory Consumption',
        query: `topk(10, max by (pod, instance) (${m}))`,
        purpose: 'Find top memory consumers at risk of OOMKill',
      });
    }
    if (discoveredMetricNames.has('kube_pod_container_status_restarts_total')) {
      queries.push({
        title: 'Kubernetes Pod Restarts',
        query: 'sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total[30m])) > 0',
        purpose: 'Detect crashlooping or recently restarted pods',
      });
    }
    if (discoveredMetricNames.has('http_requests_total') || discoveredMetricNames.has('http_server_requests_seconds_count')) {
      const m = discoveredMetricNames.has('http_requests_total') ? 'http_requests_total' : 'http_server_requests_seconds_count';
      queries.push({
        title: 'HTTP Error Rate (5xx)',
        query: `sum(rate(${m}{status=~"5.."}[5m])) / clamp_min(sum(rate(${m}[5m])), 1e-9) * 100`,
        purpose: 'Measure percentage of HTTP 5xx responses',
      });
    }
    if (discoveredMetricNames.has('http_request_duration_seconds_bucket')) {
      queries.push({
        title: 'P95 Request Latency',
        query: 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))',
        purpose: 'Track P95 response time tail latency',
      });
    }
    if (queries.length === 0) {
      const sampleMetric = Array.from(discoveredMetricNames)[0];
      if (sampleMetric) {
        queries.push({
          title: `Discovered Metric (${sampleMetric})`,
          query: sampleMetric.endsWith('_total') ? `rate(${sampleMetric}[5m])` : sampleMetric,
          purpose: 'Inspect first discovered metric from this data source',
        });
      }
    }
    return queries;
  }

  if (t.includes('influx')) {
    return [
      {
        title: 'InfluxDB CPU Usage (Flux)',
        query: 'from(bucket: "telegraf") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "cpu" and r._field == "usage_user")',
        purpose: 'Inspect CPU utilization in InfluxDB bucket',
      },
      {
        title: 'InfluxDB Disk Usage (Flux)',
        query: 'from(bucket: "telegraf") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "disk" and r._field == "used_percent")',
        purpose: 'Inspect disk saturation in InfluxDB bucket',
      },
    ];
  }
  if (t.includes('graphite')) {
    return [
      {
        title: 'Graphite Load Average',
        query: 'aliasByNode(servers.*.loadavg.1min, 1)',
        purpose: 'Inspect host CPU load across servers in Graphite',
      },
    ];
  }
  if (t.includes('cloudwatch')) {
    return [
      {
        title: 'AWS CloudWatch EC2 CPUUtilization',
        query: 'SELECT AVG(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId) GROUP BY InstanceId',
        purpose: 'Check EC2 CPU saturation via CloudWatch Metrics Insights',
      },
    ];
  }
  if (t.includes('azure')) {
    return [
      {
        title: 'Azure Monitor Percentage CPU',
        query: 'Microsoft.Compute/virtualMachines | Percentage CPU (Average)',
        purpose: 'Inspect Azure VM CPU saturation',
      },
    ];
  }
  if (t.includes('stackdriver') || t.includes('cloud-monitoring')) {
    return [
      {
        title: 'Google Cloud Monitoring CPU Utilization',
        query: 'fetch gce_instance | metric compute.googleapis.com/instance/cpu/utilization | align aligner_mean(5m)',
        purpose: 'Inspect GCE CPU utilization via Cloud Monitoring MQL',
      },
    ];
  }

  return [];
}

export interface GoldenSignalsOptions {
  service?: string;
  sloTargetPercent?: number;
  customLatencyQuery?: string;
  customTrafficQuery?: string;
  customErrorsQuery?: string;
  customSaturationQuery?: string;
  from?: string;
  to?: string;
}

export async function evaluateGoldenSignalsAndSlo(
  datasourceUid: string,
  datasourceType: string,
  options: GoldenSignalsOptions = {}
): Promise<GoldenSignalsSummary> {
  const from = options.from || 'now-1h';
  const to = options.to || 'now';
  const service = (options.service || 'all-services').trim();
  const sloTarget = Math.min(99.999, Math.max(80, options.sloTargetPercent ?? 99.9));
  const labelMatcher = service && service !== 'all-services' ? `{service=~"${service}"}` : '';

  const discovered =
    datasourceType.toLowerCase().includes('prometheus') ||
    datasourceType.toLowerCase().includes('mimir') ||
    datasourceType.toLowerCase().includes('victoriametrics')
      ? await discoverPrometheusMetrics(datasourceUid, from, to)
      : [];
  const names = new Set(discovered.map((m) => m.name));

  const latencyQuery =
    options.customLatencyQuery?.trim() ||
    (names.has('http_request_duration_seconds_bucket')
      ? `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket${labelMatcher}[5m]))) * 1000`
      : '');
  const trafficQuery =
    options.customTrafficQuery?.trim() ||
    (names.has('http_requests_total')
      ? `sum(rate(http_requests_total${labelMatcher}[5m]))`
      : names.has('http_server_requests_seconds_count')
        ? `sum(rate(http_server_requests_seconds_count${labelMatcher}[5m]))`
        : '');
  const errorsQuery =
    options.customErrorsQuery?.trim() ||
    (names.has('http_requests_total')
      ? `sum(rate(http_requests_total${service && service !== 'all-services' ? `{service=~"${service}", status=~"5.."}` : '{status=~"5.."}'}[5m])) / clamp_min(sum(rate(http_requests_total${labelMatcher}[5m])), 1e-9) * 100`
      : '');
  const saturationQuery =
    options.customSaturationQuery?.trim() ||
    (names.has('node_filesystem_avail_bytes') && names.has('node_filesystem_size_bytes')
      ? 'max(100 - (node_filesystem_avail_bytes / clamp_min(node_filesystem_size_bytes, 1) * 100))'
      : names.has('process_cpu_seconds_total')
        ? `max(rate(process_cpu_seconds_total${labelMatcher}[5m]) * 100)`
        : '');

  const runOne = async (query: string): Promise<number | null> => {
    if (!query) {
      return null;
    }
    const out = await executePanelQueries(
      [{ refId: 'G', datasourceUid, datasourceType, rawExpr: query }],
      datasourceUid,
      from,
      to
    );
    return out.status === 'ok' ? out.summary.numericStats[0]?.latest ?? null : null;
  };

  const [latencyP95Ms, trafficRps, errorRatePercent, saturationPercent] = await Promise.all([
    runOne(latencyQuery),
    runOne(trafficQuery),
    runOne(errorsQuery),
    runOne(saturationQuery),
  ]);

  const errorBudgetPercent = Math.max(0.001, 100 - sloTarget);
  let errorBudgetRemainingPercent: number | null = null;
  let burnRate: number | null = null;
  let burnRateStatus: GoldenSignalsSummary['burnRateStatus'] = 'unavailable';

  if (errorRatePercent !== null) {
    burnRate = Number((errorRatePercent / errorBudgetPercent).toFixed(2));
    errorBudgetRemainingPercent = Number(Math.max(0, 100 - burnRate * 10).toFixed(1));
    burnRateStatus = burnRate >= 6 ? 'fast_burn' : burnRate >= 1.5 ? 'slow_burn' : 'healthy';
  }

  const hasAny =
    latencyP95Ms !== null || trafficRps !== null || errorRatePercent !== null || saturationPercent !== null;
  const status: GoldenSignalsSummary['status'] = !hasAny
    ? 'insufficient_data'
    : (errorRatePercent !== null && errorRatePercent >= 5) ||
        (saturationPercent !== null && saturationPercent >= 95) ||
        burnRateStatus === 'fast_burn'
      ? 'critical'
      : (latencyP95Ms !== null && latencyP95Ms >= 1000) ||
          (saturationPercent !== null && saturationPercent >= 85) ||
          burnRateStatus === 'slow_burn'
        ? 'degraded'
        : 'healthy';

  return {
    service,
    datasourceUid,
    latencyP95Ms,
    trafficRps,
    errorRatePercent,
    saturationPercent,
    sloTargetPercent: sloTarget,
    errorBudgetRemainingPercent,
    burnRate,
    burnRateStatus,
    status,
    discoveredQueries: [
      ...(latencyQuery ? [{ signal: 'latency' as const, query: latencyQuery }] : []),
      ...(trafficQuery ? [{ signal: 'traffic' as const, query: trafficQuery }] : []),
      ...(errorsQuery ? [{ signal: 'errors' as const, query: errorsQuery }] : []),
      ...(saturationQuery ? [{ signal: 'saturation' as const, query: saturationQuery }] : []),
    ],
    explanation: !hasAny
      ? 'No matching Golden Signal metrics found automatically; specify custom query mappings above to evaluate SLO burn rate.'
      : `Golden signals evaluated over ${from}..${to} against ${sloTarget}% SLO (allowed error budget=${errorBudgetPercent.toFixed(3)}%).`,
  };
}
