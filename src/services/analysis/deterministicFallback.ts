import {
  ConfidenceLevel,
  DashboardDiagnosticResult,
  DetectedAnomaly,
  DetectedIssue,
  LogsAnalysisResult,
  PanelDiagnosticFinding,
  RemediationAction,
  RootCauseHypothesis,
  SeverityLevel,
  StructuredDiagnosticOutput,
  TraceAnalysisResult,
  VerificationStep,
} from '../../types';

export interface DeterministicContextSignals {
  anomalies?: DetectedAnomaly[];
  logsResult?: LogsAnalysisResult;
  tracesResult?: TraceAnalysisResult;
  entityFilter?: string;
}

/**
 * Produces a strictly evidence-backed, entity-specific diagnostic report without LLM access,
 * ensuring deep-dive root cause analysis even when grafana-llm-app is disabled or unavailable.
 */
export function buildDeterministicDiagnosticOutput(
  result: DashboardDiagnosticResult,
  reason = 'Grafana LLM App is unavailable; showing deterministic evidence-based analysis.',
  signals: DeterministicContextSignals = {}
): StructuredDiagnosticOutput {
  const { snapshot, healthScore, findings, coverageGaps, remediations, suggestedQueries } = result;
  const anomalies = signals.anomalies ?? [];

  const detectedIssues: DetectedIssue[] = findings.map((f) => ({
    id: f.id,
    title: f.title,
    severity: f.severity,
    affectedComponent: f.panelTitle,
    category: mapFindingCategory(f.category),
    evidence: [f.evidence],
    likelyCause: f.recommendation,
    confidence: f.category === 'query_failure' || f.category === 'empty_data' || f.category === 'saturation' ? 'confirmed' : 'high',
  }));

  for (const a of anomalies) {
    if (detectedIssues.some((di) => di.affectedComponent === a.panelTitle && di.title.includes(a.seriesName))) {
      continue;
    }
    detectedIssues.push({
      id: a.id,
      title: `${a.type.replace(/_/g, ' ')}: ${a.seriesName}`,
      severity: a.severity,
      affectedComponent: a.panelTitle || a.seriesName,
      category: a.type === 'resource_saturation' ? 'saturation' : 'anomaly',
      evidence: [a.evidence],
      likelyCause:
        a.type === 'resource_saturation'
          ? `Sustained capacity exhaustion detected on ${a.seriesName} (${a.observedValue}%).`
          : `Time series ${a.seriesName} deviated significantly from baseline (${a.baselineMean}).`,
      confidence: 'confirmed',
    });
  }

  if (signals.logsResult && signals.logsResult.clusters.length > 0) {
    for (const cl of signals.logsResult.clusters.slice(0, 4)) {
      if (cl.severity === 'critical' || cl.severity === 'high') {
        const labelSummary = Object.entries(cl.labels)
          .slice(0, 4)
          .map(([k, v]) => `${k}="${v}"`)
          .join(', ');
        detectedIssues.push({
          id: `log-issue-${cl.fingerprint}`,
          title: `Log signature (${cl.category}): ${cl.count} occurrences`,
          severity: cl.severity,
          affectedComponent: labelSummary || signals.logsResult.datasourceName,
          category: 'error_spike',
          evidence: [`Pattern (${cl.count}x, ${cl.firstSeen}..${cl.lastSeen}): ${cl.redactedExampleLine}`],
          likelyCause: `Recurring ${cl.category} log errors observed in ${signals.logsResult.datasourceName}.`,
          confidence: 'confirmed',
        });
      }
    }
  }

  if (signals.tracesResult && signals.tracesResult.spanIssues.length > 0) {
    for (const sp of signals.tracesResult.spanIssues.slice(0, 4)) {
      detectedIssues.push({
        id: `span-issue-${sp.traceId}-${sp.spanId}`,
        title: `${sp.category.replace(/_/g, ' ')}: ${sp.serviceName} / ${sp.operationName}`,
        severity: sp.category === 'failed_span' ? 'critical' : 'high',
        affectedComponent: sp.serviceName,
        category: sp.category === 'failed_span' ? 'error_spike' : 'latency_regression',
        evidence: [`Trace ${sp.traceId}: duration=${sp.durationMs}ms status=${sp.statusCode}${sp.errorMessage ? ` (${sp.errorMessage})` : ''}`],
        likelyCause: `Span ${sp.operationName} in ${sp.serviceName} caused downstream failure or latency bottleneck.`,
        confidence: 'confirmed',
      });
    }
  }

  // Extract entity-rich observations directly from numericStats labels & values
  const hotSeriesObservations: string[] = [];
  for (const p of snapshot.panels) {
    for (const st of p.dataSummary.numericStats.slice(0, 5)) {
      if (st.latest !== null && (st.latest >= 85 || p.dataSummary.numericStats.length <= 2)) {
        hotSeriesObservations.push(
          `${p.title} -> ${st.fieldName}: latest=${st.latest}${p.unit === 'percent' ? '%' : ''}, max=${st.max}, mean=${st.mean}, min=${st.min} (${st.count} samples)`
        );
      }
    }
  }

  const overallSeverity = computeOverallSeverity(detectedIssues);
  const confirmedObservations: string[] = [
    `Analyzed dashboard "${snapshot.title}" (${snapshot.uid}) over ${snapshot.timeRange.from}..${snapshot.timeRange.to}${signals.entityFilter ? ` (filter: "${signals.entityFilter}")` : ''}.`,
    `Inspected ${snapshot.panels.length} panel(s), ${snapshot.variables.length} variable(s), and ${snapshot.annotations.length} annotation(s).`,
    `Observability health score: ${healthScore.score}/100 (${healthScore.grade}).`,
    ...findings.slice(0, 10).map((f) => `[${f.severity.toUpperCase()}] ${f.panelTitle}: ${f.evidence}`),
    ...hotSeriesObservations.slice(0, 6),
  ];

  const stronglySupportedConclusions: string[] = [];
  const satFindings = findings.filter((f) => f.category === 'saturation');
  if (satFindings.length > 0) {
    stronglySupportedConclusions.push(
      `Resource capacity exhaustion confirmed on: ${satFindings.map((f) => f.title).slice(0, 4).join('; ')}.`
    );
  }
  if (findings.some((f) => f.category === 'query_failure')) {
    stronglySupportedConclusions.push('One or more panels failed query execution directly at the Grafana datasource layer.');
  }
  if (findings.some((f) => f.category === 'error_rate')) {
    stronglySupportedConclusions.push('Error-rate panels report elevated error percentages above nominal baseline.');
  }
  if (signals.logsResult && signals.logsResult.errorLineCount > 0) {
    stronglySupportedConclusions.push(
      `Correlated logs contain ${signals.logsResult.errorLineCount} error/warning lines grouped into ${signals.logsResult.clusters.length} distinct pattern(s).`
    );
  }
  if (signals.tracesResult && signals.tracesResult.failedTracesCount > 0) {
    stronglySupportedConclusions.push(
      `Correlated traces show ${signals.tracesResult.failedTracesCount} failed trace(s) across inspected distributed spans.`
    );
  }

  const rootCauseHypotheses = buildDeterministicHypotheses(findings, anomalies, signals);
  const detailedRemediations = buildDomainRemediations(findings, remediations, snapshot.timeRange);

  const verificationSteps: VerificationStep[] = [
    ...findings
      .filter((f) => f.suggestedQuery)
      .slice(0, 5)
      .map((f) => ({
        description: `Verify remediation for "${f.panelTitle}"`,
        query: f.suggestedQuery,
        expectedOutcome: `Panel "${f.panelTitle}" executes cleanly with healthy utilization/error levels.`,
      })),
    ...snapshot.panels
      .filter((p) => p.targets.length > 0 && p.targets[0].rawExpr && findings.some((f) => f.panelId === p.id))
      .slice(0, 4)
      .map((p) => ({
        description: `Re-evaluate "${p.title}" over ${snapshot.timeRange.from}..${snapshot.timeRange.to}`,
        query: p.targets[0].rawExpr,
        expectedOutcome: `Utilization/error series on "${p.title}" drops back within healthy thresholds.`,
      })),
  ];

  const fallbackRemediation: RemediationAction[] =
    detailedRemediations.length > 0
      ? detailedRemediations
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

  const topSummaryHeadline =
    satFindings.length > 0
      ? `Critical resource saturation identified: ${satFindings[0].title}.`
      : detectedIssues.length > 0
        ? `Identified ${detectedIssues.length} issue(s) across ${snapshot.panels.length} panel(s).`
        : `Inspected ${snapshot.panels.length} panel(s) with no critical failures.`;

  return {
    executiveSummary: `${topSummaryHeadline} ${reason} Health score: ${healthScore.score}/100.`,
    overallSeverity,
    affectedResources: Array.from(
      new Set([
        ...findings.map((f) => f.panelTitle),
        ...anomalies.map((a) => a.seriesName),
      ])
    ).slice(0, 12),
    confirmedObservations,
    stronglySupportedConclusions,
    possibleExplanations:
      rootCauseHypotheses.length > 0
        ? rootCauseHypotheses.map((h) => h.statement)
        : ['No active anomalies or failures require causal explanation.'],
    unknownInformation: (() => {
      const hasDashboardLogs = snapshot.panels.some(
        (p) => /loki|opensearch|elastic|log/i.test(`${p.datasourceRef?.type || ''} ${p.type} ${p.title}`) && p.dataSummary.totalRows > 0
      );
      const hasDashboardTraces = snapshot.panels.some(
        (p) => /tempo|jaeger|zipkin|trace/i.test(`${p.datasourceRef?.type || ''} ${p.type} ${p.title}`) && p.dataSummary.totalRows > 0
      );
      return [
        ...(snapshot.annotations.length === 0
          ? ['No dashboard annotations were present in the selected time window to correlate deployment timestamps.']
          : []),
        ...(!signals.logsResult && !hasDashboardLogs
          ? ['Log store (Loki / OpenSearch) was not attached or returned zero lines for this window.']
          : []),
        ...(!signals.tracesResult && !hasDashboardTraces
          ? ['Tracing store (Tempo / Jaeger) was not attached or returned zero spans for this window.']
          : []),
      ];
    })(),
    detectedIssues,
    rootCauseHypotheses,
    confidence: detectedIssues.length > 0 ? 'high' : 'confirmed',
    operationalImpact:
      satFindings.length > 0
        ? `Active capacity exhaustion (${satFindings.map((f) => f.title).slice(0, 2).join(', ')}) risks write failures, transaction drops, or service crashes until headroom is restored.`
        : overallSeverity === 'critical' || overallSeverity === 'high'
          ? 'Dashboard contains query failures, resource exhaustion, or elevated errors impacting observability or service reliability.'
          : 'Limited to telemetry coverage or minor query hygiene recommendations.',
    recommendedFixes: fallbackRemediation,
    suggestedQueries,
    verificationSteps,
    generatedBy: 'deterministic_fallback',
    generatedAt: new Date().toISOString(),
  };
}

