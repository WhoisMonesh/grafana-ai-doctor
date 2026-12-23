import {
  DashboardSnapshot,
  GrafanaAlertSnapshot,
  LogsAnalysisResult,
  RcaInvestigationResult,
  RcaStepRecord,
  RootCauseStatus,
  TelemetryCollectionMetadata,
  TraceAnalysisResult,
} from '../../types';
import { collectDashboardSnapshot } from '../../services/dashboard/dashboardCollector';
import { resolveTimeRangeMs } from '../../services/datasource/datasourceService';
import { buildCorrelatedEvidence } from '../../services/correlation/correlationEngine';
import { buildEmptyCollectionMetadata, evaluateDataFreshness } from '../../services/realtime/telemetryEngine';
import { analyzeDashboardSnapshot } from '../dashboard-analysis/healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../../services/analysis/deterministicFallback';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../anomaly-detection/anomalyEngine';

export interface RunRcaParams {
  dashboardUid: string;
  panelId?: number;
  serviceName?: string;
  entityFilter?: string;
  from: string;
  to: string;
  logsResult?: LogsAnalysisResult;
  tracesResult?: TraceAnalysisResult;
  firingAlerts?: GrafanaAlertSnapshot[];
  signal?: AbortSignal;
}

/**
 * Executes the 10-step structured Root Cause Analysis workflow strictly from real telemetry,
 * multi-candidate baseline selection, and unified Metrics + Logs + Traces correlation.
 */
