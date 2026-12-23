import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Badge, Button, Combobox, InlineField, InlineFieldRow, Input, Spinner, Stack, useStyles2 } from '@grafana/ui';
import { generatePredictiveForecasts } from '../features/predictive/predictiveEngine';
import { executePanelQueries } from '../services/datasource/datasourceService';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { listDashboards, listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { AppPluginSettings, DashboardSummaryItem, DatasourceHealthItem, PredictiveForecastResult } from '../types';

interface PredictiveIntelligencePageProps {
  settings?: Partial<AppPluginSettings>;
}

export const PredictiveIntelligencePage: React.FC<PredictiveIntelligencePageProps> = () => {
  const s = useStyles2(getDoctorSharedStyles);
  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [sourceMode, setSourceMode] = useState<'dashboard' | 'query'>('dashboard');
  const [dashboardUid, setDashboardUid] = useState('');
  const [dsUid, setDsUid] = useState('');
  const [customQuery, setCustomQuery] = useState('');
  const [horizonMin, setHorizonMin] = useState(180);
  const [historyRange, setHistoryRange] = useState('now-6h');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forecasts, setForecasts] = useState<PredictiveForecastResult[]>([]);

  useEffect(() => {
    void Promise.all([listDashboards('', 60), listDatasourcesWithHealth(false)]).then(([dList, dsList]) => {
      const metricDs = dsList.filter((d) => /prometheus|mimir|victoriametrics|influx|graphite|cloudwatch/i.test(d.type));
      setDashboards(dList);
      setDatasources(metricDs);
      if (dList.length > 0) {
        setDashboardUid(dList[0].uid);
      }
      if (metricDs.length > 0) {
        setDsUid(metricDs[0].uid);
      }
    });
  }, []);

  const runForecast = async () => {
    setRunning(true);
    setError(null);
    try {
      let frames = [];
      if (sourceMode === 'dashboard') {
        if (!dashboardUid) {
          throw new Error('Select a dashboard first.');
        }
        const snap = await collectDashboardSnapshot(dashboardUid, {
          executeQueries: true,
          fromOverride: historyRange,
          toOverride: 'now',
        });
        frames = snap.panels.flatMap((p) => p.frames);
      } else {
        const ds = datasources.find((d) => d.uid === dsUid);
        if (!ds || !customQuery.trim()) {
          throw new Error('Select a metric data source and enter a historical query.');
        }
        const out = await executePanelQueries(
          [{ refId: 'F', datasourceUid: ds.uid, datasourceType: ds.type, rawExpr: customQuery.trim() }],
          ds.uid,
          historyRange,
          'now'
        );
        if (out.status === 'error') {
          throw new Error(out.errors.join('; ') || 'Forecast query failed.');
        }
        frames = out.frames;
      }

      setForecasts(generatePredictiveForecasts(frames, horizonMin));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Forecast generation failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage
      subTitle="Statistical Ordinary Least Squares (OLS) linear trend forecasting with R² quality gates and 95% prediction intervals. Unreliable/noisy series are explicitly suppressed."
    >
      <div className={s.pageContainer} data-testid="predictive-intelligence-page">

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Input Source">
              <Combobox
                width={20}
                options={[
                  { label: 'Dashboard History', value: 'dashboard' },
                  { label: 'Metric Query', value: 'query' },
                ]}
                value={sourceMode}
                onChange={(opt) => {
                  const next = (opt?.value as 'dashboard' | 'query') || 'dashboard';
                  setSourceMode(next);
                  setError(null);
                  setForecasts([]);
                  if (next === 'query' && !dsUid && datasources.length > 0) {
                    setDsUid(datasources[0].uid);
                  }
                }}
              />
            </InlineField>
            {sourceMode === 'dashboard' ? (
              <InlineField label="Dashboard">
                <Combobox
                  width={28}
                  options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                  value={dashboardUid || null}
                  onChange={(opt) => setDashboardUid(opt?.value || '')}
                />
              </InlineField>
            ) : (
              <>
                <InlineField label="Datasource">
                  <Combobox
                    width={22}
                    options={datasources.map((d) => ({ label: d.name, value: d.uid }))}
                    value={dsUid || null}
                    onChange={(opt) => setDsUid(opt?.value || '')}
                  />
                </InlineField>
                <InlineField label="Query">
                  <Input width={30} value={customQuery} onChange={(e) => setCustomQuery(e.currentTarget.value)} placeholder="node_filesystem_avail_bytes" />
                </InlineField>
              </>
            )}
            <InlineField label="History Window">
              <Combobox
                width={14}
                options={[
                  { label: 'Last 1h', value: 'now-1h' },
                  { label: 'Last 3h', value: 'now-3h' },
                  { label: 'Last 6h', value: 'now-6h' },
                  { label: 'Last 24h', value: 'now-24h' },
                ]}
                value={historyRange}
                onChange={(opt) => setHistoryRange(opt?.value || 'now-6h')}
              />
            </InlineField>
            <InlineField label="Horizon">
              <Combobox
                width={14}
                options={[
                  { label: '+1h', value: '60' },
                  { label: '+3h', value: '180' },
                  { label: '+12h', value: '720' },
                ]}
                value={String(horizonMin)}
                onChange={(opt) => setHorizonMin(Number(opt?.value || 180))}
              />
            </InlineField>
            <Button icon="monitor" onClick={() => void runForecast()} disabled={running}>
              {running ? 'Calculating OLS Projections...' : 'Compute Evidence-Based Forecast'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && <Alert title="Forecast Error" severity="error">{error}</Alert>}
        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Evaluating historical slopes, R² goodness-of-fit, and prediction intervals...</span>
          </Stack>
        )}

        {forecasts.length > 0 && (
          <Stack direction="column" gap={1.5}>
            {forecasts.map((fc) => (
              <div key={fc.id} className={s.card}>
                <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                  <div>
                    <Badge text={fc.category.replace(/_/g, ' ')} color="purple" /> <strong>{fc.metricName}</strong>
                  </div>
                  <Stack direction="row" gap={1}>
                    <Badge text={`R²=${fc.rSquared}`} color="blue" />
                    <Badge
                      text={
                        fc.dataQuality === 'suppressed_insufficient_history' && fc.suppressedReason?.includes('R²')
                          ? 'suppressed (low linear fit)'
                          : fc.dataQuality.replace(/_/g, ' ')
                      }
                      color={fc.dataQuality === 'reliable' ? 'green' : fc.dataQuality === 'low_confidence' ? 'orange' : 'red'}
                    />
                    {fc.estimatedThresholdBreachHours !== null && (
                      <Badge text={`Threshold ETA ~${fc.estimatedThresholdBreachHours}h`} color="red" />
                    )}
                  </Stack>
                </Stack>
                <div style={{ marginTop: 6 }}>{fc.explanation}</div>
                <div className={s.muted} style={{ marginTop: 4 }}>
                  Assumptions: {fc.assumptions.join(' ')}
                </div>
              </div>
            ))}
          </Stack>
        )}
      </div>
    </PluginPage>
  );
};
