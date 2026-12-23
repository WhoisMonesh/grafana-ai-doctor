import React, { useState } from 'react';
import { Alert, Button, Stack, useStyles2 } from '@grafana/ui';
import { LlmStreamProgress, PreferredModelTier, RedactionPolicy, StructuredDiagnosticOutput } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';
import { PrintableReportMeta, printStructuredDiagnosis } from '../features/incident-management/reportExporter';
import { generateGrafanaAlertRuleYaml } from '../utils/alertRuleHelper';
import { FollowUpCopilot } from './FollowUpCopilot';
import { ActionCategoryBadge, ConfidenceBadge, SeverityBadge } from './SeverityBadge';

interface DiagnosticResultViewProps {
  streamProgress?: LlmStreamProgress;
  diagnosis?: StructuredDiagnosticOutput;
  onSaveReport?: () => void;
  savingReport?: boolean;
  reportSavedMessage?: string | null;
  llmAvailable?: boolean;
  redactionPolicy?: RedactionPolicy;
  modelTier?: PreferredModelTier;
  reportMeta?: PrintableReportMeta;
}

export const DiagnosticResultView: React.FC<DiagnosticResultViewProps> = ({
  streamProgress,
  diagnosis,
  onSaveReport,
  savingReport,
  reportSavedMessage,
  llmAvailable = false,
  redactionPolicy,
  modelTier = 'base',
  reportMeta,
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const output = streamProgress?.structured || diagnosis;
  const isStreaming = streamProgress?.status === 'streaming';

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  if (!output && !isStreaming) {
    return null;
  }

  return (
    <div className={s.pageContainer} data-testid="diagnostic-result-view">
      {streamProgress?.error && (
        <Alert title="LLM Streaming Fallback Notice" severity="warning">
          {streamProgress.error}
        </Alert>
      )}

      {streamProgress?.redactionApplied && (streamProgress.redactionCount > 0 || isStreaming) && (
        <Alert title="Privacy & Data Minimization Applied" severity="info">
          {streamProgress.redactionCount} sensitive item(s) (secrets, tokens, credentials, or emails) were scrubbed prior to LLM prompt transmission.
          {streamProgress.tokensEstimated ? ` Estimated prompt tokens: ~${streamProgress.tokensEstimated}.` : ''}
        </Alert>
      )}

      {isStreaming && (
        <div className={s.card}>
          <div className={s.cardHeader}>
            <h4 style={{ margin: 0 }}>Streaming AI Diagnostic Analysis...</h4>
          </div>
          <pre className={s.codeBox}>{streamProgress?.streamedText || 'Waiting for first token from Grafana LLM App...'}</pre>
        </div>
      )}

      {output && (
        <>
          <div className={s.card}>
            <div className={s.cardHeader}>
              <div>
                <h4 style={{ margin: 0 }}>Executive Summary</h4>
                <span className={s.muted}>
                  Source: {output.generatedBy === 'llm' ? 'Grafana LLM App + Deterministic Verification' : 'Deterministic Engine Only'}
                  {streamProgress?.tokensEstimated ? ` · Estimated prompt tokens: ~${streamProgress.tokensEstimated}` : ''}
                </span>
              </div>
              <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                <SeverityBadge severity={output.overallSeverity} />
                <ConfidenceBadge confidence={output.confidence} />
                <Button
                  size="sm"
                  variant="secondary"
                  icon="document-info"
                  onClick={() => printStructuredDiagnosis(output, reportMeta)}
                >
                  PDF / Print
                </Button>
                {onSaveReport && (
                  <Button size="sm" icon="save" onClick={onSaveReport} disabled={savingReport}>
                    {savingReport ? 'Saving...' : 'Save Incident Report'}
                  </Button>
                )}
              </Stack>
            </div>
            {reportSavedMessage && (
              <Alert title="Report Status" severity="success" style={{ marginBottom: 12 }}>
                {reportSavedMessage}
              </Alert>
            )}
            <p style={{ marginBottom: 8 }}>{output.executiveSummary}</p>
            <div className={s.muted}>
              <strong>Operational Impact:</strong> {output.operationalImpact}
            </div>
            {output.rawNarrative && output.rawNarrative.trim() && output.rawNarrative.trim() !== output.executiveSummary.trim() && (
              <details style={{ marginTop: 10 }} open={output.unknownInformation.some((u) => u.includes('raw narrative preserved'))}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>AI Streamed Narrative</summary>
                <pre className={s.codeBox} style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>
                  {output.rawNarrative.trim()}
                </pre>
              </details>
            )}
          </div>

          <div className={s.grid2}>
            <div className={s.card}>
              <h5 style={{ marginTop: 0 }}>Confirmed Observations</h5>
              {output.confirmedObservations.length === 0 ? (
                <p className={s.muted}>No confirmed observations recorded.</p>
              ) : (
                <ul className={s.listReset}>
                  {output.confirmedObservations.map((obs, idx) => (
                    <li key={idx}>{obs}</li>
                  ))}
                </ul>
              )}
            </div>

            <div className={s.card}>
              <h5 style={{ marginTop: 0 }}>Strongly Supported Conclusions & Unknowns</h5>
              {output.stronglySupportedConclusions.length > 0 && (
                <>
                  <strong>Conclusions:</strong>
                  <ul className={s.listReset}>
                    {output.stronglySupportedConclusions.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </>
              )}
              {output.unknownInformation.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <strong>Unknown / Missing Information:</strong>
                  <ul className={s.listReset}>
                    {output.unknownInformation.map((u, idx) => (
                      <li key={idx}>{u}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {output.rootCauseHypotheses.length > 0 && (
            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Ranked Root-Cause Hypotheses</h4>
              <Stack direction="column" gap={1.5}>
                {output.rootCauseHypotheses.map((h) => (
                  <div key={h.rank} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 10 }}>
                    <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                      <strong>#{h.rank}: {h.statement}</strong>
                      <ConfidenceBadge confidence={h.confidence} />
                    </Stack>
                    {h.supportingEvidence.length > 0 && (
                      <div className={s.muted} style={{ marginTop: 4 }}>
                        <strong>Evidence:</strong> {h.supportingEvidence.join(' | ')}
                      </div>
                    )}
                    {h.contradictingOrMissingEvidence.length > 0 && (
                      <div className={s.muted} style={{ marginTop: 2 }}>
                        <strong>Gaps / Next Check:</strong> {h.contradictingOrMissingEvidence.join(' | ')}
                      </div>
                    )}
                  </div>
                ))}
              </Stack>
            </div>
          )}

          {output.recommendedFixes.length > 0 && (
            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Recommended Fixes (Advisory & Read-Only)</h4>
              <Stack direction="column" gap={1.5}>
                {output.recommendedFixes.map((fix) => (
                  <div key={fix.id} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 12 }}>
                    <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                      <strong>{fix.title}</strong>
                      <ActionCategoryBadge category={fix.category} />
                    </Stack>
                    <div className={s.muted} style={{ marginTop: 4 }}>
                      <strong>Component:</strong> {fix.affectedComponent} • <strong>Risk:</strong> {fix.risk}
                    </div>
                    <p style={{ margin: '6px 0' }}>{fix.rationale}</p>
                    {fix.exampleQueryOrConfig && (
                      <div style={{ marginTop: 6 }}>
                        <Stack direction="row" justifyContent="space-between" alignItems="center">
                          <span className={s.muted}>Suggested Query / Configuration:</span>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon="copy"
                            onClick={() => handleCopy(`fix-${fix.id}`, fix.exampleQueryOrConfig!)}
                          >
                            {copiedKey === `fix-${fix.id}` ? 'Copied' : 'Copy'}
                          </Button>
                        </Stack>
                        <pre className={s.codeBox}>{fix.exampleQueryOrConfig}</pre>
                      </div>
                    )}
                    <div className={s.muted} style={{ marginTop: 6 }}>
                      <strong>Verification:</strong> {fix.verificationProcedure}
                    </div>
                  </div>
                ))}
              </Stack>
            </div>
          )}

          {output.suggestedQueries.length > 0 && (
            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Suggested Verification & Investigation Queries</h4>
              <Stack direction="column" gap={1}>
                {output.suggestedQueries.map((sq, idx) => (
                  <div key={idx}>
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <span>
                        <strong>{sq.label}</strong> <span className={s.muted}>({sq.datasourceType}) — {sq.purpose}</span>
                      </span>
                      <Stack direction="row" gap={0.5}>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon="bell"
                          onClick={() =>
                            handleCopy(
                              `alert-${idx}`,
                              generateGrafanaAlertRuleYaml(sq.label, sq.query, output.overallSeverity, sq.label)
                            )
                          }
                        >
                          {copiedKey === `alert-${idx}` ? 'Alert YAML Copied' : 'Copy Alert Rule YAML'}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon="copy"
                          onClick={() => handleCopy(`sq-${idx}`, sq.query)}
                        >
                          {copiedKey === `sq-${idx}` ? 'Copied' : 'Copy Query'}
                        </Button>
                      </Stack>
                    </Stack>
                    <pre className={s.codeBox}>{sq.query}</pre>
                  </div>
                ))}
              </Stack>
            </div>
          )}

          {redactionPolicy && (
            <FollowUpCopilot
              diagnosis={output}
              llmAvailable={llmAvailable}
              redactionPolicy={redactionPolicy}
              modelTier={modelTier}
            />
          )}
        </>
      )}
    </div>
  );
};
