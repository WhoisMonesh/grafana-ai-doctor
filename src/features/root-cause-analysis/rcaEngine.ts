import {
  DashboardSnapshot,
  LogsAnalysisResult,
  RcaInvestigationResult,
  RcaStepRecord,
  TraceAnalysisResult,
} from '../../types';
import { collectDashboardSnapshot } from '../../services/dashboard/dashboardCollector';
import { resolveTimeRangeMs } from '../../services/datasource/datasourceService';
import { analyzeDashboardSnapshot } from '../dashboard-analysis/healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../../services/analysis/deterministicFallback';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../anomaly-detection/anomalyEngine';

export interface RunRcaParams {
  dashboardUid: string;
  panelId?: number;
  serviceName?: string;
  from: string;
  to: string;
  logsResult?: LogsAnalysisResult;
  tracesResult?: TraceAnalysisResult;
}

/**
 * Executes the 10-step structured Root Cause Analysis workflow strictly from real telemetry.
 */
export async function executeStructuredRcaWorkflow(params: RunRcaParams): Promise<RcaInvestigationResult> {
  const startedAt = new Date().toISOString();
  const investigationId = `rca-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const steps: RcaStepRecord[] = [];

  // Step 1 & 2: Identify affected resource & collect affected window telemetry
  const affectedSnapshot = await collectDashboardSnapshot(params.dashboardUid, {
    executeQueries: true,
    fromOverride: params.from,
    toOverride: params.to,
  });

  const targetPanel = params.panelId
    ? affectedSnapshot.panels.find((p) => p.id === params.panelId)
    : undefined;

  steps.push({
    stepNumber: 1,
    title: 'Identify Affected Service, Dashboard, or Panel',
    status: 'completed',
    summary: targetPanel
      ? `Targeted panel "${targetPanel.title}" (#${targetPanel.id}) in dashboard "${affectedSnapshot.title}" (${affectedSnapshot.uid}).`
      : `Targeted dashboard "${affectedSnapshot.title}" (${affectedSnapshot.uid}) across ${affectedSnapshot.panels.length} panels.`,
    evidenceRefs: [affectedSnapshot.uid],
  });

  const scopedSnapshot: DashboardSnapshot = targetPanel
    ? { ...affectedSnapshot, panels: [targetPanel] }
    : affectedSnapshot;

  const affectedDiag = analyzeDashboardSnapshot(scopedSnapshot);
  steps.push({
    stepNumber: 2,
    title: 'Collect Telemetry & Query Execution Results',
    status: 'completed',
    summary: `Collected ${scopedSnapshot.panels.length} panel execution(s); observed ${affectedDiag.findings.length} finding(s) and health score ${affectedDiag.healthScore.score}/100.`,
    evidenceRefs: affectedDiag.findings.map((f) => f.id),
  });

  // Step 3: Determine issue time window & baseline window (immediately preceding equal duration)
  const { fromMs, toMs } = resolveTimeRangeMs(params.from, params.to);
  const durationMs = Math.max(60_000, toMs - fromMs);
  const baselineFromMs = fromMs - durationMs;
  const baselineToMs = fromMs;

  steps.push({
    stepNumber: 3,
    title: 'Determine Issue Time Window',
    status: 'completed',
    summary: `Issue window: ${new Date(fromMs).toISOString()} to ${new Date(toMs).toISOString()} (${Math.round(durationMs / 60_000)}m).`,
    evidenceRefs: [],
  });

  // Step 4: Compare affected period against baseline period
  const baselineSnapshot = await collectDashboardSnapshot(params.dashboardUid, {
    executeQueries: true,
    fromOverride: String(baselineFromMs),
    toOverride: String(baselineToMs),
  });
  const baselineComparisons: RcaInvestigationResult['baselineComparisons'] = [];
  for (const p of scopedSnapshot.panels) {
    const basePanel = baselineSnapshot.panels.find((bp) => bp.id === p.id);
    const curStat = p.dataSummary.numericStats[0];
    const baseStat = basePanel?.dataSummary.numericStats[0];
    if (curStat && baseStat && curStat.mean !== null && baseStat.mean !== null) {
      const changePct =
        baseStat.mean !== 0 ? Number((((curStat.mean - baseStat.mean) / Math.abs(baseStat.mean)) * 100).toFixed(2)) : null;
      baselineComparisons.push({
        metricOrPanel: `${p.title} (${curStat.fieldName})`,
        baselineMean: baseStat.mean,
        affectedMean: curStat.mean,
        changePercent: changePct,
        note:
          changePct !== null && Math.abs(changePct) >= 25
            ? `Significant shift (${changePct > 0 ? '+' : ''}${changePct}%) vs baseline`
            : 'Within nominal baseline range',
      });
    }
  }

  steps.push({
    stepNumber: 4,
    title: 'Compare Affected Period Against Baseline',
    status: 'completed',
    summary: `Compared ${baselineComparisons.length} numeric series against preceding baseline window (${new Date(baselineFromMs).toISOString()}..${new Date(baselineToMs).toISOString()}).`,
    evidenceRefs: baselineComparisons.map((b) => b.metricOrPanel),
  });

  // Step 5: Investigate related metrics, logs, and traces + anomalies
  const anomalyList = scopedSnapshot.panels.flatMap((p) =>
    detectAnomaliesInFrames(p.frames, getAnomalyConfig('medium'), p.title)
  );
  const crossSignalNotes: string[] = [];
  if (anomalyList.length > 0) {
    crossSignalNotes.push(`${anomalyList.length} statistical anomalies detected across numeric time series.`);
  }
  if (params.logsResult) {
    crossSignalNotes.push(
      `Loki logs: ${params.logsResult.errorLineCount} error lines grouped into ${params.logsResult.clusters.length} pattern(s).`
    );
  }
  if (params.tracesResult) {
    crossSignalNotes.push(
      `Tempo traces: ${params.tracesResult.failedTracesCount} failed trace(s), ${params.tracesResult.spanIssues.length} slow/error span(s).`
    );
  }

  steps.push({
    stepNumber: 5,
    title: 'Investigate Related Metrics, Logs, and Traces',
    status: crossSignalNotes.length > 0 ? 'completed' : 'unavailable',
    summary:
      crossSignalNotes.length > 0
        ? crossSignalNotes.join(' ')
        : 'No supplementary Loki/Tempo data sources supplied; analysis grounded in panel metrics and query results.',
    evidenceRefs: anomalyList.map((a) => a.id),
  });

  // Step 6-10: Synthesize evidence-supported root causes, rank hypotheses, remediations, verification, and report
  const structuredDiagnosis = buildDeterministicDiagnosticOutput(
    affectedDiag,
    'Structured 10-step RCA evidence synthesis complete.'
  );

  for (const comp of baselineComparisons) {
    if (comp.changePercent !== null && Math.abs(comp.changePercent) >= 25) {
      structuredDiagnosis.confirmedObservations.push(
        `Baseline comparison for ${comp.metricOrPanel}: baseline mean=${comp.baselineMean}, affected mean=${comp.affectedMean} (${comp.changePercent > 0 ? '+' : ''}${comp.changePercent}%).`
      );
    }
  }
  if (!params.logsResult) {
    structuredDiagnosis.unknownInformation.push('Loki logs were not attached to this RCA run.');
  }
  if (!params.tracesResult) {
    structuredDiagnosis.unknownInformation.push('Tempo distributed traces were not attached to this RCA run.');
  }

  steps.push(
    {
      stepNumber: 6,
      title: 'Identify Evidence-Supported Root-Cause Candidates',
      status: 'completed',
      summary: `Identified ${structuredDiagnosis.rootCauseHypotheses.length} evidence-backed candidate(s).`,
      evidenceRefs: [],
    },
    {
      stepNumber: 7,
      title: 'Rank Hypotheses by Evidence Strength',
      status: 'completed',
      summary: structuredDiagnosis.rootCauseHypotheses[0]?.statement || 'No failing hypotheses required ranking.',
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
      serviceName: params.serviceName,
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
    baselineComparisons,
    structuredDiagnosis,
  };
}
