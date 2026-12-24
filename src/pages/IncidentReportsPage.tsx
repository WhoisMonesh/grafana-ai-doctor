import React, { useCallback, useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Badge, Button, Combobox, InlineField, InlineFieldRow, Input, LinkButton, Spinner, Stack, useStyles2 } from '@grafana/ui';
import {
  downloadTextFile,
  exportReportAsHtml,
  exportReportAsJson,
  exportReportAsMarkdown,
  exportReportAsPrintPdf,
} from '../features/incident-management/reportExporter';
import { deleteInvestigationReport, listInvestigationReports } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { InvestigationReport } from '../types';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { SeverityBadge } from '../components/SeverityBadge';

export const IncidentReportsPage: React.FC = () => {
  const s = useStyles2(getDoctorSharedStyles);
  const [reports, setReports] = useState<InvestigationReport[]>([]);
  const [selected, setSelected] = useState<InvestigationReport | null>(null);
  const [compareTarget, setCompareTarget] = useState<InvestigationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [printStatus, setPrintStatus] = useState<{ severity: 'success' | 'error'; message: string } | null>(null);
  const [kindFilter, setKindFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listInvestigationReports();
      setReports(items);
      if (items.length > 0 && !selected) {
        setSelected(items[0]);
      }
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    let active = true;
    void listInvestigationReports()
      .then((items) => {
        if (!active) {
          return;
        }
        setReports(items);
        setSelected((prev) => prev ?? (items.length > 0 ? items[0] : null));
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleDelete = async (id: string) => {
    const ok = await deleteInvestigationReport(id);
    if (ok) {
      setReports((prev) => prev.filter((r) => r.id !== id));
      if (selected?.id === id) {
        setSelected(null);
      }
    }
  };

  const handleCopyMarkdown = async (rep: InvestigationReport) => {
    try {
      await navigator.clipboard.writeText(exportReportAsMarkdown(rep));
      setCopiedId(rep.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handlePrintPdf = (rep: InvestigationReport) => {
    const res = exportReportAsPrintPdf(rep);
    setPrintStatus({
      severity: res.ok ? 'success' : 'error',
      message: res.ok
        ? `Opened print/PDF view for "${rep.title}". Use "Save as PDF" as destination if exporting a PDF file.`
        : `Print failed (${res.message}). Try downloading the standalone HTML or Markdown report instead.`,
    });
  };

  const filteredReports = reports.filter((r) => {
    if (kindFilter !== 'all' && r.kind !== kindFilter) {
      return false;
    }
    if (severityFilter !== 'all' && r.overallSeverity !== severityFilter) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return (
        r.title.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        (r.dashboardTitle ?? '').toLowerCase().includes(q) ||
        (r.panelTitle ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <PluginPage
      subTitle="Org- and user-isolated investigation archive with filtering, Markdown, JSON, HTML, clipboard, and print-to-PDF export"
      actions={
        <Stack direction="row" gap={1} wrap="wrap">
          <LinkButton size="sm" variant="secondary" icon="link" href="/a/shortpiranha1554-aidoctor-app/multi-signal-correlation">
            Multi-Signal Correlation
          </LinkButton>
          <LinkButton size="sm" variant="secondary" icon="bolt" href="/a/shortpiranha1554-aidoctor-app/live-monitor">
            Live Monitor
          </LinkButton>
          <LinkButton size="sm" variant="secondary" icon="sitemap" href="/a/shortpiranha1554-aidoctor-app/dependency-map">
            Dependency Map
          </LinkButton>
          <LinkButton size="sm" variant="secondary" icon="monitor" href="/a/shortpiranha1554-aidoctor-app/predictive">
            Predictive Forecast
          </LinkButton>
          <Button variant="secondary" icon="sync" onClick={() => void loadReports()}>
            Refresh Archive
          </Button>
        </Stack>
      }
    >
      <div className={s.pageContainer} data-testid="incident-reports-page">
        {printStatus && (
          <Alert
            title="Report Print / PDF"
            severity={printStatus.severity}
            onRemove={() => setPrintStatus(null)}
          >
            {printStatus.message}
          </Alert>
        )}

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Kind">
              <Combobox
                width={18}
                options={[
                  { label: 'All Types', value: 'all' },
                  { label: 'Dashboard', value: 'dashboard' },
                  { label: 'Panel', value: 'panel' },
                  { label: 'RCA', value: 'rca' },
                  { label: 'Logs', value: 'logs' },
                  { label: 'Traces', value: 'traces' },
                  { label: 'Anomaly', value: 'anomaly' },
                ]}
                value={kindFilter}
                onChange={(opt) => setKindFilter(opt?.value || 'all')}
              />
            </InlineField>
            <InlineField label="Severity">
              <Combobox
                width={16}
                options={[
                  { label: 'All', value: 'all' },
                  { label: 'Critical', value: 'critical' },
                  { label: 'High', value: 'high' },
                  { label: 'Medium', value: 'medium' },
                  { label: 'Low', value: 'low' },
                  { label: 'Info', value: 'info' },
                ]}
                value={severityFilter}
                onChange={(opt) => setSeverityFilter(opt?.value || 'all')}
              />
            </InlineField>
            <InlineField label="Search" grow>
              <Input
                width={32}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.currentTarget.value)}
                placeholder="Search title, ID, dashboard, or panel..."
              />
            </InlineField>
          </InlineFieldRow>
        </div>

        {loading ? (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Loading saved investigation reports...</span>
          </Stack>
        ) : reports.length === 0 ? (
          <Alert title="No Saved Investigations Yet" severity="info">
            Run a Dashboard, Panel, RCA, Logs, Traces, or Anomaly scan and click &quot;Save Incident Report&quot; to archive and export investigations here.
          </Alert>
        ) : (
          <div className={s.grid2}>
            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Saved Investigations ({filteredReports.length} / {reports.length})</h4>
              <Stack direction="column" gap={1}>
                {filteredReports.map((rep) => (
                  <div
                    key={rep.id}
                    style={{
                      border: selected?.id === rep.id ? '1px solid #3b82f6' : '1px solid rgba(128,128,128,0.2)',
                      borderRadius: 4,
                      padding: 10,
                    }}
                  >
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <strong>{rep.title}</strong>
                      <SeverityBadge severity={rep.overallSeverity} />
                    </Stack>
                    <div className={s.muted} style={{ margin: '4px 0 8px' }}>
                      {rep.kind.toUpperCase()} • ID: <code>{rep.id}</code> • {new Date(rep.createdAt).toLocaleString()}
                    </div>
                    <Stack direction="row" gap={1} wrap="wrap">
                      <Button size="sm" onClick={() => setSelected(rep)}>
                        Reopen
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="download-alt"
                        onClick={() => downloadTextFile(`${rep.id}.md`, exportReportAsMarkdown(rep), 'text/markdown')}
                      >
                        Markdown
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="download-alt"
                        onClick={() => downloadTextFile(`${rep.id}.json`, exportReportAsJson(rep), 'application/json')}
                      >
                        JSON
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="download-alt"
                        onClick={() => downloadTextFile(`${rep.id}.html`, exportReportAsHtml(rep), 'text/html')}
                      >
                        HTML
                      </Button>
                      <Button size="sm" variant="secondary" icon="document-info" onClick={() => handlePrintPdf(rep)}>
                        PDF / Print
                      </Button>
                      <Button size="sm" variant="secondary" icon="copy" onClick={() => void handleCopyMarkdown(rep)}>
                        {copiedId === rep.id ? 'Copied' : 'Copy'}
                      </Button>
                      <Button size="sm" variant="destructive" icon="trash-alt" onClick={() => void handleDelete(rep.id)}>
                        Delete
                      </Button>
                    </Stack>
                  </div>
                ))}
              </Stack>
            </div>

            <div>
              {selected ? (
                <Stack direction="column" gap={2}>
                  {reports.length > 1 && (
                    <div className={s.card}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <strong style={{ fontSize: 12 }}>Compare With Report</strong>
                        <Combobox
                          width="auto"
                          minWidth={20}
                          options={[
                            { label: 'None (Single View)', value: '' },
                            ...reports
                              .filter((r) => r.id !== selected.id)
                              .map((r) => ({ label: `${r.title} (${r.overallSeverity})`, value: r.id })),
                          ]}
                          value={compareTarget?.id ?? ''}
                          onChange={(opt) => setCompareTarget(reports.find((r) => r.id === opt?.value) ?? null)}
                        />
                      </div>
                      {compareTarget && (
                        <div className={s.codeBox} style={{ marginTop: 8 }}>
                          <div>
                            <strong>Comparison:</strong> <Badge text={selected.overallSeverity} color="blue" /> vs{' '}
                            <Badge text={compareTarget.overallSeverity} color="purple" /> · Issues:{' '}
                            {selected.diagnosis.detectedIssues.length} vs {compareTarget.diagnosis.detectedIssues.length} ·
                            Anomalies:{' '}
                            {selected.anomalies.length ||
                              selected.evidenceRegistry?.filter((e) => e.signalType === 'anomaly').length ||
                              0}{' '}
                            vs{' '}
                            {compareTarget.anomalies.length ||
                              compareTarget.evidenceRegistry?.filter((e) => e.signalType === 'anomaly').length ||
                              0}
                          </div>
                          <div>
                            <strong>New/Unique Issues in Selected:</strong>{' '}
                            {selected.diagnosis.detectedIssues
                              .filter((i) => !compareTarget.diagnosis.detectedIssues.some((ci) => ci.title === i.title))
                              .map((i) => i.title)
                              .join(', ') || 'None'}
                          </div>
                          <div>
                            <strong>Hypotheses Diff ({selected.diagnosis.rootCauseHypotheses.length} vs {compareTarget.diagnosis.rootCauseHypotheses.length}):</strong>{' '}
                            {selected.diagnosis.rootCauseHypotheses.map((h) => `#${h.rank} ${h.statement}`).join(' | ') || 'None'}{' '}
                            <strong>vs</strong>{' '}
                            {compareTarget.diagnosis.rootCauseHypotheses.map((h) => `#${h.rank} ${h.statement}`).join(' | ') || 'None'}
                          </div>
                          <div>
                            <strong>Affected Resources Diff:</strong>{' '}
                            {selected.diagnosis.affectedResources.join(', ') || 'None'} <strong>vs</strong>{' '}
                            {compareTarget.diagnosis.affectedResources.join(', ') || 'None'}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <DiagnosticResultView diagnosis={selected.diagnosis} />
                </Stack>
              ) : (
                <div className={s.card}>
                  <p className={s.muted}>Select an investigation from the list to view full findings, evidence, and remediation steps.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </PluginPage>
  );
};