function buildDomainRemediations(
  findings: PanelDiagnosticFinding[],
  baseRemediations: RemediationAction[],
  timeRange: { from: string; to: string }
): RemediationAction[] {
  const diskSat = findings.filter(
    (f) => f.category === 'saturation' && /\b(?:disk|storage|volume|drive|mount|mountpoint|filesystem|space|enospc)\b/i.test(f.title + ' ' + f.evidence)
  );
  const diskFindingIds = new Set(diskSat.map((d) => `rem-${d.id}`));
  const result = baseRemediations.filter((r) => !diskFindingIds.has(r.id));

  for (const d of diskSat) {
    result.unshift({
      id: `rem-deep-${d.id}`,
      title: `Resolve Storage Exhaustion: ${d.title}`,
      category: 'requires_admin_approval',
      affectedComponent: d.panelTitle,
      rationale: d.evidence,
      steps: [
        'Inspect largest directories/files on the saturated drive/mountpoint (e.g. transaction logs, dump files, temp spool, WAL segments, rotated archives).',
        'Verify whether deleted-but-open file handles are pinning disk blocks (service restart/reload may be needed after log rotation).',
        'Safely archive or purge expired logs/temp artifacts (never delete active database/journal data files without backup).',
        'If legitimate data growth caused saturation, expand the underlying disk/volume and configure proactive alerting at 80% / 90%.',
      ],
      exampleQueryOrConfig: d.suggestedQuery,
      risk: 'Medium — validate files before deletion and obtain admin approval before expanding volumes or restarting services.',
      verificationProcedure: `Re-query "${d.panelTitle}" over ${timeRange.from}..${timeRange.to} and confirm utilization drops below 80% and remains stable.`,
    });
  }

  return result.slice(0, 12);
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

function buildDeterministicHypotheses(
  findings: DashboardDiagnosticResult['findings'],
  anomalies: DetectedAnomaly[],
  signals: DeterministicContextSignals
): RootCauseHypothesis[] {
  const hypotheses: RootCauseHypothesis[] = [];
  let rank = 1;

  const diskFindings = findings.filter(
    (f) => f.category === 'saturation' && /\b(?:disk|storage|volume|drive|mount|mountpoint|filesystem|space|enospc)\b/i.test(`${f.title} ${f.evidence}`)
  );
  if (diskFindings.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: `Disk/volume capacity exhaustion on ${diskFindings.map((f) => f.title).join('; ')} is saturating storage I/O or blocking application writes.`,
      confidence: 'confirmed',
      supportingEvidence: diskFindings.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Check filesystem inode usage, unrotated application logs, and deleted-but-open file descriptors on the host.'],
    });
  }

  const otherSaturation = findings.filter((f) => f.category === 'saturation' && !diskFindings.includes(f));
  if (otherSaturation.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: `Compute/pool resource saturation (>=85%) on ${otherSaturation.map((f) => f.title).slice(0, 3).join('; ')} is causing throttling, queuing, or instability.`,
      confidence: 'confirmed',
      supportingEvidence: otherSaturation.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Correlate with container limits, pod OOMKill events, and request concurrency.'],
    });
  }

  const queryFailures = findings.filter((f) => f.category === 'query_failure' || f.category === 'datasource_config');
  if (queryFailures.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: 'Datasource connectivity, permissions, or query syntax errors prevented telemetry retrieval on one or more panels.',
      confidence: 'confirmed',
      supportingEvidence: queryFailures.map((f) => `${f.panelTitle}: ${f.evidence}`),
      contradictingOrMissingEvidence: ['Inspect datasource health and upstream HTTP error responses.'],
    });
  }

  const errorsOrLatency = findings.filter((f) => f.category === 'error_rate' || f.category === 'latency');
  if (errorsOrLatency.length > 0 || (signals.logsResult?.errorLineCount ?? 0) > 0 || (signals.tracesResult?.failedTracesCount ?? 0) > 0) {
    const ev = [
      ...errorsOrLatency.map((f) => `${f.panelTitle}: ${f.evidence}`),
      ...(signals.logsResult?.clusters.slice(0, 3).map((c) => `Log [${c.category}] (${c.count}x): ${c.redactedExampleLine}`) ?? []),
      ...(signals.tracesResult?.spanIssues.slice(0, 3).map((s) => `Span ${s.serviceName}/${s.operationName}: ${s.durationMs}ms (${s.statusCode})`) ?? []),
    ];
    hypotheses.push({
      rank: rank++,
      statement: 'Application error spikes, timeouts, or downstream latency regressions detected across telemetry signals.',
      confidence: ev.length > 1 ? 'high' : ('medium' as ConfidenceLevel),
      supportingEvidence: ev,
      contradictingOrMissingEvidence: ['Verify exact rollout/deployment timestamps and dependent DB/downstream availability.'],
    });
  }

  const spikes = anomalies.filter((a) => a.type === 'sudden_spike' || a.type === 'baseline_deviation' || a.type === 'sudden_drop');
  if (spikes.length > 0) {
    hypotheses.push({
      rank: rank++,
      statement: `Statistical series shift detected across ${spikes.length} metric stream(s) compared to preceding baseline.`,
      confidence: 'high',
      supportingEvidence: spikes.slice(0, 5).map((a) => `${a.panelTitle || a.seriesName}: ${a.evidence}`),
      contradictingOrMissingEvidence: ['Compare anomaly timestamps with recent config changes or traffic bursts.'],
    });
  }

  return hypotheses;
}
