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

export function analyzeDashboardSnapshot(
  snapshot: DashboardSnapshot,
  options: { includeCoverageGaps?: boolean } = {}
): DashboardDiagnosticResult {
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

  const coverageGaps = options.includeCoverageGaps === false ? [] : detectCoverageGaps(snapshot.panels);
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

  // 1. Data source configuration check (ignore virtual Grafana built-ins like __expr__, grafana, Mixed)
  if (
    panel.targets.length > 0 &&
    panel.datasourceRef?.uid &&
    !panel.datasourceRef.uid.startsWith('$') &&
    panel.datasourceRef.uid !== '__expr__' &&
    panel.datasourceRef.uid !== '-- Mixed --' &&
    panel.datasourceRef.uid !== 'grafana'
  ) {
    try {
      const settings = getDataSourceSrv().getInstanceSettings(panel.datasourceRef.uid);
      if (!settings && panel.dataSummary.totalRows === 0) {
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

  // 2. Query failure check — never report CRITICAL failure when the panel actually returned telemetry frames/rows!
  if (panel.executionStatus === 'error' && panel.dataSummary.totalRows === 0 && panel.frames.length === 0) {
    findings.push({
      id: `p-${panel.id}-query-err`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: 'critical',
      category: 'query_failure',
      title: 'Panel query execution failed',
      evidence: panel.queryErrors.join(' | ') || 'Query returned error status with no data frames.',
      recommendation: 'Inspect query syntax, template variables, data source connectivity, and time range alignment.',
    });
  } else if (panel.partialQueryWarnings && panel.partialQueryWarnings.length > 0) {
    findings.push({
      id: `p-${panel.id}-partial-warn`,
      panelId: panel.id,
      panelTitle: panel.title,
      severity: 'low',
      category: 'datasource_config',
      title: 'Secondary target warning while panel returned data',
      evidence: `Panel returned ${panel.dataSummary.totalRows} rows cleanly, with secondary target warning(s): ${panel.partialQueryWarnings.join(' | ')}`,
      recommendation: 'Verify disabled/expression targets in the panel query editor if a specific query ref is failing.',
    });
  }

  // 3. Static PromQL / LogQL linting (skip hidden targets)
  for (const target of panel.targets) {
    if (target.hidden) {
      continue;
    }
    // Skip empty_query lint if target uses a structured builder payload
    if (
      !target.rawExpr.trim() &&
      target.rawTarget &&
      (target.rawTarget.metricName ||
        target.rawTarget.queryType ||
        target.rawTarget.bucket ||
        target.rawTarget.measurement ||
        target.rawTarget.type)
    ) {
      continue;
    }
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
  // Skip raw logs/traces viewer panels so document attributes like http.response.status_code=503 are not misread as metric rates.
  const titleLower = panel.title.toLowerCase();
  const isRawLogsOrTracesViewer = panel.type === 'logs' || panel.type === 'traces';
  for (const stat of isRawLogsOrTracesViewer ? [] : panel.dataSummary.numericStats) {
    if (/(?:status_code|http_status|\.port$|\.pid$)/i.test(stat.fieldName)) {
      continue;
    }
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
      const seriesIdentity = stat.fieldName;
      const contextText = `${titleLower} ${seriesIdentity.toLowerCase()} ${panel.targets.map((t) => t.rawExpr.toLowerCase()).join(' ')}`;
      const isPercentUnit = panel.unit === 'percent';
      const isPercentRatio = panel.unit === 'percentunit';
      const pctVal = isPercentRatio && stat.latest <= 1.05 ? Number((stat.latest * 100).toFixed(2)) : stat.latest;
      const peakPctVal =
        stat.max !== null ? (isPercentRatio && stat.max <= 1.05 ? Number((stat.max * 100).toFixed(2)) : stat.max) : pctVal;
      const isFreeMetric = /\bfree\b|\bavail(able)?\b|\bremaining\b/i.test(contextText) && !/\bused\b/i.test(contextText);
      const isResourcePanel =
        /cpu|mem|ram|disk|fs|filesystem|volume|drive|mount|storage|space|saturation|util|pool|conn/i.test(contextText) ||
        isPercentUnit ||
        isPercentRatio;

      if (isResourcePanel && isFreeMetric && (isPercentUnit || isPercentRatio || pctVal <= 100) && pctVal <= 15) {
        findings.push({
          id: `p-${panel.id}-free-sat-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: pctVal <= 5 ? 'critical' : 'high',
          category: 'saturation',
          title: `Low free capacity (${pctVal}% remaining) on ${seriesIdentity}`,
          evidence: `Series "${seriesIdentity}" reports ${pctVal}% free capacity (min=${stat.min}, mean=${stat.mean}).`,
          recommendation: `Inspect top space/resource consumers for ${seriesIdentity} immediately (logs, temp files, orphaned snapshots, or volume expansion).`,
        });
      } else if (isResourcePanel && !isFreeMetric && pctVal >= 85 && pctVal <= 100.5) {
        const resourceKind = /\b(?:disk|fs|filesystem|volume|drive|mount|mountpoint|storage|space)\b/i.test(contextText)
          ? 'Disk / Storage'
          : /\b(?:mem|memory|ram|heap|oom)\b/i.test(contextText)
            ? 'Memory'
            : /\b(?:cpu|throttl\w*)\b/i.test(contextText)
              ? 'CPU'
              : /\b(?:pool|conn|connection|db|thread)\b/i.test(contextText)
                ? 'Pool / Connection'
                : 'Resource';
        findings.push({
          id: `p-${panel.id}-sat-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: pctVal >= 95 ? 'critical' : 'high',
          category: 'saturation',
          title: `${resourceKind} saturation (${pctVal}%) on ${seriesIdentity}`,
          evidence: `Series "${seriesIdentity}" latest observed utilization is ${pctVal}% (peak=${peakPctVal}%, mean=${stat.mean}).`,
          recommendation:
            resourceKind === 'Disk / Storage'
              ? `Inspect largest directories, log rotation, WAL/journal growth, and dump files on ${seriesIdentity}; clear stale artifacts or expand the volume.`
              : `Inspect top consumers, container limits, or horizontal/vertical scaling headroom for ${seriesIdentity}.`,
          suggestedQuery: panel.targets[0]?.rawExpr || undefined,
        });
      }

      const panelIsError = /error|5xx|fail/i.test(titleLower);
      if (panelIsError && ((isPercentUnit || isPercentRatio) ? pctVal > 1 : stat.latest > 0.5 || (stat.max ?? 0) >= 2)) {
        const displayVal = isPercentUnit || isPercentRatio ? `${pctVal}%` : `${stat.latest} ${panel.unit || 'errors'}`.trim();
        const isCritErr = isPercentUnit || isPercentRatio ? pctVal >= 5 : (stat.max ?? stat.latest) >= 5 || stat.latest >= 3;
        findings.push({
          id: `p-${panel.id}-err-rate-${stat.fieldName}`,
          panelId: panel.id,
          panelTitle: panel.title,
          severity: isCritErr ? 'critical' : 'high',
          category: 'error_rate',
          title: `Elevated error rate (${displayVal}) on ${seriesIdentity}`,
          evidence: `Error-rate series "${seriesIdentity}" latest=${stat.latest}, max=${stat.max ?? 'N/A'}, mean=${stat.mean}.`,
          recommendation: 'Investigate upstream logs and failed trace spans during the affected window.',
          suggestedQuery: panel.targets[0]?.rawExpr || undefined,
        });
      }

      if (/latency|duration|p95|p99|response time/i.test(titleLower)) {
        const maxVal = stat.max ?? stat.latest;
        const isHighMs = panel.unit === 'ms' && (stat.latest > 500 || maxVal > 1000);
        const isHighSec = (panel.unit === 's' || !panel.unit) && (stat.latest > 0.5 || maxVal >= 1) && stat.latest < 600;
        if (isHighMs || isHighSec) {
          const isCritLat = panel.unit === 'ms' ? maxVal >= 2000 : maxVal >= 1.5;
          findings.push({
            id: `p-${panel.id}-latency-${stat.fieldName}`,
            panelId: panel.id,
            panelTitle: panel.title,
            severity: isCritLat ? 'critical' : 'high',
            category: 'latency',
            title: `Abnormal latency observed (latest=${stat.latest}, max=${maxVal} ${panel.unit || 'units'}) on ${seriesIdentity}`,
            evidence: `Series "${seriesIdentity}" latest=${stat.latest}, p95=${stat.p95 ?? 'N/A'}, max=${stat.max}, mean=${stat.mean}.`,
            recommendation: 'Drill down into Tempo slow spans, downstream DB queries, and CPU throttling.',
            suggestedQuery: panel.targets[0]?.rawExpr || undefined,
          });
        }
      }

      if (panel.thresholdsSummary && !isFreeMetric) {
        const parsedThresholds = panel.thresholdsSummary
          .split(',')
          .map((part) => {
            const [valStr, colorRaw] = part.trim().split(':');
            const val = Number(valStr);
            const color = (colorRaw || '').toLowerCase();
            return Number.isFinite(val) ? { val, color } : null;
          })
          .filter((item): item is { val: number; color: string } => item !== null)
          .sort((a, b) => b.val - a.val);

        const maxObserved = Math.max(stat.latest, stat.max ?? stat.latest);
        const breached = parsedThresholds.find((th) => maxObserved >= th.val);
        const alreadySat = findings.some((f) => f.id === `p-${panel.id}-sat-${stat.fieldName}`);
        if (breached && !alreadySat && (!isPercentUnit || breached.val <= 100)) {
          const isCritThresh = breached.color.includes('red') || breached.color.includes('critical');
          findings.push({
            id: `p-${panel.id}-thresh-breach-${stat.fieldName}`,
            panelId: panel.id,
            panelTitle: panel.title,
            severity: isCritThresh ? 'critical' : 'high',
            category: 'saturation',
            title: `Panel threshold breached (>=${breached.val} ${breached.color}) on ${seriesIdentity}`,
            evidence: `Series "${seriesIdentity}" peaked at ${maxObserved} (p95=${stat.p95 ?? 'N/A'}, latest=${stat.latest}), crossing panel threshold ${breached.val}:${breached.color}.`,
            recommendation: `Inspect service contention/capacity behind "${panel.title}" and verify scaling or connection limits.`,
            suggestedQuery: panel.targets[0]?.rawExpr || undefined,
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
  const panelsWithData = snapshot.panels.filter((p) => p.frames.length > 0 && p.dataSummary.totalRows > 0).length;
  const dataCoveragePercent = snapshot.panels.length > 0 ? Math.round((panelsWithData / totalPanels) * 100) : 0;

  // Deduplicate correlated query/empty/variable symptoms per panel so one broken panel doesn't double-penalize
  const panelsWithQueryFailure = new Set(
    findings.filter((f) => f.category === 'query_failure').map((f) => f.panelId)
  ).size;
  const criticalOtherCount = findings.filter(
    (f) => f.severity === 'critical' && f.category !== 'query_failure'
  ).length;
  const queryReliabilityDeduction = Math.min(30, panelsWithQueryFailure * 10 + criticalOtherCount * 8);

  const panelsWithDataGap = new Set(
    findings
      .filter(
        (f) =>
          (f.category === 'empty_data' || f.category === 'null_values' || f.category === 'datasource_config') &&
          !findings.some((qf) => qf.panelId === f.panelId && qf.category === 'query_failure')
      )
      .map((f) => f.panelId)
  ).size;
  const dataAvailabilityDeduction = Math.min(25, Math.round((panelsWithDataGap / totalPanels) * 25));

  const anomalyOrError = findings.filter((f) => f.category === 'error_rate' || f.category === 'latency').length;
  const anomalyDeduction = Math.min(20, anomalyOrError * 8);

  const saturationCount = findings.filter((f) => f.category === 'saturation').length;
  const saturationDeduction = Math.min(15, saturationCount * 8);

  const hygieneIssues = findings.filter(
    (f) => f.category === 'promql_issue' || f.category === 'logql_issue' || f.category === 'threshold_config' || f.category === 'redundant_panel'
  ).length;
  const coverageDeduction = Math.min(10, coverageGaps.length * 2 + hygieneIssues * 2);

  const unknownComponents: string[] = [];
  if (panelsWithData === 0) {
    unknownComponents.push('All panels returned empty or failed queries — service health cannot be reliably determined.');
  } else if (dataCoveragePercent < 50) {
    unknownComponents.push(`Only ${dataCoveragePercent}% of panels returned telemetry (${panelsWithData}/${snapshot.panels.length}).`);
  }

  const insufficientData = snapshot.panels.length === 0 || (panelsWithData === 0 && panelsWithQueryFailure < snapshot.panels.length);

  const factors: HealthFactor[] = [
    {
      name: 'Query Execution Reliability',
      weight: 30,
      score: 30 - queryReliabilityDeduction,
      deduction: queryReliabilityDeduction,
      explanation: `${panelsWithQueryFailure} panel query failure(s) and ${criticalOtherCount} critical threshold finding(s) across ${snapshot.panels.length} panel(s).`,
    },
    {
      name: 'Data Availability & Variables',
      weight: 25,
      score: 25 - dataAvailabilityDeduction,
      deduction: dataAvailabilityDeduction,
      explanation: `${panelsWithDataGap} additional panel(s) with empty/null data or broken datasource/variables (deduplicated from query failures).`,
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

  const hasCriticalFinding = findings.some((f) => f.severity === 'critical');
  const hasHighFinding = findings.some((f) => f.severity === 'high');
  const rawTotalScore = Math.max(0, Math.min(100, factors.reduce((sum, f) => sum + f.score, 0)));
  const totalScore = insufficientData
    ? rawTotalScore
    : hasCriticalFinding
      ? Math.min(rawTotalScore, 54)
      : hasHighFinding
        ? Math.min(rawTotalScore, 78)
        : rawTotalScore;
  const grade: DashboardHealthScore['grade'] = insufficientData
    ? 'insufficient_data'
    : hasCriticalFinding || totalScore < 55
      ? 'critical'
      : hasHighFinding || totalScore < 80
        ? 'degraded'
        : 'healthy';

  return {
    score: totalScore,
    grade,
    dataCoveragePercent,
    insufficientData,
    freshnessStatus: panelsWithData > 0 ? 'fresh' : snapshot.panels.length === 0 ? 'empty' : 'partial',
    unknownComponents,
    methodology:
      'Weighted additive model (Query 30 + Data 25 + Anomalies 20 + Saturation 15 + Coverage/Hygiene 10) with per-panel correlated-symptom deduplication.',
    disclaimer:
      insufficientData
        ? 'Insufficient data: telemetry coverage is too sparse to treat missing signals as healthy service status.'
        : 'Explainable observability diagnostic score computed strictly from collected dashboard query execution, data completeness, statistical anomalies, saturation signals, and panel coverage — not a direct SLA/service-uptime measurement.',
    factors,
  };
}