export async function executeStructuredRcaWorkflow(params: RunRcaParams): Promise<RcaInvestigationResult> {
  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  const investigationId = `rca-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const steps: RcaStepRecord[] = [];
  const entityFilterLower = (params.entityFilter || params.serviceName || '').trim().toLowerCase();

  // Step 1 & 2: Identify affected resource & collect affected window telemetry
  const affectedSnapshot = await collectDashboardSnapshot(params.dashboardUid, {
    executeQueries: true,
    fromOverride: params.from,
    toOverride: params.to,
  });

  const targetPanel = params.panelId
    ? affectedSnapshot.panels.find((p) => p.id === params.panelId)
    : undefined;

  let scopedPanels = targetPanel ? [targetPanel] : affectedSnapshot.panels;
  if (entityFilterLower && !targetPanel) {
    const matchingPanels = scopedPanels.filter(
      (p) =>
        p.title.toLowerCase().includes(entityFilterLower) ||
        p.targets.some((t) => t.rawExpr.toLowerCase().includes(entityFilterLower)) ||
        p.dataSummary.numericStats.some((ns) => ns.fieldName.toLowerCase().includes(entityFilterLower))
    );
    if (matchingPanels.length > 0) {
      scopedPanels = matchingPanels;
    }
  }

  steps.push({
    stepNumber: 1,
    title: 'Identify Affected Service, Dashboard, or Panel',
    status: 'completed',
    summary: targetPanel
      ? `Targeted panel "${targetPanel.title}" (#${targetPanel.id}) in dashboard "${affectedSnapshot.title}" (${affectedSnapshot.uid}).`
      : `Targeted dashboard "${affectedSnapshot.title}" (${affectedSnapshot.uid}) across ${scopedPanels.length} matching panel(s)${entityFilterLower ? ` matching "${params.entityFilter || params.serviceName}"` : ''}.`,
    evidenceRefs: [affectedSnapshot.uid],
  });

  const scopedSnapshot: DashboardSnapshot = { ...affectedSnapshot, panels: scopedPanels };
  const affectedDiag = analyzeDashboardSnapshot(scopedSnapshot);
  steps.push({
    stepNumber: 2,
    title: 'Collect Telemetry & Query Execution Results',
    status: 'completed',
    summary: `Collected ${scopedSnapshot.panels.length} panel execution(s), ${scopedSnapshot.panels.reduce((a, p) => a + p.dataSummary.numericStats.length, 0)} labeled series; observed ${affectedDiag.findings.length} finding(s) and health score ${affectedDiag.healthScore.score}/100.`,
    evidenceRefs: affectedDiag.findings.map((f) => f.id),
  });

  // Step 3 & 4: Evaluate multiple baseline candidates (preceding equal window + 24h same-time-of-day)
  // rather than blindly assuming the immediately preceding window was healthy.
  const { fromMs, toMs } = resolveTimeRangeMs(params.from, params.to);
  const durationMs = Math.max(60_000, toMs - fromMs);
  const prevFromMs = fromMs - durationMs;
  const prevToMs = fromMs;
  const dayAgoFromMs = fromMs - 86_400_000;
  const dayAgoToMs = toMs - 86_400_000;

  steps.push({
    stepNumber: 3,
    title: 'Determine Issue Time Window',
    status: 'completed',
    summary: `Issue window: ${new Date(fromMs).toISOString()} to ${new Date(toMs).toISOString()} (${Math.round(durationMs / 60_000)}m).`,
    evidenceRefs: [],
  });

  const prevBaseline = await collectDashboardSnapshot(params.dashboardUid, {
    executeQueries: true,
    fromOverride: String(prevFromMs),
    toOverride: String(prevToMs),
  });
  const prevDiag = analyzeDashboardSnapshot({
    ...prevBaseline,
    panels: targetPanel ? prevBaseline.panels.filter((p) => p.id === targetPanel.id) : prevBaseline.panels,
  });

  let baselineSnapshot = prevBaseline;
  let baselineFromMs = prevFromMs;
  let baselineToMs = prevToMs;
  let baselineSelectionNote = `Selected immediately preceding window (${Math.round(durationMs / 60_000)}m prior; health=${prevDiag.healthScore.score}/100).`;

  if (prevDiag.healthScore.score < 70 || prevDiag.healthScore.insufficientData) {
    try {
      const dayAgoSnapshot = await collectDashboardSnapshot(params.dashboardUid, {
        executeQueries: true,
        fromOverride: String(dayAgoFromMs),
        toOverride: String(dayAgoToMs),
      });
      const dayAgoDiag = analyzeDashboardSnapshot({
        ...dayAgoSnapshot,
        panels: targetPanel ? dayAgoSnapshot.panels.filter((p) => p.id === targetPanel.id) : dayAgoSnapshot.panels,
      });
      if (!dayAgoDiag.healthScore.insufficientData && dayAgoDiag.healthScore.score > prevDiag.healthScore.score) {
        baselineSnapshot = dayAgoSnapshot;
        baselineFromMs = dayAgoFromMs;
        baselineToMs = dayAgoToMs;
        baselineSelectionNote = `Preceding window had active degradation (score ${prevDiag.healthScore.score}/100); switched baseline to -24h same-time-of-day window (score ${dayAgoDiag.healthScore.score}/100).`;
      } else {
        baselineSelectionNote = `Preceding window scored ${prevDiag.healthScore.score}/100 and -24h window scored ${dayAgoDiag.healthScore.score}/100; retaining preceding window with caveat.`;
      }
    } catch {
      baselineSelectionNote = `Preceding window scored ${prevDiag.healthScore.score}/100 (-24h candidate unavailable).`;
    }
  }

  const rawComparisons: RcaInvestigationResult['baselineComparisons'] = [];
  for (const p of scopedSnapshot.panels) {
    const basePanel = baselineSnapshot.panels.find((bp) => bp.id === p.id);
    for (const curStat of p.dataSummary.numericStats) {
      if (entityFilterLower && p.dataSummary.numericStats.length > 1) {
        const matchSeries =
          curStat.fieldName.toLowerCase().includes(entityFilterLower) ||
          p.title.toLowerCase().includes(entityFilterLower);
        if (!matchSeries && (curStat.latest ?? 0) < 85) {
          continue;
        }
      }

      const baseStat =
        basePanel?.dataSummary.numericStats.find((bs) => bs.fieldName === curStat.fieldName) ??
        (p.dataSummary.numericStats.length === 1 ? basePanel?.dataSummary.numericStats[0] : undefined);

      if (curStat.mean !== null) {
        const baseMean = baseStat?.mean ?? null;
        const changePct =
          baseMean !== null && baseMean !== 0
            ? Number((((curStat.mean - baseMean) / Math.abs(baseMean)) * 100).toFixed(2))
            : null;
        const seriesCtxLower = `${p.title} ${curStat.fieldName} ${p.unit || ''}`.toLowerCase();
        const isLatencyOrTrace =
          p.type === 'traces' ||
          p.unit === 'ms' ||
          p.unit === 's' ||
          /latency|duration|response_time|p95|p99|trace|span/.test(seriesCtxLower);
        const isFreeMetric = /\bfree\b|\bavail(able)?\b|\bremaining\b/.test(seriesCtxLower) && !/\bused\b/.test(seriesCtxLower);
        const isResourceSeries =
          !isLatencyOrTrace &&
          !isFreeMetric &&
          (p.unit === 'percent' ||
            /cpu|mem|ram|disk|fs|filesystem|volume|drive|mount|storage|space|saturation|util|pool|conn/.test(seriesCtxLower));
        const satNote =
          isResourceSeries && curStat.latest !== null && curStat.latest >= 95 && curStat.latest <= 100.5
            ? `CRITICAL saturation (${curStat.latest})`
            : isResourceSeries && curStat.latest !== null && curStat.latest >= 85 && curStat.latest <= 100.5
              ? `High utilization (${curStat.latest})`
              : changePct !== null && Math.abs(changePct) >= 25
                ? `Significant shift (${changePct > 0 ? '+' : ''}${changePct}%) vs baseline`
                : 'Within nominal baseline range';

        rawComparisons.push({
          metricOrPanel: `${p.title} :: ${curStat.fieldName}`,
          baselineMean: baseMean,
          affectedMean: curStat.mean,
          changePercent: changePct,
          note: satNote,
        });
      }
    }
  }

  // Prioritize critical/saturated and largest relative shifts so important entities like Z: drive stay at top
  const baselineComparisons = rawComparisons
    .sort((a, b) => {
      const aHot = a.note.startsWith('CRITICAL') ? 2 : a.note.startsWith('High') ? 1 : 0;
      const bHot = b.note.startsWith('CRITICAL') ? 2 : b.note.startsWith('High') ? 1 : 0;
      if (aHot !== bHot) {
        return bHot - aHot;
      }
      return Math.abs(b.changePercent ?? 0) - Math.abs(a.changePercent ?? 0);
    })
    .slice(0, 25);

  steps.push({
    stepNumber: 4,
    title: 'Compare Affected Period Against Baseline',
    status: 'completed',
    summary: `Compared ${baselineComparisons.length} labeled numeric series against preceding baseline window (${new Date(baselineFromMs).toISOString()}..${new Date(baselineToMs).toISOString()}).`,
    evidenceRefs: baselineComparisons.map((b) => b.metricOrPanel),
  });

  // Step 5: Investigate related metrics, logs, and traces + statistical & saturation anomalies
  const anomalyList = scopedSnapshot.panels.flatMap((p) =>
    detectAnomaliesInFrames(p.frames, getAnomalyConfig('medium', Math.round(durationMs / 60_000)), p.title, p.unit)
  );
  const crossSignalNotes: string[] = [];
  if (anomalyList.length > 0) {
    crossSignalNotes.push(`${anomalyList.length} statistical/saturation anomalies detected across series.`);
  }
  if (params.logsResult) {
    crossSignalNotes.push(
      `${params.logsResult.datasourceName || 'Log telemetry'} (${params.logsResult.totalLinesAnalyzed} lines): ${params.logsResult.errorLineCount} error/warn lines grouped into ${params.logsResult.clusters.length} pattern(s).`
    );
  }
  if (params.tracesResult) {
    crossSignalNotes.push(
      `Tempo traces (${params.tracesResult.tracesAnalyzed} traces): ${params.tracesResult.failedTracesCount} failed trace(s), ${params.tracesResult.spanIssues.length} slow/error span(s).`
    );
  }
  const activeAlerts = params.firingAlerts ?? [];
  if (activeAlerts.length > 0) {
    crossSignalNotes.push(`Grafana Unified Alerting: ${activeAlerts.length} currently firing alert(s).`);
  }

  steps.push({
    stepNumber: 5,
    title: 'Investigate Related Metrics, Logs, and Traces',
    status: crossSignalNotes.length > 0 ? 'completed' : 'unavailable',
    summary:
      crossSignalNotes.length > 0
        ? crossSignalNotes.join(' ')
        : 'No supplementary Logs/Traces data sources matched or configured; analysis grounded in panel metrics, labels, and statistical checks.',
    evidenceRefs: anomalyList.map((a) => a.id),
  });

  // Step 6-7: Build Unified Evidence Registry & Cross-Signal Correlation Engine
  const panelContext = scopedSnapshot.panels.map((p) => ({
    panelTitle: p.title,
    datasourceUid: p.targets[0]?.datasourceUid,
    summaryText: p.queryErrors.length > 0
      ? `Query errors: ${p.queryErrors.join('; ')}`
      : p.dataSummary.numericStats[0]
        ? `Series ${p.dataSummary.numericStats[0].fieldName} latest=${p.dataSummary.numericStats[0].latest} max=${p.dataSummary.numericStats[0].max}`
        : `Rows=${p.dataSummary.totalRows}`,
  }));

  const correlationOutput = buildCorrelatedEvidence({
    timeRange: { from: params.from, to: params.to },
    logsResult: params.logsResult,
    tracesResult: params.tracesResult,
    anomalies: anomalyList,
    panelContext,
  });

  // Step 8-10: Synthesize evidence-supported root causes, rank hypotheses, remediations, verification, and report
  const structuredDiagnosis = buildDeterministicDiagnosticOutput(
    affectedDiag,
    `Structured 10-step RCA evidence synthesis complete (${correlationOutput.evidenceRecords.length} evidence records, ${correlationOutput.correlationLinks.length} cross-signal correlations).`,
    {
      anomalies: anomalyList,
      logsResult: params.logsResult,
      tracesResult: params.tracesResult,
      entityFilter: params.entityFilter || params.serviceName,
    }
  );

  for (const comp of baselineComparisons.slice(0, 8)) {
    if (comp.note.startsWith('CRITICAL') || comp.note.startsWith('High') || (comp.changePercent !== null && Math.abs(comp.changePercent) >= 25)) {
      structuredDiagnosis.confirmedObservations.push(
        `Baseline vs affected for ${comp.metricOrPanel}: baseline mean=${comp.baselineMean ?? 'N/A'}, affected mean=${comp.affectedMean}${comp.changePercent !== null ? ` (${comp.changePercent > 0 ? '+' : ''}${comp.changePercent}%)` : ''} [${comp.note}].`
      );
    }
  }
  for (const alert of activeAlerts.slice(0, 6)) {
    const labelStr = Object.entries(alert.labels)
      .filter(([k]) => k !== 'alertname')
      .slice(0, 4)
      .map(([k, v]) => `${k}="${v}"`)
      .join(', ');
    structuredDiagnosis.confirmedObservations.push(
      `Firing Alert "${alert.name}" (${alert.severity}) [${labelStr || 'active'}]: ${alert.summary || 'Active since ' + alert.startsAt}`
    );
  }

  steps.push(
    {
      stepNumber: 6,
      title: 'Identify Evidence-Supported Root-Cause Candidates',
      status: 'completed',
      summary: `Identified ${structuredDiagnosis.rootCauseHypotheses.length} evidence-backed candidate(s) and ${structuredDiagnosis.detectedIssues.length} issue(s).`,
      evidenceRefs: [],
    },
    {
      stepNumber: 7,
      title: 'Rank Hypotheses by Evidence Strength',
      status: 'completed',
      summary: structuredDiagnosis.rootCauseHypotheses[0]?.statement || 'No critical root-cause failures required ranking.',
      evidenceRefs: [],
    },
    {
      stepNumber: 8,
      title: 'Generate Recommended Read-Only Fixes',
      status: 'completed',
      summary: `Prepared ${structuredDiagnosis.recommendedFixes.length} categorized advisory action(s).`,
      evidenceRefs: [],
    },
    {
      stepNumber: 9,
      title: 'Define Verification Procedures',
      status: 'completed',
      summary: `Defined ${structuredDiagnosis.verificationSteps.length} verification check(s).`,
      evidenceRefs: [],
    },
    {
      stepNumber: 10,
      title: 'Produce Structured Incident Report',
      status: 'completed',
      summary: `Investigation ${investigationId} ready for review, LLM enrichment, and export.`,
      evidenceRefs: [investigationId],
    }
  );

  const allFrames = scopedSnapshot.panels.flatMap((p) => p.frames);
  const allErrors = scopedSnapshot.panels.flatMap((p) => p.queryErrors);
  const freshness = evaluateDataFreshness(allFrames, params.from, params.to, allErrors);
  const missingSignals: string[] = [];
  if (!params.logsResult) {
    missingSignals.push('Log telemetry (not queried or unavailable)');
  }
  if (!params.tracesResult) {
    missingSignals.push('Distributed traces (not queried or unavailable)');
  }
  const collectionMetadata: TelemetryCollectionMetadata = buildEmptyCollectionMetadata({
    collectedAt: startedAt,
    queryDurationMs: Date.now() - startMs,
    freshnessStatus: freshness.status,
    latestSampleAgeSec: freshness.latestSampleAgeSec,
    sampled: Boolean(params.logsResult?.sampledDisclosure),
    samplingNote: params.logsResult?.sampledDisclosure,
    missingSignals,
    errors: allErrors.slice(0, 10),
  });

  const hasConfirmedEvidence =
    structuredDiagnosis.detectedIssues.some((i) => i.severity === 'critical' || i.severity === 'high') &&
    correlationOutput.correlationLinks.some((c) => c.strength === 'strong');
  const rootCauseStatus: RootCauseStatus =
    correlationOutput.evidenceRecords.length === 0
      ? 'insufficient_evidence'
      : hasConfirmedEvidence
        ? 'strongly_supported_hypothesis'
        : structuredDiagnosis.rootCauseHypotheses.length > 0
          ? 'possible_hypothesis'
          : 'unknown';

  const dataSourceCoverage = [
    `Metrics/Dashboard (${scopedSnapshot.panels.length} panels)`,
    params.logsResult ? `Logs (${params.logsResult.datasourceName})` : 'Logs (unavailable)',
    params.tracesResult ? `Traces (${params.tracesResult.datasourceName})` : 'Traces (unavailable)',
  ];

  const affectedServices = Array.from(
    new Set(
      correlationOutput.evidenceRecords
        .map((e) => e.service)
        .filter((s) => s && s !== 'unknown-service')
    )
  ).slice(0, 15);

  const affectedInfrastructure = Array.from(
    new Set(
      correlationOutput.evidenceRecords
        .map((e) => e.dimensions?.pod || e.dimensions?.node || e.dimensions?.namespace)
        .filter((v): v is string => Boolean(v))
    )
  ).slice(0, 15);

  const firstAbnormalityTime = correlationOutput.timelineEvents[0]?.timestamp ?? startedAt;
  const rollbackConsiderations = [
    'Review recent commits, Helm/Kustomize config changes, or feature flags preceding firstAbnormalityTime before rolling back.',
    'Confirm database schema migrations or queue consumer contract compatibility before downgrading service versions.',
    'This plugin is read-only and performs no automated rollbacks or infrastructure mutations.',
  ];

  return {
    investigationId,
    startedAt,
    completedAt: new Date().toISOString(),
    target: {
      type: targetPanel ? 'panel' : 'dashboard',
      dashboardUid: affectedSnapshot.uid,
      dashboardTitle: affectedSnapshot.title,
      panelId: targetPanel?.id,
      panelTitle: targetPanel?.title,
      serviceName: params.entityFilter || params.serviceName,
    },
    issueWindow: {
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
    },
    baselineWindow: {
      from: new Date(baselineFromMs).toISOString(),
      to: new Date(baselineToMs).toISOString(),
    },
    steps,
    baselineSelectionNote,
    dataSourceCoverage,
    affectedServices,
    affectedInfrastructure,
    failureOrigin: correlationOutput.dependencyGraph.suspectedOriginService,
    failurePropagationPath: correlationOutput.dependencyGraph.propagationPath,
    detectionTime: startedAt,
    firstAbnormalityTime,
    rootCauseStatus,
    rollbackConsiderations,
    baselineComparisons,
    evidenceRegistry: correlationOutput.evidenceRecords,
    correlations: correlationOutput.correlationLinks,
    timeline: correlationOutput.timelineEvents,
    dependencyGraph: correlationOutput.dependencyGraph,
    collectionMetadata,
    structuredDiagnosis,
  };
}
