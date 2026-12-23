import { FieldType, toDataFrame } from '@grafana/data';
import { DashboardSnapshot } from '../../types';
import { analyzeDashboardSnapshot } from './healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../../services/analysis/deterministicFallback';

jest.mock('@grafana/runtime', () => ({
  getDataSourceSrv: () => ({
    getInstanceSettings: (uid: string) => (uid === 'missing-ds' ? undefined : { uid, type: 'prometheus', name: 'Prom' }),
  }),
}));

describe('features/dashboard-analysis/healthScoreEngine', () => {
  it('handles empty dashboards without crashing or fabricating issues', () => {
    const emptySnap: DashboardSnapshot = {
      uid: 'empty-dash',
      title: 'Empty Dashboard',
      tags: [],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [],
      annotations: [],
      panels: [],
      collectedAt: new Date().toISOString(),
    };
    const res = analyzeDashboardSnapshot(emptySnap);
    expect(res.healthScore.score).toBeGreaterThanOrEqual(0);
    expect(res.healthScore.score).toBeLessThanOrEqual(100);
    expect(res.coverageGaps).toContain('Dashboard contains zero panels.');
  });

  it('detects failed queries, broken variables, saturation, error rates, PromQL issues, and redundant panels', () => {
    const satFrame = toDataFrame({
      name: 'cpu',
      fields: [
        { name: 'time', type: FieldType.time, values: [1, 2, 3, 4, 5, 6] },
        { name: 'value', type: FieldType.number, values: [50, 52, 54, 55, 56, 97] },
      ],
    });

    const snap: DashboardSnapshot = {
      uid: 'prod-api',
      title: 'Production API',
      tags: ['prod'],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [
        {
          name: 'env',
          type: 'query',
          currentText: 'None',
          currentValue: '',
          optionCount: 0,
          isBroken: true,
          issueReason: 'Variable query returned 0 options',
        },
      ],
      annotations: [],
      panels: [
        {
          id: 1,
          title: 'CPU Utilization',
          type: 'timeseries',
          datasourceRef: { uid: 'prom-1', type: 'prometheus', name: 'Prom' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'rate(cpu_seconds_total)' }],
          transformationsCount: 0,
          unit: 'percent',
          thresholdsSummary: '150:red',
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [satFrame],
          dataSummary: {
            frameCount: 1,
            totalRows: 6,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: ['time', 'value'],
            numericStats: [{ fieldName: 'cpu:value', min: 50, max: 97, mean: 60.6, latest: 97, stdDev: 17.9, count: 6 }],
            sampleRows: [],
          },
        },
        {
          id: 2,
          title: 'Failed Panel',
          type: 'timeseries',
          datasourceRef: { uid: 'missing-ds', type: 'prometheus' },
          targets: [{ refId: 'A', datasourceUid: 'missing-ds', datasourceType: 'prometheus', rawExpr: 'up' }],
          transformationsCount: 0,
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'error',
          queryErrors: ['Ref A: 502 Bad Gateway'],
          frames: [],
          dataSummary: {
            frameCount: 0,
            totalRows: 0,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: [],
            numericStats: [],
            sampleRows: [],
          },
        },
        {
          id: 3,
          title: 'Duplicate Up Panel',
          type: 'stat',
          datasourceRef: { uid: 'prom-1', type: 'prometheus' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'up' }],
          transformationsCount: 0,
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [],
          dataSummary: {
            frameCount: 0,
            totalRows: 0,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: [],
            numericStats: [],
            sampleRows: [],
          },
        },
        {
          id: 4,
          title: 'Duplicate Up Panel 2',
          type: 'stat',
          datasourceRef: { uid: 'prom-1', type: 'prometheus' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'up' }],
          transformationsCount: 0,
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [],
          dataSummary: {
            frameCount: 0,
            totalRows: 0,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: [],
            numericStats: [],
            sampleRows: [],
          },
        },
      ],
      collectedAt: new Date().toISOString(),
    };

    const result = analyzeDashboardSnapshot(snap);
    expect(result.healthScore.score).toBeLessThan(70);
    expect(result.findings.some((f) => f.category === 'query_failure')).toBe(true);
    expect(result.findings.some((f) => f.category === 'saturation')).toBe(true);
    expect(result.findings.some((f) => f.category === 'promql_issue')).toBe(true);
    expect(result.findings.some((f) => f.category === 'threshold_config')).toBe(true);
    expect(result.redundantPanelGroups.length).toBe(1);

    const fallback = buildDeterministicDiagnosticOutput(result);
    expect(fallback.generatedBy).toBe('deterministic_fallback');
    expect(fallback.confirmedObservations.length).toBeGreaterThan(0);
    expect(fallback.rootCauseHypotheses.length).toBeGreaterThan(0);
  });

  it('scales cleanly on large dashboards (50 panels)', () => {
    const panels = Array.from({ length: 50 }, (_, idx) => ({
      id: idx + 1,
      title: `Panel ${idx + 1}`,
      type: 'timeseries',
      datasourceRef: { uid: 'prom-1', type: 'prometheus' },
      targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: `metric_${idx}` }],
      transformationsCount: 0,
      timeRange: { from: 'now-1h', to: 'now' },
      executionStatus: 'ok' as const,
      queryErrors: [],
      frames: [],
      dataSummary: {
        frameCount: 1,
        totalRows: 10,
        nullValueCount: 0,
        nanValueCount: 0,
        fieldNames: ['time', 'value'],
        numericStats: [{ fieldName: 'value', min: 1, max: 2, mean: 1.5, latest: 1.5, stdDev: 0.2, count: 10 }],
        sampleRows: [],
      },
    }));

    const largeSnap: DashboardSnapshot = {
      uid: 'large-dash',
      title: 'Large Fleet',
      tags: [],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [],
      annotations: [],
      panels,
      collectedAt: new Date().toISOString(),
    };
    const res = analyzeDashboardSnapshot(largeSnap);
    expect(res.snapshot.panels).toHaveLength(50);
    expect(res.healthScore.score).toBeGreaterThan(80);
  });

  it('never marks a working panel as CRITICAL query failure when frames/rows exist, and pinpoints labeled 100% disk drives', () => {
    const diskZFrame = toDataFrame({
      name: 'disk_used',
      fields: [
        { name: 'time', type: FieldType.time, values: [1, 2, 3, 4] },
        {
          name: 'Value',
          type: FieldType.number,
          labels: { app: 'credit-cards', device: 'Z:', instance: 'cc-prod-01' },
          values: [98, 99, 100, 100],
        },
      ],
    });

    const snap: DashboardSnapshot = {
      uid: 'cc-storage',
      title: 'Credit Cards Infrastructure',
      tags: ['credit-cards'],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [],
      annotations: [],
      panels: [
        {
          id: 10,
          title: 'Disk Space Used %',
          type: 'timeseries',
          datasourceRef: { uid: 'prom-1', type: 'prometheus', name: 'Prom' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'disk_used_percent' }],
          transformationsCount: 0,
          unit: 'percent',
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          partialQueryWarnings: ['Ref B: disabled/optional expression'],
          frames: [diskZFrame],
          dataSummary: {
            frameCount: 1,
            totalRows: 4,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: ['disk_used:Value {app="credit-cards", device="Z:", instance="cc-prod-01"}'],
            numericStats: [
              {
                fieldName: 'disk_used:Value {app="credit-cards", device="Z:", instance="cc-prod-01"}',
                labels: { app: 'credit-cards', device: 'Z:', instance: 'cc-prod-01' },
                min: 98,
                max: 100,
                mean: 99.25,
                latest: 100,
                stdDev: 0.95,
                count: 4,
              },
            ],
            sampleRows: [],
          },
        },
      ],
      collectedAt: new Date().toISOString(),
    };

    const result = analyzeDashboardSnapshot(snap);
    expect(result.findings.some((f) => f.category === 'query_failure')).toBe(false);
    const diskFinding = result.findings.find((f) => f.category === 'saturation');
    expect(diskFinding).toBeDefined();
    expect(diskFinding?.severity).toBe('critical');
    expect(diskFinding?.title).toContain('device="Z:"');
    expect(diskFinding?.title).toContain('app="credit-cards"');

    const fallback = buildDeterministicDiagnosticOutput(result);
    expect(fallback.rootCauseHypotheses[0]?.statement).toContain('device="Z:"');
    expect(fallback.recommendedFixes.some((r) => r.title.includes('Storage Exhaustion'))).toBe(true);
    expect(fallback.recommendedFixes.filter((r) => r.affectedComponent === 'Disk Space Used %').length).toBe(1);
    expect(result.healthScore.grade).toBe('critical');
    expect(result.healthScore.score).toBeLessThanOrEqual(54);
  });

  it('detects non-percent error rates, panel threshold breaches, and skips coverage gaps in single-panel mode', () => {
    const poolFrame = toDataFrame({
      name: 'pool',
      fields: [
        { name: 'time', type: FieldType.time, values: [1, 2, 3, 4, 5] },
        { name: 'value', type: FieldType.number, values: [25, 40, 88, 98.7, 58.3] },
      ],
    });
    const snap: DashboardSnapshot = {
      uid: 'pool-dash',
      title: 'Pool & Error Dashboard',
      tags: [],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [],
      annotations: [],
      panels: [
        {
          id: 3,
          title: 'HikariPool-1 Active Connections',
          type: 'timeseries',
          datasourceRef: { uid: 'prom-1', type: 'prometheus', name: 'Prom' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'db_pool_connections_active' }],
          transformationsCount: 0,
          unit: 'none',
          thresholdsSummary: 'base:green, 80:yellow, 95:red',
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [poolFrame],
          dataSummary: {
            frameCount: 1,
            totalRows: 5,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: ['pool:value'],
            numericStats: [{ fieldName: 'pool:value {namespace="prod-payments"}', min: 25, max: 98.7, p95: 97.5, mean: 62, latest: 58.3, stdDev: 30, count: 5 }],
            sampleRows: [],
          },
        },
        {
          id: 1,
          title: 'HTTP 5xx Error Rate',
          type: 'timeseries',
          datasourceRef: { uid: 'prom-1', type: 'prometheus', name: 'Prom' },
          targets: [{ refId: 'A', datasourceUid: 'prom-1', datasourceType: 'prometheus', rawExpr: 'sum(rate(http_requests_total{status=~"5.."}[5m]))' }],
          transformationsCount: 0,
          unit: 'reqps',
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [poolFrame],
          dataSummary: {
            frameCount: 1,
            totalRows: 5,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: ['err:value'],
            numericStats: [{ fieldName: 'err:value', min: 0.1, max: 14.6, mean: 5.2, latest: 6.67, stdDev: 4.1, count: 5 }],
            sampleRows: [],
          },
        },
      ],
      collectedAt: new Date().toISOString(),
    };

    const singlePanelRes = analyzeDashboardSnapshot({ ...snap, panels: [snap.panels[0]] }, { includeCoverageGaps: false });
    expect(singlePanelRes.coverageGaps).toHaveLength(0);
    expect(singlePanelRes.findings.some((f) => f.severity === 'critical' && f.title.includes('threshold breached'))).toBe(true);
    expect(singlePanelRes.healthScore.grade).toBe('critical');
    const poolFallback = buildDeterministicDiagnosticOutput(singlePanelRes);
    expect(poolFallback.rootCauseHypotheses[0]?.statement).not.toContain('Disk/volume');

    const fullRes = analyzeDashboardSnapshot(snap);
    expect(fullRes.findings.some((f) => f.category === 'error_rate')).toBe(true);
  });

  it('does not treat log status_code document fields as numeric metric error rates', () => {
    const logSnap: DashboardSnapshot = {
      uid: 'otel-logs-dash',
      title: 'OTel Orders Outage',
      tags: [],
      timeRange: { from: 'now-1h', to: 'now' },
      variables: [],
      annotations: [],
      panels: [
        {
          id: 5,
          title: 'OpenSearch OTel Error Logs',
          type: 'logs',
          datasourceRef: { uid: 'opensearch-otel', type: 'grafana-opensearch-datasource', name: 'OpenSearch OTel Logs' },
          targets: [{ refId: 'A', datasourceUid: 'opensearch-otel', datasourceType: 'grafana-opensearch-datasource', rawExpr: 'severityText:ERROR' }],
          transformationsCount: 0,
          timeRange: { from: 'now-1h', to: 'now' },
          executionStatus: 'ok',
          queryErrors: [],
          frames: [],
          dataSummary: {
            frameCount: 1,
            totalRows: 66,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: ['@timestamp', 'body', 'attributes.http.response.status_code'],
            numericStats: [
              { fieldName: 'attributes.http.response.status_code', min: 500, max: 503, mean: 502.5, latest: 503, stdDev: 1.1, count: 20 },
            ],
            sampleRows: [],
          },
        },
      ],
      collectedAt: new Date().toISOString(),
    };

    const res = analyzeDashboardSnapshot(logSnap, { includeCoverageGaps: false });
    expect(res.findings.some((f) => f.category === 'error_rate')).toBe(false);
    const fallback = buildDeterministicDiagnosticOutput(res);
    expect(fallback.unknownInformation.some((u) => u.includes('Loki logs were not attached'))).toBe(false);
  });
});
