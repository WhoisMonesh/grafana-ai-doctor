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
});
