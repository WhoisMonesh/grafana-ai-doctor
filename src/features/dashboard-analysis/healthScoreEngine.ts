import { getDataSourceSrv } from '@grafana/runtime';
import {
  DashboardDiagnosticResult,
  DashboardHealthScore,
  DashboardSnapshot,
  HealthFactor,
  PanelDiagnosticFinding,
  PanelSnapshot,
  RemediationAction,
  SuggestedQuery,
} from '../../types';
import { lintObservabilityQuery } from '../../utils/queryLinter';

export function analyzeDashboardSnapshot(snapshot: DashboardSnapshot): DashboardDiagnosticResult {
  const findings: PanelDiagnosticFinding[] = [];
  const suggestedQueries: SuggestedQuery[] = [];
  const remediations: RemediationAction[] = [];
  const queryFingerprints = new Map<string, number[]>();

  for (const v of snapshot.variables) {
    if (v.isBroken) {
      findings.push({
        id: `var-${v.name}`,
        panelId: 0,
        panelTitle: `Dashboard Variable: $${v.name}`,
        severity: 'high',
        category: 'datasource_config',
        title: `Broken dashboard variable $${v.name}`,
        evidence: v.issueReason || `Variable "${v.name}" has ${v.optionCount} options.`,
        recommendation: `Inspect the variable query and data source for "$${v.name}" in Dashboard Settings -> Variables.`,
      });
    }
  }

  for (const panel of snapshot.panels) {
    const panelFindings = inspectPanel(panel);
    findings.push(...panelFindings);

    for (const pf of panelFindings) {
      if (pf.suggestedQuery) {
        suggestedQueries.push({
          label: `${panel.title} (${pf.category})`,
          datasourceType: panel.datasourceRef?.type || 'prometheus',
          query: pf.suggestedQuery,
          purpose: pf.recommendation,
        });
      }
    }

    for (const target of panel.targets) {
      const normExpr = target.rawExpr.trim().replace(/\s+/g, ' ');
      if (normExpr.length > 0) {
        const key = `${target.datasourceUid || 'default'}::${normExpr}`;
        const list = queryFingerprints.get(key) ?? [];
        list.push(panel.id);
        queryFingerprints.set(key, list);
      }
    }
  }

  const redundantPanelGroups: string[] = [];
  for (const [key, panelIds] of queryFingerprints.entries()) {
    const uniqueIds = Array.from(new Set(panelIds));
    if (uniqueIds.length > 1) {
      const exprPreview = key.split('::')[1]?.slice(0, 80) ?? '';
      redundantPanelGroups.push(`Panels [${uniqueIds.join(', ')}] share identical query "${exprPreview}"`);
      findings.push({
        id: `redundant-${uniqueIds.join('-')}`,
        panelId: uniqueIds[0],
        panelTitle: `Panels ${uniqueIds.join(', ')}`,
        severity: 'low',
        category: 'redundant_panel',
        title: `Potentially redundant panels (${uniqueIds.length} panels run identical query)`,
        evidence: `Panels ${uniqueIds.join(', ')} execute the same expression "${exprPreview}".`,
        recommendation: 'Consolidate duplicate visualizations or differentiate transformations/aggregations.',
      });
    }
  }

  const coverageGaps = detectCoverageGaps(snapshot.panels);
  for (let i = 0; i < coverageGaps.length; i++) {
    findings.push({
      id: `coverage-gap-${i + 1}`,
      panelId: 0,
      panelTitle: 'Dashboard Coverage',
      severity: 'info',
      category: 'coverage_gap',
      title: 'Observability coverage gap detected',
      evidence: coverageGaps[i],
      recommendation: 'Consider adding dedicated Golden Signal panels (request rate, error rate, latency, saturation) for complete triage.',
    });
  }

  for (const f of findings) {
    if (f.severity === 'critical' || f.severity === 'high' || f.severity === 'medium') {
      remediations.push({
        id: `rem-${f.id}`,
        title: f.title,
        category: f.category === 'datasource_config' ? 'requires_admin_approval' : 'recommended',
        affectedComponent: f.panelTitle,
        rationale: f.evidence,
        steps: [f.recommendation],
        exampleQueryOrConfig: f.suggestedQuery,
        risk: 'Low — read-only query/panel configuration review.',
        verificationProcedure: `Verify panel "${f.panelTitle}" returns expected non-error frames over ${snapshot.timeRange.from} to ${snapshot.timeRange.to}.`,
      });
    }
  }

  const healthScore = computeExplainableHealthScore(snapshot, findings, coverageGaps);

  return {
    snapshot,
    healthScore,
    findings,
    coverageGaps,
    redundantPanelGroups,
    remediations,
    suggestedQueries,
  };
}

