import { getBackendSrv } from '@grafana/runtime';
import { DiscoveredMetricSummary, MetricsAnalysisResult, PanelNumericSeriesStat } from '../../types';
import { executePanelQueries } from '../../services/datasource/datasourceService';

export async function discoverPrometheusMetrics(datasourceUid: string): Promise<DiscoveredMetricSummary[]> {
  try {
    const [namesResp, metadataResp] = await Promise.all([
      getBackendSrv().get<{ status?: string; data?: string[] }>(
        `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/label/__name__/values`
      ),
      getBackendSrv()
        .get<{ status?: string; data?: Record<string, Array<{ type?: string; help?: string }>> }>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/metadata`
        )
        .catch(() => null),
    ]);

    const names = (namesResp?.data ?? []).slice(0, 400);
    const metadataMap = metadataResp?.data ?? {};

    return names.map((name) => {
      const meta = metadataMap[name]?.[0];
      return {
        name,
        type: meta?.type,
        help: meta?.help,
        labels: [],
        category: categorizeMetricName(name),
      };
    });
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
  const isPromLike = datasourceType.includes('prometheus') || datasourceType.includes('mimir');
  const discoveredMetrics = isPromLike ? await discoverPrometheusMetrics(datasourceUid) : [];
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
