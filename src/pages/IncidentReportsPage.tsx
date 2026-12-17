import React, { useCallback, useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Button, Spinner, Stack, useStyles2 } from '@grafana/ui';
import {
  downloadTextFile,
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
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="incident-reports-page">
        <div className={s.cardHeader}>
          <div>
            <h2 style={{ margin: 0 }}>Incident Reports & Investigation History</h2>
            <span className={s.muted}>
              Org- and user-isolated investigation archive with Markdown, JSON, clipboard, and print-to-PDF export
            </span>
          </div>
          <Button variant="secondary" icon="sync" onClick={() => void loadReports()}>
            Refresh Archive
          </Button>
        </div>

        {loading ? (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Loading saved investigation reports...</span>
          </Stack>
        ) : reports.length === 0 ? (
          <Alert title="No Saved Investigations Yet" severity="info">
            Run a Dashboard, Panel, or Root Cause Analysis and click &quot;Save Incident Report&quot; to archive and export investigations here.
          </Alert>
        ) : (
          <div className={s.grid2}>
            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Saved Investigations ({reports.length})</h4>
              <Stack direction="column" gap={1}>
                {reports.map((rep) => (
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
                      ID: <code>{rep.id}</code> • {new Date(rep.createdAt).toLocaleString()}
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
                      <Button size="sm" variant="secondary" icon="document-info" onClick={() => exportReportAsPrintPdf(rep)}>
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
                <DiagnosticResultView diagnosis={selected.diagnosis} />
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
