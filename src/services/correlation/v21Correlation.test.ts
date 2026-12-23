import { FieldType, toDataFrame } from '@grafana/data';
import {
  buildCandidateQueriesForDatasource,
  categorizeMetricName,
} from '../../features/metrics-analysis/metricsIntelligence';
import { generatePredictiveForecasts } from '../../features/predictive/predictiveEngine';
import { groupCorrelatedIncidents } from './incidentGrouping';
import { normalizeTelemetryLabels } from './labelNormalizer';
import {
  alignSeriesIntoBuckets,
  computeCrossCorrelationWithLag,
  computeEventCoincidence,
  computePearsonCorrelation,
  computeRollingCorrelation,
  computeSpearmanCorrelation,
  computeStatisticalCorrelationBundle,
  detectChangePointIndex,
  normalizeTrafficAdjustedRate,
} from './statisticalCorrelation';

describe('Grafana AI Doctor v2.1.0 — Statistical Correlation, Predictive OLS & Incident Grouping', () => {
  test('Pearson, Spearman, Rolling Correlation, and Insufficient-Sample Guard handle normal and degenerate series', () => {
    const x = [10, 20, 30, 40, 50, 60];
    const y = [1, 2, 3, 4, 5, 6];
    expect(computePearsonCorrelation(x, y).r).toBeCloseTo(1, 3);
    expect(computeSpearmanCorrelation(x, [1, 4, 9, 16, 25, 36]).rho).toBeCloseTo(1, 3);

    const rolling = computeRollingCorrelation(x, y, 5);
    expect(rolling.slice(0, 4)).toEqual([null, null, null, null]);
    expect(rolling[5]).toBeCloseTo(1, 3);

    // Insufficient samples guard (< 5 points)
    const shortRes = computePearsonCorrelation([1, 2, 3], [4, 5, 6]);
    expect(shortRes.r).toBeNull();
    expect(shortRes.limitation).toMatch(/Insufficient aligned samples/i);

    // Zero variance guard
    const flatRes = computePearsonCorrelation([5, 5, 5, 5, 5], [1, 2, 3, 4, 5]);
    expect(flatRes.r).toBeNull();
    expect(flatRes.limitation).toMatch(/Zero variance/i);
  });

  test('Cross-correlation lag identifies which signal preceded the other and refuses causal equivalence', () => {
    // Metrics spike starts at index 3; Log errors spike 1 bucket later at index 4
    const metricSeries = [10, 11, 10, 80, 85, 82, 20, 15, 12];
    const logSeries = [0, 0, 0, 1, 45, 50, 48, 5, 1];
    const lag = computeCrossCorrelationWithLag(metricSeries, logSeries, 60, 3);
    expect(lag.bestLagBuckets).toBe(1);
    expect(lag.timeLagSec).toBe(60);
    expect(lag.precedence).toBe('metrics_preceded_logs');
    expect(lag.peakCoefficient).toBeGreaterThan(0.8);

    const bundle = computeStatisticalCorrelationBundle(metricSeries, logSeries, 60, 0, 'cross_correlation_lag');
    expect(bundle.causalDisclaimer).toMatch(/do not independently prove causality/i);
  });

  test('Time-bucket alignment, Event Coincidence, Change-Point index, and Traffic Normalization work accurately', () => {
    const t0 = Date.now() - 600_000;
    const mPts = Array.from({ length: 12 }, (_, i) => ({ tsMs: t0 + i * 50_000, val: i < 6 ? 10 : 90 }));
    const lPts = Array.from({ length: 12 }, (_, i) => ({ tsMs: t0 + i * 50_000, val: i < 6 ? 0 : 12 }));
    const aligned = alignSeriesIntoBuckets(mPts, lPts, t0, t0 + 600_000, 10);
    expect(aligned.x.length).toBeGreaterThanOrEqual(8);

    const cpIdx = detectChangePointIndex([10, 10, 11, 10, 90, 92, 91, 93]);
    expect(cpIdx).not.toBeNull();

    const coin = computeEventCoincidence([t0 + 300_000], [t0 + 340_000], 60_000);
    expect(coin.matchedPairs).toBe(1);
    expect(coin.score).toBe(1);

    expect(normalizeTrafficAdjustedRate(10, 200)).toBe(0.05);
    expect(normalizeTrafficAdjustedRate(10, 0)).toBeNull();
  });

  test('Predictive OLS forecaster projects reliable monotonic disk/memory growth and suppresses noisy series', () => {
    const now = Date.now();
    const monotonicFrame = toDataFrame({
      fields: [
        {
          name: 'Time',
          type: FieldType.time,
          values: Array.from({ length: 15 }, (_, i) => now - (15 - i) * 300_000),
        },
        {
          name: 'node_filesystem_used_percent{service="checkout-api"}',
          type: FieldType.number,
          values: Array.from({ length: 15 }, (_, i) => 60 + i * 2), // linear climb from 60% to 88%
        },
      ],
    });

    const forecasts = generatePredictiveForecasts([monotonicFrame], 180);
    expect(forecasts.length).toBe(1);
    expect(forecasts[0].category).toBe('disk_exhaustion');
    expect(forecasts[0].dataQuality).toBe('reliable');
    expect(forecasts[0].rSquared).toBeGreaterThan(0.95);
    expect(forecasts[0].estimatedThresholdBreachHours).toBeGreaterThan(0);

    const noisyFrame = toDataFrame({
      fields: [
        {
          name: 'Time',
          type: FieldType.time,
          values: Array.from({ length: 12 }, (_, i) => now - (12 - i) * 300_000),
        },
        {
          name: 'random_gauge',
          type: FieldType.number,
          values: [10, 80, 12, 75, 5, 90, 14, 70, 8, 88, 11, 79],
        },
      ],
    });
    const noisyOut = generatePredictiveForecasts([noisyFrame], 180);
    expect(noisyOut[0].dataQuality).toBe('suppressed_insufficient_history');
    expect(noisyOut[0].suppressedReason).toMatch(/Suppressed/i);
  });

  test('Incident grouping separates unrelated simultaneous incidents by service identity', () => {
    const groups = groupCorrelatedIncidents({
      anomalies: [
        {
          id: 'a1',
          seriesName: 'cpu',
          affectedService: 'checkout-service',
          type: 'resource_saturation',
          severity: 'critical',
          timestamp: new Date().toISOString(),
          observedValue: 98,
          baselineMean: 40,
          baselineStdDev: 5,
          zScore: 5,
          deviationPercent: 145,
          evidence: 'CPU 98%',
        },
        {
          id: 'a2',
          seriesName: 'disk',
          affectedService: 'analytics-worker',
          type: 'resource_saturation',
          severity: 'high',
          timestamp: new Date().toISOString(),
          observedValue: 90,
          baselineMean: 50,
          baselineStdDev: 5,
          zScore: 4,
          deviationPercent: 80,
          evidence: 'Disk 90%',
        },
      ],
      evidenceRecords: [],
    });
    expect(groups.length).toBe(2);
    expect(groups.map((g) => g.service)).toEqual(['checkout-service', 'analytics-worker']);
  });

  test('Metric discovery categorizes counters/gauges and generates valid candidate PromQL queries', () => {
    expect(categorizeMetricName('http_requests_total')).toBe('http_rate');
    expect(categorizeMetricName('container_memory_working_set_bytes')).toBe('memory');
    const cands = buildCandidateQueriesForDatasource(
      'prometheus',
      new Set(['http_requests_total', 'container_memory_working_set_bytes', 'up'])
    );
    expect(cands.some((c) => c.query.includes('http_requests_total'))).toBe(true);
    expect(cands.every((c) => !/rate\(\s*\{/.test(c.query))).toBe(true);
  });

  test('On-prem Linux & Windows exporter metrics and host identity labels are discovered and normalized', () => {
    expect(categorizeMetricName('node_cpu_seconds_total')).toBe('cpu');
    expect(categorizeMetricName('windows_logical_disk_free_bytes')).toBe('disk');
    expect(categorizeMetricName('node_systemd_unit_state')).toBe('errors');
    expect(categorizeMetricName('windows_service_state')).toBe('errors');

    const onPremQueries = buildCandidateQueriesForDatasource(
      'prometheus',
      new Set([
        'node_cpu_seconds_total',
        'node_memory_MemAvailable_bytes',
        'node_memory_MemTotal_bytes',
        'node_filesystem_avail_bytes',
        'node_filesystem_size_bytes',
        'node_systemd_unit_state',
        'windows_cpu_time_total',
        'windows_os_physical_memory_free_bytes',
        'windows_cs_physical_memory_bytes',
        'windows_logical_disk_free_bytes',
        'windows_logical_disk_size_bytes',
        'windows_service_state',
      ])
    );
    expect(onPremQueries.some((q) => q.title.includes('Linux Host CPU'))).toBe(true);
    expect(onPremQueries.some((q) => q.title.includes('Linux Host Memory'))).toBe(true);
    expect(onPremQueries.some((q) => q.title.includes('Failed Linux Systemd'))).toBe(true);
    expect(onPremQueries.some((q) => q.title.includes('Windows Server CPU'))).toBe(true);
    expect(onPremQueries.some((q) => q.title.includes('Windows Logical Disk'))).toBe(true);
    expect(onPremQueries.some((q) => q.title.includes('Windows Service State'))).toBe(true);

    const winNorm = normalizeTelemetryLabels({
      computer: 'WIN-CREDITS-01',
      exported_host: '10.24.8.15:9182',
      volume: 'Z:',
    });
    expect(winNorm.hostname).toBe('WIN-CREDITS-01');
    expect(winNorm.instance).toBe('10.24.8.15:9182');
    expect(winNorm.resourceAttributes.volume).toBe('Z:');

    const linuxNorm = normalizeTelemetryLabels({
      nodename: 'srv-db-prod-02',
      'agent.hostname': 'srv-db-prod-02.corp.local',
    });
    expect(linuxNorm.hostname).toBe('srv-db-prod-02');
  });
});
