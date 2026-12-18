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
  });
});
