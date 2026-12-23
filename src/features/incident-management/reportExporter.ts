import { InvestigationReport, StructuredDiagnosticOutput } from '../../types';
import { sanitizeDisplayText } from '../../utils/security';

export interface PrintableReportMeta {
  id?: string;
  title?: string;
  kind?: string;
  createdAt?: string;
  dashboardTitle?: string;
  dashboardUid?: string;
  panelTitle?: string;
  panelId?: number;
  timeRange?: { from: string; to: string };
  healthScore?: { score: number; grade: string };
  llmUsed?: boolean;
  mcpUsed?: boolean;
}

export interface PrintExportOutcome {
  ok: boolean;
  method: 'iframe' | 'window_print' | 'blocked';
  message: string;
}

function escapeHtml(raw: string): string {
  return sanitizeDisplayText(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
    report.diagnosis.operationalImpact ? `**Operational Impact:** ${report.diagnosis.operationalImpact}` : '',
    '',
    '## Affected Resources',
    ...(report.diagnosis.affectedResources.length > 0
      ? report.diagnosis.affectedResources.map((r) => `- \`${r}\``)
      : ['- None explicitly listed']),
    '',
    '## Detected Issues',
    ...(report.diagnosis.detectedIssues.length > 0
      ? report.diagnosis.detectedIssues.map(
          (iss) =>
            `### [${iss.severity.toUpperCase()}] ${iss.title}\n- **Component:** ${iss.affectedComponent}\n- **Likely Cause:** ${iss.likelyCause}\n- **Evidence:** ${iss.evidence.join('; ') || 'N/A'}`
        )
      : ['- No critical or high issues recorded.']),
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
            `### #${h.rank} (${h.confidence}) — ${h.statement}\n- **Evidence:** ${h.supportingEvidence.join('; ') || 'N/A'}\n- **Gaps / Next Checks:** ${h.contradictingOrMissingEvidence.join('; ') || 'None'}`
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

function renderDiagnosisHtml(
  diagnosis: StructuredDiagnosticOutput,
  meta: PrintableReportMeta,
  evidenceItems: InvestigationReport['evidenceRegistry'] = []
): string {
  const title = meta.title || 'Grafana AI Doctor — Diagnostic Investigation';
  const severity = diagnosis.overallSeverity.toUpperCase();
  const sevColor =
    diagnosis.overallSeverity === 'critical'
      ? '#b91c1c'
      : diagnosis.overallSeverity === 'high'
        ? '#c2410c'
        : diagnosis.overallSeverity === 'medium'
          ? '#a16207'
          : '#1d4ed8';

  const listItems = (items: string[], emptyMsg: string) =>
    items.length > 0 ? `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : `<p class="muted">${escapeHtml(emptyMsg)}</p>`;

  const issuesHtml =
    diagnosis.detectedIssues.length > 0
      ? diagnosis.detectedIssues
          .map(
            (iss) => `
          <div class="box">
            <div class="row"><strong>[${escapeHtml(iss.severity.toUpperCase())}] ${escapeHtml(iss.title)}</strong><span class="tag">${escapeHtml(iss.affectedComponent)}</span></div>
            <p><strong>Likely Cause:</strong> ${escapeHtml(iss.likelyCause)}</p>
            <p class="muted"><strong>Evidence:</strong> ${escapeHtml(iss.evidence.join(' | ') || 'N/A')}</p>
          </div>`
          )
          .join('')
      : '<p class="muted">No detected issues recorded.</p>';

  const hypothesesHtml =
    diagnosis.rootCauseHypotheses.length > 0
      ? diagnosis.rootCauseHypotheses
          .map(
            (h) => `
          <div class="box">
            <div class="row"><strong>#${h.rank}: ${escapeHtml(h.statement)}</strong><span class="tag">Confidence: ${escapeHtml(h.confidence)}</span></div>
            <p class="muted"><strong>Supporting Evidence:</strong> ${escapeHtml(h.supportingEvidence.join(' | ') || 'N/A')}</p>
            ${
              h.contradictingOrMissingEvidence.length > 0
                ? `<p class="muted"><strong>Gaps / Checks:</strong> ${escapeHtml(h.contradictingOrMissingEvidence.join(' | '))}</p>`
                : ''
            }
          </div>`
          )
          .join('')
      : '<p class="muted">No root-cause hypotheses recorded.</p>';

  const fixesHtml =
    diagnosis.recommendedFixes.length > 0
      ? diagnosis.recommendedFixes
          .map(
            (f) => `
          <div class="box">
            <div class="row"><strong>${escapeHtml(f.title)}</strong><span class="tag">${escapeHtml(f.category)}</span></div>
            <p class="muted"><strong>Component:</strong> ${escapeHtml(f.affectedComponent)} • <strong>Risk:</strong> ${escapeHtml(f.risk)}</p>
            <p>${escapeHtml(f.rationale)}</p>
            ${f.steps.length > 0 ? `<ol>${f.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>` : ''}
            ${f.exampleQueryOrConfig ? `<pre>${escapeHtml(f.exampleQueryOrConfig)}</pre>` : ''}
            <p class="muted"><strong>Verification:</strong> ${escapeHtml(f.verificationProcedure)}</p>
          </div>`
          )
          .join('')
      : '<p class="muted">No remediation steps required.</p>';

  const evidenceTableHtml =
    evidenceItems && evidenceItems.length > 0
      ? `<h2>Evidence Registry (${evidenceItems.length})</h2>
         <table>
           <thead><tr><th>ID</th><th>Signal</th><th>Resource / Service</th><th>Observed Summary</th></tr></thead>
           <tbody>
             ${evidenceItems
               .slice(0, 40)
               .map(
                 (ev) =>
                   `<tr><td><code>${escapeHtml(ev.id)}</code></td><td>${escapeHtml(ev.signalType)}</td><td>${escapeHtml(ev.service || ev.resourceIdentity || '-')}</td><td>${escapeHtml(ev.sanitizedSummary)}</td></tr>`
               )
               .join('')}
           </tbody>
         </table>`
      : '';

  const verificationHtml =
    diagnosis.verificationSteps.length > 0
      ? `<ol>${diagnosis.verificationSteps
          .map(
            (v) =>
              `<li><strong>${escapeHtml(v.description)}</strong> — Expected: ${escapeHtml(v.expectedOutcome)}${
                v.query ? `<pre>${escapeHtml(v.query)}</pre>` : ''
              }</li>`
          )
          .join('')}</ol>`
      : '<p class="muted">Re-run diagnostic analysis after mitigation.</p>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { margin: 16mm; size: A4 portrait; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; margin: 0; padding: 24px; line-height: 1.45; font-size: 13px; background: #fff; }
    .container { max-width: 920px; margin: 0 auto; }
    .header { border-bottom: 2px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
    h1 { font-size: 20px; margin: 0 0 4px 0; color: #0f172a; }
    h2 { font-size: 15px; margin: 18px 0 8px 0; padding-bottom: 4px; border-bottom: 1px solid #e5e7eb; color: #1e293b; page-break-after: avoid; }
    p { margin: 4px 0 8px 0; }
    ul, ol { margin: 4px 0 10px 0; padding-left: 20px; }
    li { margin-bottom: 4px; }
    .muted { color: #4b5563; font-size: 12px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 4px; font-weight: 700; font-size: 12px; color: #fff; background: ${sevColor}; }
    .tag { display: inline-block; padding: 2px 8px; border-radius: 4px; background: #f1f5f9; border: 1px solid #cbd5e1; font-size: 11px; color: #334155; }
    .meta-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px 12px; }
    .meta-item strong { display: block; font-size: 11px; text-transform: uppercase; color: #64748b; }
    .box { border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px 12px; margin-bottom: 8px; page-break-inside: avoid; background: #fff; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
    pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; white-space: pre-wrap; word-break: break-word; margin: 6px 0; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 11.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 600; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media print { body { padding: 0; } }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <div class="muted">Grafana AI Doctor • ${escapeHtml(meta.llmUsed ? 'Grafana LLM App + Deterministic Engine' : 'Deterministic Evidence Engine')}${meta.mcpUsed ? ' + Grafana MCP' : ''}</div>
      </div>
      <div style="text-align:right">
        <span class="badge">${escapeHtml(severity)}</span>
        <div class="muted" style="margin-top:4px">Confidence: <strong>${escapeHtml(diagnosis.confidence)}</strong></div>
      </div>
    </div>

    <div class="meta-grid">
      <div class="meta-item"><strong>Investigation ID</strong><span><code>${escapeHtml(meta.id || 'live-session')}</code></span></div>
      <div class="meta-item"><strong>Dashboard / Panel</strong><span>${escapeHtml(meta.dashboardTitle || 'Ad-hoc')}${meta.panelTitle ? ` -> ${escapeHtml(meta.panelTitle)}` : ''}</span></div>
      <div class="meta-item"><strong>Time Range</strong><span>${escapeHtml(meta.timeRange ? `${meta.timeRange.from} .. ${meta.timeRange.to}` : 'Current Window')}</span></div>
      <div class="meta-item"><strong>Generated At</strong><span>${escapeHtml(meta.createdAt || diagnosis.generatedAt || new Date().toISOString())}</span></div>
      <div class="meta-item"><strong>Health Score</strong><span>${meta.healthScore ? `${meta.healthScore.score}/100 (${escapeHtml(meta.healthScore.grade)})` : 'N/A'}</span></div>
      <div class="meta-item"><strong>Affected Entities</strong><span>${escapeHtml(diagnosis.affectedResources.slice(0, 4).join(', ') || 'None')}</span></div>
    </div>

    <h2>Executive Summary &amp; Operational Impact</h2>
    <div class="box">
      <p>${escapeHtml(diagnosis.executiveSummary)}</p>
      <p><strong>Operational Impact:</strong> ${escapeHtml(diagnosis.operationalImpact)}</p>
    </div>

    <h2>Detected Issues (${diagnosis.detectedIssues.length})</h2>
    ${issuesHtml}

    <div class="two-col">
      <div>
        <h2>Confirmed Observations</h2>
        ${listItems(diagnosis.confirmedObservations, 'None recorded.')}
      </div>
      <div>
        <h2>Conclusions &amp; Unknowns</h2>
        ${listItems(diagnosis.stronglySupportedConclusions, 'None recorded.')}
        ${diagnosis.unknownInformation.length > 0 ? `<strong>Missing / Unknown:</strong>${listItems(diagnosis.unknownInformation, '')}` : ''}
      </div>
    </div>

    <h2>Ranked Root-Cause Hypotheses</h2>
    ${hypothesesHtml}

    ${evidenceTableHtml}

    <h2>Recommended Fixes (Advisory &amp; Read-Only)</h2>
    ${fixesHtml}

    <h2>Verification Steps</h2>
    ${verificationHtml}
  </div>
</body>
</html>`;
}

export function exportReportAsHtml(report: InvestigationReport): string {
  return renderDiagnosisHtml(
    report.diagnosis,
    {
      id: report.id,
      title: report.title,
      kind: report.kind,
      createdAt: report.createdAt,
      dashboardTitle: report.dashboardTitle,
      dashboardUid: report.dashboardUid,
      panelTitle: report.panelTitle,
      panelId: report.panelId,
      timeRange: report.timeRange,
      healthScore: report.healthScore,
      llmUsed: report.llmUsed,
      mcpUsed: report.mcpUsed,
    },
    report.evidenceRegistry
  );
}

/**
 * Prints sanitized formatted HTML via an in-DOM hidden iframe so popup blockers
 * and `window.open(..., 'noopener')` never silently abort PDF generation.
 */
export function printHtmlDocument(html: string): PrintExportOutcome {
  try {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    const cleanup = () => {
      window.setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      }, 1500);
    };

    let printed = false;
    const triggerPrint = () => {
      if (printed) {
        return;
      }
      printed = true;
      const frameWin = iframe.contentWindow;
      if (!frameWin) {
        cleanup();
        window.print();
        return;
      }
      try {
        frameWin.focus();
        frameWin.onafterprint = cleanup;
        frameWin.print();
        // Fallback cleanup if onafterprint does not fire in headless/automated browsers
        window.setTimeout(cleanup, 15000);
      } catch {
        cleanup();
      }
    };

    iframe.onload = triggerPrint;
    iframe.srcdoc = html;
    document.body.appendChild(iframe);

    // Fallback when srcdoc onload is synchronous or mocked in test environments
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.setTimeout(triggerPrint, 60));
    } else {
      window.setTimeout(triggerPrint, 80);
    }

    return { ok: true, method: 'iframe', message: 'Print / Save as PDF dialog triggered.' };
  } catch (err) {
    return {
      ok: false,
      method: 'blocked',
      message: err instanceof Error ? err.message : 'Browser blocked print dialog.',
    };
  }
}

export function exportReportAsPrintPdf(report: InvestigationReport): PrintExportOutcome {
  return printHtmlDocument(exportReportAsHtml(report));
}

export function printStructuredDiagnosis(
  diagnosis: StructuredDiagnosticOutput,
  meta: PrintableReportMeta = {}
): PrintExportOutcome {
  return printHtmlDocument(
    renderDiagnosisHtml(diagnosis, {
      ...meta,
      llmUsed: meta.llmUsed ?? diagnosis.generatedBy === 'llm',
    })
  );
}
