import {
  ConfidenceLevel,
  DashboardDiagnosticResult,
  DetectedIssue,
  RemediationAction,
  RootCauseHypothesis,
  SeverityLevel,
  StructuredDiagnosticOutput,
  VerificationStep,
} from '../../types';

/**
 * Produces a strictly evidence-backed diagnostic report without LLM access,
 * ensuring graceful degradation when grafana-llm-app is disabled or unconfigured.
 */
export function buildDeterministicDiagnosticOutput(
  result: DashboardDiagnosticResult,
  reason = 'Grafana LLM App is unavailable; showing deterministic evidence-based analysis.'
): StructuredDiagnosticOutput {
  const { snapshot, healthScore, findings, coverageGaps, remediations, suggestedQueries } = result;

  const detectedIssues: DetectedIssue[] = findings.map((f) => ({
    id: f.id,
    title: f.title,
    severity: f.severity,
    affectedComponent: f.panelTitle,
    category: mapFindingCategory(f.category),
    evidence: [f.evidence],
    likelyCause: f.recommendation,
    confidence: f.category === 'query_failure' || f.category === 'empty_data' ? 'confirmed' : 'high',
  }));

  const overallSeverity = computeOverallSeverity(detectedIssues);
  const confirmedObservations: string[] = [
    `Analyzed dashboard "${snapshot.title}" (${snapshot.uid}) over ${snapshot.timeRange.from}..${snapshot.timeRange.to}.`,
    `Inspected ${snapshot.panels.length} panel(s), ${snapshot.variables.length} variable(s), and ${snapshot.annotations.length} annotation(s).`,
    `Deterministic observability health score: ${healthScore.score}/100 (${healthScore.grade}).`,
    ...findings.slice(0, 8).map((f) => `[${f.severity.toUpperCase()}] ${f.panelTitle}: ${f.evidence}`),
  ];

  const stronglySupportedConclusions: string[] = [];
  if (findings.some((f) => f.category === 'query_failure')) {
    stronglySupportedConclusions.push('One or more panels failed query execution directly at the Grafana datasource layer.');
  }
  if (findings.some((f) => f.category === 'saturation')) {
    stronglySupportedConclusions.push('Collected numeric frames show resource utilization >= 85%, indicating active saturation risk.');
  }
  if (findings.some((f) => f.category === 'error_rate')) {
    stronglySupportedConclusions.push('Error-rate panels report elevated error percentages above nominal baseline.');
  }

  const rootCauseHypotheses: RootCauseHypothesis[] = buildDeterministicHypotheses(findings);
  const verificationSteps: VerificationStep[] = findings.slice(0, 5).map((f) => ({
    description: `Verify remediation for "${f.panelTitle}"`,
    query: f.suggestedQuery,
    expectedOutcome: `Panel "${f.panelTitle}" executes cleanly with expected non-error values.`,
  }));

  const fallbackRemediation: RemediationAction[] =
    remediations.length > 0
      ? remediations
      : [
          {
            id: 'rem-info-healthy',
            title: 'No critical deterministic issues detected',
            category: 'informational',
            affectedComponent: snapshot.title,
            rationale: `${reason} All inspected queries executed without critical errors.`,
            steps: coverageGaps.length > 0 ? coverageGaps : ['Continue monitoring dashboard panels and golden signals.'],
            risk: 'None (informational)',
            verificationProcedure: 'Re-run Dashboard Analyzer after configuration or deployment changes.',
          },
        ];

  return {
    executiveSummary: `${reason} Found ${detectedIssues.length} diagnostic finding(s) across ${snapshot.panels.length} panel(s) (Health score: ${healthScore.score}/100).`,
    overallSeverity,
    affectedResources: Array.from(new Set(findings.map((f) => f.panelTitle))),
    confirmedObservations,
    stronglySupportedConclusions,
    possibleExplanations:
      rootCauseHypotheses.length > 0
        ? rootCauseHypotheses.map((h) => h.statement)
        : ['No active anomalies or failures require causal explanation.'],
    unknownInformation: [
      reason,
      ...(snapshot.annotations.length === 0 ? ['No dashboard annotations were present in the selected time window to confirm deployment timestamps.'] : []),
    ],
    detectedIssues,
    rootCauseHypotheses,
    confidence: detectedIssues.length > 0 ? 'high' : 'confirmed',
    operationalImpact:
      overallSeverity === 'critical' || overallSeverity === 'high'
        ? 'Dashboard contains query failures, saturation, or elevated errors impacting observability or service behavior.'
        : 'Limited to telemetry coverage or minor query hygiene recommendations.',
    recommendedFixes: fallbackRemediation,
    suggestedQueries,
    verificationSteps,
    generatedBy: 'deterministic_fallback',
    generatedAt: new Date().toISOString(),
  };
}

function mapFindingCategory(cat: string): DetectedIssue['category'] {
  switch (cat) {
    case 'query_failure':
      return 'query_failure';
    case 'empty_data':
    case 'null_values':
      return 'missing_data';
    case 'promql_issue':
    case 'logql_issue':
      return 'syntax_warning';
    case 'saturation':
      return 'saturation';
    case 'error_rate':
      return 'error_spike';
    case 'latency':
      return 'latency_regression';
    default:
      return 'config_issue';
  }
}

function computeOverallSeverity(issues: DetectedIssue[]): SeverityLevel {
  const order: SeverityLevel[] = ['critical', 'high', 'medium', 'low', 'info'];
  for (const level of order) {
    if (issues.some((i) => i.severity === level)) {
      return level;
    }
  }
  return 'info';
}

function buildDeterministicHypotheses(findings: DashboardDiagnosticResult['findings']): RootCauseHypothesis[] {
  const hypotheses: RootCauseHypothesis[] = [];
  let rank = 1;

  const queryFailures = findings.filter((f) => f.category === 'query_failure' || f.category === 'datasource_config');
  if (queryFailures.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: 'Datasource connectivity, permissions, or malformed query syntax is preventing panel telemetry retrieval.',
      confidence: 'confirmed',
      supportingEvidence: queryFailures.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Check datasource health status and Grafana server logs for upstream HTTP status codes.'],
    });
  }

  const saturation = findings.filter((f) => f.category === 'saturation');
  if (saturation.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: 'Resource saturation (>=85% CPU/memory/disk/pool) may be causing queuing, throttling, or latency degradation.',
      confidence: 'high',
      supportingEvidence: saturation.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Correlate with container limits, pod OOM kills, and request concurrency.'],
    });
  }

  const errorsOrLatency = findings.filter((f) => f.category === 'error_rate' || f.category === 'latency');
  if (errorsOrLatency.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: 'Service degradation is reflected by elevated error rates or statistically significant metric deviations.',
      confidence: 'medium' as ConfidenceLevel,
      supportingEvidence: errorsOrLatency.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Inspect Loki error logs and Tempo failed spans in the same window to isolate the failing dependency.'],
    });
  }

  return hypotheses;
}