export function inspectPanel(panel: PanelSnapshot): PanelDiagnosticFinding[] {
  const findings: PanelDiagnosticFinding[] = [];
  const dsType = panel.datasourceRef?.type;

  // 1. Data source configuration check
  if (panel.targets.length > 0 && panel.datasourceRef?.uid && !panel.datasourceRef.uid.startsWith('$')) {
    try {
      const settings = getDataSourceSrv().getInstanceSettings(panel.datasourceRef.uid);
      if (!settings) {
        findings.push({
          id: `p-${panel.id}-missing-ds`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: 'critical',
          category: 'datasource_config',
          title: 'Referenced data source not found or inaccessible',
          evidence: `Datasource UID "${panel.datasourceRef.uid}" could not be resolved via Grafana DataSourceSrv.`,
          recommendation: 'Update panel data source to a valid configured data source or verify user permissions.',
        });
      }
    } catch {
      // Ignore if datasource lookup throws in isolated test context
    }
  }

  // 2. Query failure check
  if (panel.queryErrors.length > 0 || panel.executionStatus === 'error') {
    findings.push({
      id: `p-${panel.id}-query-err`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: 'critical',
      category: 'query_failure',
      title: 'Panel query execution failed',
      evidence: panel.queryErrors.join(' | ') || 'Query returned error status.',
      recommendation: 'Inspect query syntax, data source connectivity, and time range alignment.',
    });
  }

  // 3. Static PromQL / LogQL linting
  for (const target of panel.targets) {
    const lintIssues = lintObservabilityQuery(target.datasourceType || dsType, target.rawExpr);
    for (const issue of lintIssues) {
      findings.push({
        id: `p-${panel.id}-${target.refId}-${issue.code}`,
        panelId: panel.id,
        panelTitle: panel.title,
        severity: issue.severity,
        category: (target.datasourceType || dsType || '').includes('loki') ? 'logql_issue' : 'promql_issue',
        title: `Query ${target.refId}: ${issue.code.replace(/_/g, ' ').toLowerCase()}`,
        evidence: `${issue.message} Expression: "${target.rawExpr.slice(0, 120)}"`,
        recommendation: issue.suggestion,
        suggestedQuery: issue.rewrittenQuery,
      });
    }
  }

  // 4. Empty or missing telemetry check
  if (panel.executionStatus === 'empty' || (panel.executionStatus === 'ok' && panel.dataSummary.totalRows === 0)) {
    findings.push({
      id: `p-${panel.id}-empty`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: 'medium',
      category: 'empty_data',
      title: 'Panel returned no data points',
      evidence: `Executed ${panel.targets.length} query target(s) over ${panel.timeRange.from}..${panel.timeRange.to} with 0 rows returned.`,
      recommendation: 'Verify metric/label names, selected dashboard variables, scrape target availability, or widen the time range.',
    });
  }

  // 5. Unexpected null / NaN values
  if (panel.dataSummary.nullValueCount > 0 || panel.dataSummary.nanValueCount > 0) {
    findings.push({
      id: `p-${panel.id}-nulls`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: panel.dataSummary.nanValueCount > 0 ? 'medium' : 'low',
      category: 'null_values',
      title: 'Panel frames contain null or NaN values',
      evidence: `Observed ${panel.dataSummary.nullValueCount} null and ${panel.dataSummary.nanValueCount} NaN cell(s) across ${panel.dataSummary.totalRows} rows.`,
      recommendation: 'Check division-by-zero in queries (add `> 0` denominator guards or `or vector(0)`) and scrape gaps.',
    });
  }

  // 6. Statistical spikes, saturation, elevated errors, abnormal latency from actual numeric series
  const titleLower = panel.title.toLowerCase();
  for (const stat of panel.dataSummary.numericStats) {
    if (stat.latest !== null && stat.mean !== null && stat.stdDev !== null && stat.stdDev > 0 && stat.count >= 5) {
      const z = Math.abs((stat.latest - stat.mean) / stat.stdDev);
      if (z >= 3.0) {
        findings.push({
          id: `p-${panel.id}-spike-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: z >= 4.5 ? 'high' : 'medium',
          category: 'latency',
          title: `Sudden metric change detected in "${stat.fieldName}"`,
          evidence: `Latest value (${stat.latest}) deviates ${z.toFixed(2)}σ from series mean (${stat.mean}, σ=${stat.stdDev}).`,
          recommendation: 'Correlate the change timestamp with recent deployments, traffic shifts, and error logs.',
        });
      }
    }

    if (stat.latest !== null) {
      if ((/cpu|mem|disk|saturation|util/i.test(titleLower) || panel.unit === 'percent') && stat.latest >= 85) {
        findings.push({
          id: `p-${panel.id}-sat-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: stat.latest >= 95 ? 'critical' : 'high',
          category: 'saturation',
          title: `Resource saturation warning (${stat.latest}${panel.unit === 'percent' ? '%' : ''})`,
          evidence: `Series "${stat.fieldName}" latest observed value is ${stat.latest} (max=${stat.max}).`,
          recommendation: 'Inspect top consumers, pod resource limits, or scaling headroom immediately.',
        });
      }

      if (/error|5xx|fail/i.test(titleLower) && panel.unit === 'percent' && stat.latest > 1) {
        findings.push({
          id: `p-${panel.id}-err-rate-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: stat.latest >= 5 ? 'critical' : 'high',
          category: 'error_rate',
          title: `Elevated error rate (${stat.latest}%)`,
          evidence: `Error-rate series "${stat.fieldName}" latest value is ${stat.latest}% (mean=${stat.mean}%).`,
          recommendation: 'Investigate upstream logs and failed trace spans during the affected window.',
        });
      }

      if (/latency|duration|p95|p99|response time/i.test(titleLower)) {
        const isHighMs = panel.unit === 'ms' && stat.latest > 1000;
        const isHighSec = (panel.unit === 's' || !panel.unit) && stat.latest > 1 && stat.latest < 600;
        if (isHighMs || isHighSec) {
          findings.push({
            id: `p-${panel.id}-latency-${stat.fieldName}`,
            panelId: panel.id,
            panelTitle: panel.title,
            severity: 'high',
            category: 'latency',
            title: `Abnormal latency observed (${stat.latest} ${panel.unit || 'units'})`,
            evidence: `Series "${stat.fieldName}" latest=${stat.latest}, max=${stat.max}, mean=${stat.mean}.`,
            recommendation: 'Drill down into Tempo slow spans, downstream DB queries, and CPU throttling.',
          });
        }
      }
    }
  }

  // 7. Visualization & threshold hygiene checks
  if ((panel.type === 'piechart' || panel.type === 'stat') && panel.dataSummary.frameCount > 8) {
    findings.push({
      id: `p-${panel.id}-viz`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: 'low',
      category: 'visualization_config',
      title: `Potentially crowded ${panel.type} visualization`,
      evidence: `Panel renders ${panel.dataSummary.frameCount} separate series inside a ${panel.type} panel.`,
      recommendation: 'Consider switching to a Time series / Bar gauge panel or applying `topk(5, ...)` to reduce visual clutter.',
    });
  }

  if (panel.unit === 'percent' && panel.thresholdsSummary) {
    const thresholdNums = panel.thresholdsSummary
      .split(',')
      .map((s) => Number(s.split(':')[0]))
      .filter((n) => !Number.isNaN(n));
    if (thresholdNums.some((n) => n > 100 || n < 0)) {
      findings.push({
        id: `p-${panel.id}-threshold`,
        panelId: panel.id,
        panelTitle: panel.title,
        severity: 'medium',
        category: 'threshold_config',
        title: 'Threshold configuration mismatch with percent unit',
        evidence: `Panel uses unit "percent" (0–100) with threshold values [${thresholdNums.join(', ')}].`,
        recommendation: 'Align threshold values to 0–100 or change unit to "percentunit" (0.0–1.0) if ratios are returned.',
      });
    }
  }

  return findings;
}

function detectCoverageGaps(panels: PanelSnapshot[]): string[] {
  if (panels.length === 0) {
    return ['Dashboard contains zero panels.'];
  }
  const titles = panels.map((p) => `${p.title} ${p.targets.map((t) => t.rawExpr).join(' ')}`.toLowerCase()).join(' | ');
  const gaps: string[] = [];

  if (!/error|5xx|fail|exception/.test(titles)) {
    gaps.push('No explicit error-rate or failure panel detected on this dashboard.');
  }
  if (!/latency|duration|p95|p99|response/.test(titles)) {
    gaps.push('No latency / response-time (e.g. P95/P99) panel detected on this dashboard.');
  }
  if (!/cpu|memory|mem|disk|saturation|pool|connection/.test(titles)) {
    gaps.push('No resource saturation (CPU, memory, disk, or pool usage) panel detected.');
  }
  return gaps;
}

export function computeExplainableHealthScore(
  snapshot: DashboardSnapshot,
  findings: PanelDiagnosticFinding[],
  coverageGaps: string[]
): DashboardHealthScore {
  const totalPanels = Math.max(1, snapshot.panels.length);

  const queryFailures = findings.filter((f) => f.category === 'query_failure' || f.severity === 'critical').length;
  const queryReliabilityDeduction = Math.min(30, queryFailures * 10);

  const emptyOrBroken = findings.filter((f) => f.category === 'empty_data' || f.category === 'null_values' || f.category === 'datasource_config').length;
  const dataAvailabilityDeduction = Math.min(25, Math.round((emptyOrBroken / totalPanels) * 25));

  const anomalyOrError = findings.filter((f) => f.category === 'error_rate' || f.category === 'latency').length;
  const anomalyDeduction = Math.min(20, anomalyOrError * 8);

  const saturationCount = findings.filter((f) => f.category === 'saturation').length;
  const saturationDeduction = Math.min(15, saturationCount * 8);

  const hygieneIssues = findings.filter(
    (f) => f.category === 'promql_issue' || f.category === 'logql_issue' || f.category === 'threshold_config' || f.category === 'redundant_panel'
  ).length;
  const coverageDeduction = Math.min(10, coverageGaps.length * 2 + hygieneIssues * 2);

  const factors: HealthFactor[] = [
    {
      name: 'Query Execution Reliability',
      weight: 30,
      score: 30 - queryReliabilityDeduction,
      deduction: queryReliabilityDeduction,
      explanation: `${queryFailures} critical/query execution failure(s) across ${snapshot.panels.length} panel(s).`,
    },
    {
      name: 'Data Availability & Variables',
      weight: 25,
      score: 25 - dataAvailabilityDeduction,
      deduction: dataAvailabilityDeduction,
      explanation: `${emptyOrBroken} empty/null/broken-variable or unresolved-datasource finding(s).`,
    },
    {
      name: 'Error & Latency Anomalies',
      weight: 20,
      score: 20 - anomalyDeduction,
      deduction: anomalyDeduction,
      explanation: `${anomalyOrError} elevated error-rate or latency deviation signal(s) observed.`,
    },
    {
      name: 'Resource Saturation',
      weight: 15,
      score: 15 - saturationDeduction,
      deduction: saturationDeduction,
      explanation: `${saturationCount} resource saturation warning(s) (>=85% utilization).`,
    },
    {
      name: 'Observability Coverage & Hygiene',
      weight: 10,
      score: 10 - coverageDeduction,
      deduction: coverageDeduction,
      explanation: `${coverageGaps.length} coverage gap(s) and ${hygieneIssues} query/threshold hygiene issue(s).`,
    },
  ];

  const totalScore = Math.max(0, Math.min(100, factors.reduce((sum, f) => sum + f.score, 0)));
  const grade: DashboardHealthScore['grade'] =
    totalScore >= 80 ? 'healthy' : totalScore >= 55 ? 'degraded' : 'critical';

  return {
    score: totalScore,
    grade,
    disclaimer:
      'Explainable observability diagnostic score computed strictly from collected dashboard query execution, data completeness, statistical anomalies, saturation signals, and panel coverage — not a direct SLA/service-uptime measurement.',
    factors,
  };
}
