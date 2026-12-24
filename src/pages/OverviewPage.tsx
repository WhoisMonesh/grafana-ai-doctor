import React, { useCallback, useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Button, LinkButton, Spinner, Stack, useStyles2 } from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { fetchFiringGrafanaAlerts, listDatasourcesWithHealth, listInvestigationReports } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { AppPluginSettings, DatasourceHealthItem, GrafanaAlertSnapshot, InvestigationReport } from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SeverityBadge } from '../components/SeverityBadge';

interface OverviewPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { datasources: discoveredSources, refresh: refreshDiscovery } = useDataSourceDiscovery(settings);

  const [loadingTelemetry, setLoadingTelemetry] = useState(true);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [reports, setReports] = useState<InvestigationReport[]>([]);
  const [firingAlerts, setFiringAlerts] = useState<GrafanaAlertSnapshot[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadOverviewData = useCallback(async () => {
    setLoadingTelemetry(true);
    setLoadError(null);
    try {
      const [dsItems, reportItems, alertItems] = await Promise.all([
        listDatasourcesWithHealth(true),
        listInvestigationReports(),
        fetchFiringGrafanaAlerts(),
      ]);
      setDatasources(dsItems);
      setReports(reportItems);
      setFiringAlerts(alertItems);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Grafana telemetry overview.');
    } finally {
      setLoadingTelemetry(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([listDatasourcesWithHealth(true), listInvestigationReports(), fetchFiringGrafanaAlerts()])
      .then(([dsItems, reportItems, alertItems]) => {
        if (!active) {
          return;
        }
        setDatasources(dsItems);
        setReports(reportItems);
        setFiringAlerts(alertItems);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load Grafana telemetry overview.');
        }
      })
      .finally(() => {
        if (active) {
          setLoadingTelemetry(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const uniqueDashboardsAnalyzed = new Set(reports.map((r) => r.dashboardUid).filter(Boolean)).size;
  const totalPanelsAnalyzed = reports.reduce((acc, r) => acc + (r.findings?.length ? new Set(r.findings.map((f) => f.panelId)).size : 0), 0);
  const activeAnomalies = reports.reduce((acc, r) => acc + (r.anomalies?.length ?? 0), 0);
  const criticalErrors = reports.reduce(
    (acc, r) => acc + (r.findings?.filter((f) => f.severity === 'critical').length ?? 0),
    0
  );
  const failedQueries = reports.reduce(
    (acc, r) => acc + (r.findings?.filter((f) => f.category === 'query_failure').length ?? 0),
    0
  );
  const unhealthyDatasources = datasources.filter((d) => d.healthStatus === 'error');

  const recentFindings = reports.flatMap((r) => r.findings ?? []).slice(0, 6);
  const recentRemediations = reports.flatMap((r) => r.remediations ?? []).slice(0, 5);

  const overallMonitoringState =
    unhealthyDatasources.length > 0 || criticalErrors > 0
      ? 'Attention Required'
      : reports.length > 0 || datasources.length > 0
        ? 'Operational'
        : 'Unavailable (No checks run)';

  return (
    <PluginPage
      subTitle="Real-time diagnostic telemetry from your Grafana instance, datasources, and saved investigations"
      actions={
        <Stack direction="row" gap={1}>
          <Button
            variant="secondary"
            icon="sync"
            onClick={() => void Promise.all([status.refresh(), loadOverviewData(), refreshDiscovery()])}
          >
            Refresh Status
          </Button>
          <LinkButton variant="secondary" icon="database" href={`${PLUGIN_BASE_URL}/${ROUTES.DataSources}`}>
            Data Sources ({discoveredSources.length})
          </LinkButton>
          <LinkButton icon="apps" href={`${PLUGIN_BASE_URL}/${ROUTES.Dashboards}`}>
            Analyze Dashboard
          </LinkButton>
        </Stack>
      }
    >
      <div className={s.pageContainer} data-testid="ai-overview-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        {loadError && (
          <Alert title="Telemetry Load Error" severity="error">
            {loadError}
          </Alert>
        )}

        {loadingTelemetry ? (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Checking data-source health and investigation history...</span>
          </Stack>
        ) : (
          <>
            <div className={s.grid4}>
              <div className={s.statCard}>
                <span className={s.muted}>Overall Monitoring Health</span>
                <span className={s.statValue}>{overallMonitoringState}</span>
                <span className={s.muted}>{datasources.length} datasource(s) inspected</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Dashboards Analyzed</span>
                <span className={s.statValue}>{reports.length > 0 ? uniqueDashboardsAnalyzed : 0}</span>
                <span className={s.muted}>{reports.length} saved investigation(s)</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Panels Analyzed</span>
                <span className={s.statValue}>{totalPanelsAnalyzed}</span>
                <span className={s.muted}>From recorded investigations</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Active Anomalies</span>
                <span className={s.statValue}>{activeAnomalies}</span>
                <span className={s.muted}>Statistical series deviations</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Critical Errors</span>
                <span className={s.statValue}>{criticalErrors}</span>
                <span className={s.muted}>Confirmed critical findings</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Failed Queries</span>
                <span className={s.statValue}>{failedQueries}</span>
                <span className={s.muted}>Query execution failures</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Datasource Connectivity Issues</span>
                <span className={s.statValue}>{unhealthyDatasources.length}</span>
                <span className={s.muted}>Live `/health` checks</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>RBAC Context</span>
                <span className={s.statValue}>{status.capabilities?.userRole || 'Unavailable'}</span>
                <span className={s.muted}>{status.capabilities?.userLogin || 'Auth context pending'}</span>
              </div>
            </div>

            <div className={s.grid2}>
              <div className={s.card}>
                <div className={s.cardHeader}>
                  <h4 style={{ margin: 0 }}>Data-Source Connectivity</h4>
                  <Stack direction="row" gap={1}>
                    <LinkButton size="sm" variant="secondary" href={`${PLUGIN_BASE_URL}/${ROUTES.DataSources}`}>
                      Data Sources
                    </LinkButton>
                    <LinkButton size="sm" variant="secondary" href={`${PLUGIN_BASE_URL}/${ROUTES.Metrics}`}>
                      Metrics
                    </LinkButton>
                  </Stack>
                </div>
                {datasources.length === 0 ? (
                  <p className={s.muted}>No data sources available or user lacks permission to list data sources.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {datasources.map((ds) => (
                      <div key={ds.uid} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <strong>{ds.name}</strong> <span className={s.muted}>({ds.type})</span>
                          {ds.healthMessage && <div className={s.muted}>{ds.healthMessage}</div>}
                        </div>
                        <SeverityBadge severity={ds.healthStatus === 'ok' ? 'info' : ds.healthStatus === 'error' ? 'critical' : 'medium'} />
                      </div>
                    ))}
                  </Stack>
                )}
              </div>

              <div className={s.card}>
                <div className={s.cardHeader}>
                  <h4 style={{ margin: 0 }}>Recent Investigations</h4>
                  <LinkButton size="sm" variant="secondary" href={`${PLUGIN_BASE_URL}/${ROUTES.Reports}`}>
                    All Reports
                  </LinkButton>
                </div>
                {reports.length === 0 ? (
                  <p className={s.muted}>
                    No investigations saved yet. Run Dashboard Analyzer, Panel Analyzer, or Root Cause Analysis to persist findings.
                  </p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {reports.slice(0, 5).map((rep) => (
                      <div key={rep.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <strong>{rep.title}</strong>
                          <div className={s.muted}>
                            {rep.kind.toUpperCase()} • {new Date(rep.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <SeverityBadge severity={rep.overallSeverity} />
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            </div>

            <div className={s.grid2}>
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Recent Findings</h4>
                {recentFindings.length === 0 ? (
                  <p className={s.muted}>No findings recorded yet. Select a dashboard in Dashboard Analyzer to inspect panels.</p>
                ) : (
                  <ul className={s.listReset}>
                    {recentFindings.map((f) => (
                      <li key={f.id}>
                        <SeverityBadge severity={f.severity} /> <strong>{f.panelTitle}:</strong> {f.title}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Recommended Actions</h4>
                {recentRemediations.length === 0 ? (
                  <p className={s.muted}>No pending recommended actions.</p>
                ) : (
                  <ul className={s.listReset}>
                    {recentRemediations.map((rem) => (
                      <li key={rem.id}>
                        <strong>{rem.title}</strong> ({rem.affectedComponent}) — {rem.verificationProcedure}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className={s.card}>
              <div className={s.cardHeader}>
                <h4 style={{ margin: 0 }}>Active Firing Grafana Alerts ({firingAlerts.length})</h4>
                <LinkButton size="sm" variant="secondary" href={`${PLUGIN_BASE_URL}/${ROUTES.RCA}`}>
                  Correlate in RCA
                </LinkButton>
              </div>
              {firingAlerts.length === 0 ? (
                <p className={s.muted}>No active firing alerts returned by Grafana Unified Alerting (or alerting API is unavailable for your role).</p>
              ) : (
                <Stack direction="column" gap={1}>
                  {firingAlerts.slice(0, 8).map((a) => (
                    <div key={a.fingerprint} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                      <div>
                        <strong>{a.name}</strong>{' '}
                        <span className={s.muted}>• since {new Date(a.startsAt).toLocaleString()}</span>
                        {a.summary && <div className={s.muted}>{a.summary}</div>}
                      </div>
                      <SeverityBadge severity={a.severity === 'critical' ? 'critical' : 'high'} />
                    </div>
                  ))}
                </Stack>
              )}
            </div>
          </>
        )}
      </div>
    </PluginPage>
  );
};
