import { getBackendSrv } from '@grafana/runtime';
import {
  DiscoveredMetricSummary,
  GoldenSignalsSummary,
  MetricsAnalysisResult,
  PanelNumericSeriesStat,
} from '../../types';
import { defaultProviderAdapterRegistry } from '../../services/datasource/adapters/adapterRegistry';
import { defaultDataSourceQueryService } from '../../services/datasource/dataSourceQueryService';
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
  if (/^(?:go_|promhttp_|prometheus_|otelcol_exporter_|otelcol_processor_|otelcol_receiver_)/.test(n)) {
    return 'other';
  }
  if (/cpu|throttl|system_cpu|node_load|wmi_cpu|windows_cpu/.test(n)) {
    return 'cpu';
  }
  if (/mem|rss|working_set|oom|process_runtime.*memory|system_memory|pagefile|commit_limit/.test(n)) {
    return 'memory';
  }
  if (/disk|fs_|filesystem|system_filesystem|blk|iops|volume|drive|windows_logical_disk|wmi_logical_disk/.test(n)) {
    return 'disk';
  }
  if (/net|network|socket|tcp|transmit|receive|bytes|iis_connections|wmi_net|windows_net/.test(n)) {
    return 'network';
  }
  if (/error|5xx|fail|exception|systemd_unit_state|windows_service/.test(n)) {
    return 'errors';
  }
  if (/latency|duration|seconds_bucket|milliseconds_bucket|response_time/.test(n)) {
    return 'latency';
  }
  if (/http_requests|http_server_request|request_total|requests_total|rps|windows_iis_requests/.test(n)) {
    return 'http_rate';
  }
  if (/db_|db_client|postgres|mysql|redis|sql|sqlserver|mssql|connection|pool/.test(n)) {
    return 'database';
  }
  if (/kube_|container_|pod_|apiserver|node_|otelcol|target_info|windows_|wmi_|telegraf/.test(n)) {
    return 'kubernetes';
  }
  if (/^up$|availability|probe_success/.test(n)) {
    return 'availability';
  }
  return 'other';
}

