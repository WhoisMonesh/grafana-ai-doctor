import { InvestigationReport } from '../../types';
import { sanitizeDisplayText } from '../../utils/security';

export function exportReportAsMarkdown(report: InvestigationReport): string {
  const lines: string[] = [
    `# Grafana AI Doctor — Investigation Report`,
    '',
    `- **Investigation ID:** \`${report.id}\``,
    `- **Title:** ${report.title}`,
    `- **Kind:** ${report.kind}`,
    `- **Created At:** ${report.createdAt}`,
    `- **Dashboard:** ${report.dashboardTitle || 'N/A'} (\`${report.dashboardUid || 'N/A'}\`)`,
    report.panelTitle ? `- **Panel:** ${report.panelTitle} (#${report.panelId ?? ''})` : '',
    `- **Time Range:** \`${report.timeRange.from}\` to \`${report.timeRange.to}\``,
    `- **Overall Severity:** ${report.overallSeverity.toUpperCase()}`,
    `- **Confidence:** ${report.confidence}`,
    report.healthScore ? `- **Observability Health Score:** ${report.healthScore.score}/100 (${report.healthScore.grade})` : '',
    `- **Analysis Source:** ${report.llmUsed ? 'Grafana LLM App + Deterministic Engine' : 'Deterministic Engine Only'}${report.mcpUsed ? ' + Grafana MCP' : ''}`,
    '',
    '## Executive Summary',
    report.diagnosis.executiveSummary,
    '',
    '## Confirmed Observations',
    ...(report.diagnosis.confirmedObservations.length > 0
      ? report.diagnosis.confirmedObservations.map((o) => `- ${o}`)
      : ['- None recorded']),
    '',
    '## Strongly Supported Conclusions',
    ...(report.diagnosis.stronglySupportedConclusions.length > 0
      ? report.diagnosis.stronglySupportedConclusions.map((c) => `- ${c}`)
      : ['- None recorded']),
    '',
    '## Unknown Information',
    ...(report.diagnosis.unknownInformation.length > 0
      ? report.diagnosis.unknownInformation.map((u) => `- ${u}`)
      : ['- None']),
    '',
    '## Root-Cause Hypotheses',
    ...(report.diagnosis.rootCauseHypotheses.length > 0
      ? report.diagnosis.rootCauseHypotheses.map(
          (h) =>
            `### #${h.rank} (${h.confidence}) — ${h.statement}\n- Evidence: ${h.supportingEvidence.join('; ') || 'N/A'}`
        )
      : ['- No failure hypotheses required.']),
    '',
    '## Recommended Fixes (Advisory & Read-Only)',
    ...(report.remediations.length > 0
      ? report.remediations.map(
          (r) =>
            `### ${r.title} [${r.category}]\n- **Component:** ${r.affectedComponent}\n- **Rationale:** ${r.rationale}\n- **Risk:** ${r.risk}\n- **Verification:** ${r.verificationProcedure}` +
            (r.exampleQueryOrConfig ? `\n\`\`\`\n${r.exampleQueryOrConfig}\n\`\`\`` : '')
        )
      : ['- No changes recommended.']),
    '',
    '## Verification Steps',
    ...(report.verificationSteps.length > 0
      ? report.verificationSteps.map((v, i) => `${i + 1}. **${v.description}** — Expected: ${v.expectedOutcome}${v.query ? ` (\`${v.query}\`)` : ''}`)
      : ['- Re-run diagnostic check.']),
  ];

  return lines.filter((line) => line !== '').join('\n');
}

export function exportReportAsJson(report: InvestigationReport): string {
  return JSON.stringify(report, null, 2);
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Opens a sanitized print view allowing users to save/print the report as PDF via browser print dialog.
 */
export function exportReportAsPrintPdf(report: InvestigationReport): void {
  const md = sanitizeDisplayText(exportReportAsMarkdown(report));
  const printWin = window.open('', '_blank', 'noopener,noreferrer,width=960,height=720');
  if (!printWin) {
    return;
  }
  const doc = printWin.document;
  doc.title = report.title;
  const style = doc.createElement('style');
  style.textContent =
    'body{font-family:system-ui,-apple-system,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#111;}pre{white-space:pre-wrap;font-family:inherit;line-height:1.5;}';
  const pre = doc.createElement('pre');
  pre.textContent = md;
  doc.head.appendChild(style);
  doc.body.appendChild(pre);
  printWin.focus();
  printWin.print();
}