export async function discoverMetricsForDatasource(
  datasourceUid: string,
  datasourceType: string,
  from = 'now-1h',
  to = 'now'
): Promise<DiscoveredMetricSummary[]> {
  const lower = datasourceType.toLowerCase();
  if (/prometheus|mimir|victoriametrics|cortex|thanos/.test(lower)) {
    return discoverPrometheusMetrics(datasourceUid, from, to);
  }
  const schema = await defaultDataSourceQueryService.discoverSchema(datasourceUid, datasourceType, from, to);
  if (/opensearch|elastic/.test(lower)) {
    const items = ['@timestamp', ...schema.metrics.filter((m) => m !== '@timestamp')];
    return items.slice(0, 120).map((name) => ({
      name,
      type: name === '@timestamp' ? 'date_histogram' : 'numeric_field',
      help: `OpenSearch aggregation field (${name})`,
      labels: schema.labelsOrFields.slice(0, 8),
      category: categorizeMetricName(name),
    }));
  }
  if (/loki/.test(lower)) {
    return [
      {
        name: 'log_error_rate',
        type: 'logql_metric',
        help: 'LogQL error log rate over time',
        labels: schema.labelsOrFields.slice(0, 8),
        category: 'errors',
      },
      {
        name: 'log_volume_total',
        type: 'logql_metric',
        help: 'LogQL total log lines per second',
        labels: schema.labelsOrFields.slice(0, 8),
        category: 'http_rate',
      },
    ];
  }
  return schema.metrics.map((name) => ({
    name,
    type: 'discovered',
    labels: schema.labelsOrFields.slice(0, 8),
    category: categorizeMetricName(name),
  }));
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
  const discoveredMetrics = await discoverMetricsForDatasource(datasourceUid, datasourceType, from, to);
  const discoveredSet = new Set(discoveredMetrics.map((m) => m.name));

  const candidateQueries = buildCandidateQueriesForDatasource(datasourceType, discoveredSet);
  const executedChecks: MetricsAnalysisResult['executedChecks'] = [];
  const findings: string[] = [];
  const adapter = defaultProviderAdapterRegistry.resolveAdapter({
    uid: datasourceUid,
    name: datasourceName,
    type: datasourceType,
  });

  for (const check of candidateQueries.slice(0, 8)) {
    const rawTarget = adapter.buildQueryPayload({
      refId: 'A',
      datasourceUid,
      datasourceType,
      capability: 'metrics',
      expression: check.query,
    });
    const outcome = await executePanelQueries(
      [{ refId: 'A', datasourceUid, datasourceType, rawExpr: check.query, rawTarget }],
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
    if (discoveredMetricNames.has('node_cpu_seconds_total')) {
      queries.push({
        title: 'Linux Host CPU Utilization (%)',
        query: '100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)',
        purpose: 'Measure non-idle host CPU saturation across on-prem Linux servers',
      });
    }
    if (discoveredMetricNames.has('node_load1')) {
      queries.push({
        title: 'Linux Host Load Average (1m)',
        query: 'max by (instance) (node_load1)',
        purpose: 'Detect runnable CPU/I-O queue saturation on on-prem hosts',
      });
    }
    if (discoveredMetricNames.has('node_memory_MemAvailable_bytes') && discoveredMetricNames.has('node_memory_MemTotal_bytes')) {
      queries.push({
        title: 'Linux Host Memory Utilization (%)',
        query: '100 * (1 - (node_memory_MemAvailable_bytes / clamp_min(node_memory_MemTotal_bytes, 1)))',
        purpose: 'Track host physical RAM exhaustion before kernel OOM killer triggers',
      });
    }
    if (discoveredMetricNames.has('node_filesystem_avail_bytes') && discoveredMetricNames.has('node_filesystem_size_bytes')) {
      queries.push({
        title: 'Linux Disk Utilization (%)',
        query: '100 - (node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs"} / clamp_min(node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs"}, 1) * 100)',
        purpose: 'Identify full or nearly exhausted filesystems/mountpoints',
      });
    }
    if (discoveredMetricNames.has('node_disk_io_time_seconds_total')) {
      queries.push({
        title: 'Linux Disk I/O Saturation (%)',
        query: 'max by (instance, device) (rate(node_disk_io_time_seconds_total[5m]) * 100)',
        purpose: 'Identify saturated physical disks / SAN LUNs / block devices',
      });
    }
    if (discoveredMetricNames.has('node_systemd_unit_state')) {
      queries.push({
        title: 'Failed Linux Systemd Services',
        query: 'sum by (instance, name) (node_systemd_unit_state{state="failed"} == 1)',
        purpose: 'Detect crashed or failed on-prem systemd daemons',
      });
    }
    if (discoveredMetricNames.has('windows_cpu_time_total')) {
      queries.push({
        title: 'Windows Server CPU Utilization (%)',
        query: '100 - (avg by (instance) (rate(windows_cpu_time_total{mode="idle"}[5m])) * 100)',
        purpose: 'Measure non-idle CPU saturation across on-prem Windows servers',
      });
    }
    if (discoveredMetricNames.has('windows_os_physical_memory_free_bytes') && discoveredMetricNames.has('windows_cs_physical_memory_bytes')) {
      queries.push({
        title: 'Windows Server Memory Utilization (%)',
        query: '100 * (1 - (windows_os_physical_memory_free_bytes / clamp_min(windows_cs_physical_memory_bytes, 1)))',
        purpose: 'Detect Windows Server RAM pressure and paging exhaustion',
      });
    }
    if (discoveredMetricNames.has('windows_logical_disk_free_bytes') && discoveredMetricNames.has('windows_logical_disk_size_bytes')) {
      queries.push({
        title: 'Windows Logical Disk Utilization (%)',
        query: '100 - (windows_logical_disk_free_bytes{volume!~"HarddiskVolume.*"} / clamp_min(windows_logical_disk_size_bytes{volume!~"HarddiskVolume.*"}, 1) * 100)',
        purpose: 'Detect saturated Windows drive letters (e.g. C:, D:, Z:)',
      });
    }
    if (discoveredMetricNames.has('windows_service_state')) {
      queries.push({
        title: 'Windows Service State (Non-Running)',
        query: 'sum by (instance, name) (windows_service_state{state!="running"} == 1)',
        purpose: 'Detect stopped Windows services across on-prem hosts',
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
    if (discoveredMetricNames.has('system_cpu_time_seconds_total')) {
      queries.push({
        title: 'OTel Host CPU Usage (hostmetrics)',
        query: 'sum(rate(system_cpu_time_seconds_total{state!="idle"}[5m]))',
        purpose: 'Measure non-idle CPU time across OTel hostmetrics targets',
      });
    }
    if (discoveredMetricNames.has('system_cpu_load_average_1m')) {
      queries.push({
        title: 'OTel Host Load Average (1m)',
        query: 'max(system_cpu_load_average_1m)',
        purpose: 'Monitor OTel hostmetrics 1-minute CPU load average',
      });
    }
    if (discoveredMetricNames.has('system_memory_usage_bytes')) {
      queries.push({
        title: 'OTel Host Memory Used (%)',
        query: 'sum(system_memory_usage_bytes{state=~"used|active|wired"}) / clamp_min(sum(system_memory_usage_bytes), 1) * 100',
        purpose: 'Track host physical memory saturation from OTel hostmetrics',
      });
    }
    if (discoveredMetricNames.has('system_filesystem_usage_bytes')) {
      queries.push({
        title: 'OTel Host Filesystem Used (%)',
        query: 'sum by (device, mountpoint) (system_filesystem_usage_bytes{state="used"}) / clamp_min(sum by (device, mountpoint) (system_filesystem_usage_bytes), 1) * 100',
        purpose: 'Detect host filesystem exhaustion via OTel hostmetrics bytes counters',
      });
    }
    if (discoveredMetricNames.has('system_filesystem_utilization')) {
      queries.push({
        title: 'OTel Disk Utilization (%)',
        query: 'max by (service_name, device, mountpoint) (system_filesystem_utilization * 100)',
        purpose: 'Detect OTel host/container filesystem saturation',
      });
    }
    if (discoveredMetricNames.has('db_client_connections_usage')) {
      queries.push({
        title: 'OTel DB Client Pool Connections',
        query: 'max by (service_name, pool_name) (db_client_connections_usage)',
        purpose: 'Inspect OpenTelemetry DB connection pool exhaustion',
      });
    }
    if (
      discoveredMetricNames.has('http_requests_total') ||
      discoveredMetricNames.has('http_server_requests_seconds_count') ||
      discoveredMetricNames.has('http_server_request_duration_seconds_count')
    ) {
      const m = discoveredMetricNames.has('http_server_request_duration_seconds_count')
        ? 'http_server_request_duration_seconds_count'
        : discoveredMetricNames.has('http_requests_total')
          ? 'http_requests_total'
          : 'http_server_requests_seconds_count';
      const errLabel = m === 'http_server_request_duration_seconds_count' ? 'http_response_status_code=~"5.."' : 'status=~"5.."';
      queries.push({
        title: 'HTTP Error Rate (5xx)',
        query: `sum(rate(${m}{${errLabel}}[5m])) / clamp_min(sum(rate(${m}[5m])), 1e-9) * 100`,
        purpose: 'Measure percentage of HTTP 5xx responses',
      });
    }
    if (
      discoveredMetricNames.has('http_request_duration_seconds_bucket') ||
      discoveredMetricNames.has('http_server_request_duration_seconds_bucket')
    ) {
      const m = discoveredMetricNames.has('http_server_request_duration_seconds_bucket')
        ? 'http_server_request_duration_seconds_bucket'
        : 'http_request_duration_seconds_bucket';
      queries.push({
        title: 'P95 Request Latency',
        query: `histogram_quantile(0.95, sum by (le) (rate(${m}[5m])))`,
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

  if (t.includes('opensearch') || t.includes('elastic')) {
    const queries: Array<{ title: string; query: string; purpose: string }> = [
      {
        title: 'Document Rate (Date Histogram)',
        query: '*',
        purpose: 'Measure total indexed telemetry volume over time via date_histogram count aggregation',
      },
      {
        title: 'Error Events Volume (Lucene)',
        query: 'SeverityText:ERROR OR SeverityText:CRITICAL OR level:error OR status:[500 TO 599]',
        purpose: 'Track HTTP 5xx and error event counts as numeric time-series aggregations',
      },
    ];
    for (const numField of Array.from(discoveredMetricNames)
      .filter((n) => n !== '@timestamp' && /cpu|mem|disk|duration|latency|status|usage|bytes|count/i.test(n))
      .slice(0, 3)) {
      queries.push({
        title: `Numeric Aggregation (${numField})`,
        query: `${numField}:*`,
        purpose: `Compute numeric aggregation statistics for ${numField}`,
      });
    }
    return queries;
  }
  if (t.includes('loki')) {
    return [
      {
        title: 'Loki Error Log Rate (LogQL Metrics)',
        query: 'sum(count_over_time({job=~".+"} |~ "(?i)(error|exception|fatal|critical|panic)" [5m]))',
        purpose: 'Quantify matching error burst rate directly via LogQL metric aggregation',
      },
      {
        title: 'Loki Total Ingestion Volume',
        query: 'sum(rate({job=~".+"}[5m]))',
        purpose: 'Measure lines-per-second log throughput',
      },
    ];
  }
  if (t.includes('tempo')) {
    return [
      {
        title: 'Tempo Error Span Rate (TraceQL Metrics)',
        query: '{ status = error } | rate()',
        purpose: 'Measure failing trace span rate using TraceQL metrics',
      },
    ];
  }
  if (t.includes('datadog')) {
    return [
      {
        title: 'Datadog System CPU User',
        query: 'avg:system.cpu.user{*}',
        purpose: 'Inspect host CPU saturation in Datadog',
      },
    ];
  }
  if (t.includes('postgres') || t.includes('mysql') || t.includes('clickhouse') || t.includes('mssql') || t.includes('sql')) {
    return [
      {
        title: 'SQL Read-Only Health & Latency Probe',
        query: 'SELECT $__timeGroup(now(), \'1m\') AS time, 1 AS health_ok',
        purpose: 'Verify read-only SQL time-series metric query capability',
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
  const dsLower = datasourceType.toLowerCase();
  const isOsLike = dsLower.includes('opensearch') || dsLower.includes('elastic');
  const isLoki = dsLower.includes('loki');

  const latencyQuery =
    options.customLatencyQuery?.trim() ||
    (names.has('http_server_request_duration_seconds_bucket')
      ? `histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket${labelMatcher}[5m]))) * 1000`
      : names.has('http_request_duration_seconds_bucket')
        ? `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket${labelMatcher}[5m]))) * 1000`
        : names.has('http_server_request_duration_seconds_sum') && names.has('http_server_request_duration_seconds_count')
          ? `sum(rate(http_server_request_duration_seconds_sum${labelMatcher}[5m])) / clamp_min(sum(rate(http_server_request_duration_seconds_count${labelMatcher}[5m])), 1e-9) * 1000`
          : names.has('http_request_duration_seconds')
            ? `max(http_request_duration_seconds${labelMatcher}) * 1000`
            : '');
  const trafficQuery =
    options.customTrafficQuery?.trim() ||
    (names.has('http_server_request_duration_seconds_count')
      ? `sum(rate(http_server_request_duration_seconds_count${labelMatcher}[5m]))`
      : names.has('http_requests_total')
        ? `sum(rate(http_requests_total${labelMatcher}[5m]))`
        : names.has('http_server_requests_seconds_count')
          ? `sum(rate(http_server_requests_seconds_count${labelMatcher}[5m]))`
          : isOsLike
            ? (service && service !== 'all-services' ? `"${service}"` : '*')
            : isLoki
              ? `sum(rate(${service && service !== 'all-services' ? `{service=~"${service}"}` : '{job=~".+"}'}[5m]))`
              : '');
  const hostOrServiceMatcher =
    service && service !== 'all-services' ? `{instance=~".*${service}.*|${service}"}` : '';
  const errorsQuery =
    options.customErrorsQuery?.trim() ||
    (names.has('http_server_request_duration_seconds_count')
      ? `sum(rate(http_server_request_duration_seconds_count${service && service !== 'all-services' ? `{service_name=~"${service}", http_response_status_code=~"5.."}` : '{http_response_status_code=~"5.."}'}[5m])) / clamp_min(sum(rate(http_server_request_duration_seconds_count${labelMatcher}[5m])), 1e-9) * 100`
      : names.has('http_requests_total')
        ? `sum(rate(http_requests_total${service && service !== 'all-services' ? `{service=~"${service}", status=~"5.."}` : '{status=~"5.."}'}[5m])) / clamp_min(sum(rate(http_requests_total${labelMatcher}[5m])), 1e-9) * 100`
        : names.has('node_network_receive_errs_total')
          ? `sum(rate(node_network_receive_errs_total${hostOrServiceMatcher}[5m])) + sum(rate(node_network_transmit_errs_total${hostOrServiceMatcher}[5m]))`
          : names.has('node_systemd_unit_state')
            ? `sum(node_systemd_unit_state{state="failed"})`
            : isOsLike
              ? `${service && service !== 'all-services' ? `"${service}" AND ` : ''}(SeverityText:ERROR OR SeverityText:CRITICAL OR level:error OR status:[500 TO 599])`
              : isLoki
                ? `sum(count_over_time(${service && service !== 'all-services' ? `{service=~"${service}"}` : '{job=~".+"}'} |~ "(?i)(error|exception|fatal)" [5m]))`
                : '');
  const saturationQuery =
    options.customSaturationQuery?.trim() ||
    (names.has('system_filesystem_utilization')
      ? 'max(system_filesystem_utilization * 100)'
      : names.has('system_filesystem_usage_bytes')
        ? 'max(sum by (device, mountpoint) (system_filesystem_usage_bytes{state="used"}) / clamp_min(sum by (device, mountpoint) (system_filesystem_usage_bytes), 1) * 100)'
        : names.has('node_filesystem_avail_bytes') && names.has('node_filesystem_size_bytes')
        ? `max(100 - (node_filesystem_avail_bytes${hostOrServiceMatcher} / clamp_min(node_filesystem_size_bytes${hostOrServiceMatcher}, 1) * 100))`
        : names.has('windows_logical_disk_free_bytes') && names.has('windows_logical_disk_size_bytes')
          ? `max(100 - (windows_logical_disk_free_bytes${hostOrServiceMatcher} / clamp_min(windows_logical_disk_size_bytes${hostOrServiceMatcher}, 1) * 100))`
          : names.has('node_memory_MemAvailable_bytes') && names.has('node_memory_MemTotal_bytes')
            ? `max(100 * (1 - node_memory_MemAvailable_bytes${hostOrServiceMatcher} / clamp_min(node_memory_MemTotal_bytes${hostOrServiceMatcher}, 1)))`
            : names.has('windows_os_physical_memory_free_bytes') && names.has('windows_cs_physical_memory_bytes')
              ? `max(100 * (1 - windows_os_physical_memory_free_bytes${hostOrServiceMatcher} / clamp_min(windows_cs_physical_memory_bytes${hostOrServiceMatcher}, 1)))`
              : names.has('db_client_connections_usage')
                ? 'max(db_client_connections_usage)'
                : names.has('node_cpu_seconds_total')
                  ? `max(100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100))`
                  : names.has('windows_cpu_time_total')
                    ? `max(100 - (avg by (instance) (rate(windows_cpu_time_total{mode="idle"}[5m])) * 100))`
                    : names.has('process_cpu_seconds_total')
                      ? `max(rate(process_cpu_seconds_total${labelMatcher}[5m]) * 100)`
                      : '');

  const adapter = defaultProviderAdapterRegistry.resolveAdapter({
    uid: datasourceUid,
    name: datasourceUid,
    type: datasourceType,
  });
  const runOne = async (query: string): Promise<number | null> => {
    if (!query) {
      return null;
    }
    const rawTarget = adapter.buildQueryPayload({
      refId: 'G',
      datasourceUid,
      datasourceType,
      capability: 'metrics',
      expression: query,
    });
    const out = await executePanelQueries(
      [{ refId: 'G', datasourceUid, datasourceType, rawExpr: query, rawTarget }],
      datasourceUid,
      from,
      to
    );
    return out.status === 'ok' ? out.summary.numericStats[0]?.latest ?? null : null;
  };

  const [rawLatencyVal, trafficRps, errorRatePercent, rawSaturationVal] = await Promise.all([
    runOne(latencyQuery),
    runOne(trafficQuery),
    runOne(errorsQuery),
    runOne(saturationQuery),
  ]);
  const latencyP95Ms =
    rawLatencyVal === null
      ? null
      : /_seconds\b|_seconds_bucket\b|_seconds_sum\b/.test(latencyQuery) && rawLatencyVal < 25
        ? Number((rawLatencyVal * 1000).toFixed(2))
        : Number(rawLatencyVal.toFixed(2));
  const saturationPercent =
    rawSaturationVal === null
      ? null
      : /_utilization\b/.test(saturationQuery) && rawSaturationVal <= 1.05
        ? Number((rawSaturationVal * 100).toFixed(2))
        : Number(rawSaturationVal.toFixed(2));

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
