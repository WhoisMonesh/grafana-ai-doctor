import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Badge, Button, Combobox, InlineField, InlineFieldRow, Input, Stack, useStyles2 } from '@grafana/ui';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../features/anomaly-detection/anomalyEngine';
import { buildLogQueryForDatasource, discoverLogLabelsForDatasource, runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { groupCorrelatedIncidents } from '../services/correlation/incidentGrouping';
import { buildCorrelatedEvidence } from '../services/correlation/correlationEngine';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { listDashboards, listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { computeTelemetryFingerprint } from '../services/realtime/telemetryEngine';
import { getDoctorSharedStyles } from '../styles/theme';
import { AppPluginSettings, CorrelatedIncidentGroup, DashboardSummaryItem, DatasourceHealthItem } from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { SeverityBadge } from '../components/SeverityBadge';

interface LiveIncidentMonitorPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const LiveIncidentMonitorPage: React.FC<LiveIncidentMonitorPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const policy = settingsToRedactionPolicy(settings);

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [dashboardUid, setDashboardUid] = useState('');
  const [lokiUid, setLokiUid] = useState('');
  const [tempoUid, setTempoUid] = useState('');
  const [serviceFilter, setServiceFilter] = useState('');
  const [intervalSec, setIntervalSec] = useState(30);
  const [monitorStatus, setMonitorStatus] = useState<'stopped' | 'running' | 'paused'>('stopped');
  const [cycleCount, setCycleCount] = useState(0);
  const [lastPollAt, setLastPollAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<CorrelatedIncidentGroup[]>([]);

  const pollingRef = useRef(false);
  const lastFingerprintRef = useRef('');

  useEffect(() => {
    void Promise.all([listDashboards('', 50), listDatasourcesWithHealth(false)]).then(([dList, dsList]) => {
      setDashboards(dList);
      setDatasources(dsList);
      if (dList.length > 0) {
        setDashboardUid(dList[0].uid);
      }
      const l = dsList.find((d) => /loki|elastic|opensearch/i.test(d.type));
      if (l) {
        setLokiUid(l.uid);
      }
      const t = dsList.find((d) => /tempo|jaeger/i.test(d.type));
      if (t) {
        setTempoUid(t.uid);
      }
    });
  }, []);

  const executePollCycle = useCallback(async () => {
    if (!dashboardUid || pollingRef.current) {
      return;
    }
    pollingRef.current = true;
    setError(null);
    try {
      const snap = await collectDashboardSnapshot(dashboardUid, { executeQueries: true, fromOverride: 'now-15m', toOverride: 'now' });
      const anomalies = snap.panels.flatMap((p) => detectAnomaliesInFrames(p.frames, getAnomalyConfig(settings?.anomalySensitivity ?? 'medium', 15), p.title, p.unit));

      const lokiDs = datasources.find((d) => d.uid === lokiUid);
      const tempoDs = datasources.find((d) => d.uid === tempoUid);
      const [logsRes, tracesRes] = await Promise.all([
        lokiDs
          ? (async () => {
              const labels = await discoverLogLabelsForDatasource(lokiDs.uid, lokiDs.type, 'now-15m', 'now');
              const q = buildLogQueryForDatasource(lokiDs.type, { fallbackLabels: labels, focusPreset: 'errors', includeText: serviceFilter || undefined });
              return runLogsIntelligence(lokiDs.uid, lokiDs.name, q, policy, 'now-15m', 'now', { maxLines: 500, datasourceType: lokiDs.type, includeBaselineComparison: false });
            })().catch(() => null)
          : Promise.resolve(null),
        tempoDs
          ? runTracesIntelligence(tempoDs.uid, tempoDs.name, serviceFilter || undefined, 200, 'now-15m', 'now', {
              datasourceType: tempoDs.type,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const fp = computeTelemetryFingerprint([
        dashboardUid,
        anomalies.map((a) => `${a.seriesName}:${a.severity}`).join(','),
        logsRes?.errorLineCount ?? 0,
        tracesRes?.failedTracesCount ?? 0,
      ]);

      setLastPollAt(new Date().toISOString());
      setCycleCount((c) => c + 1);

      if (fp === lastFingerprintRef.current && anomalies.length === 0 && (logsRes?.errorLineCount ?? 0) === 0 && (tracesRes?.failedTracesCount ?? 0) === 0) {
        setIncidents((prev) => prev.map((inc) => ({ ...inc, status: 'resolved' })));
        return;
      }
      lastFingerprintRef.current = fp;

      const out = buildCorrelatedEvidence({ timeRange: { from: 'now-15m', to: 'now' }, logsResult: logsRes, tracesResult: tracesRes, anomalies });
      const grouped = groupCorrelatedIncidents({ anomalies, logsResult: logsRes, tracesResult: tracesRes, evidenceRecords: out.evidenceRecords });
      setIncidents(grouped);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Monitoring poll failed.');
    } finally {
      pollingRef.current = false;
    }
  }, [dashboardUid, datasources, lokiUid, policy, serviceFilter, settings, tempoUid]);

  useEffect(() => {
    if (monitorStatus !== 'running') {
      return;
    }
    const timer = window.setInterval(() => {
      void executePollCycle();
    }, intervalSec * 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [executePollCycle, intervalSec, monitorStatus]);

  return (
    <PluginPage
      subTitle="Opt-in browser-session live telemetry monitor (runs only while this tab remains open; deduplicates incidents cleanly)"
      actions={
        <Badge
          text={`Status: ${monitorStatus.toUpperCase()}`}
          color={monitorStatus === 'running' ? 'green' : monitorStatus === 'paused' ? 'orange' : 'purple'}
        />
      }
    >
      <div className={s.pageContainer} data-testid="live-incident-monitor-page">

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Target Dashboard">
              <Combobox
                width={28}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={dashboardUid || null}
                onChange={(opt) => setDashboardUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Logs Correlator">
              <Combobox
                width={20}
                options={[{ label: 'None', value: '' }, ...datasources.filter((d) => /loki|elastic|opensearch/i.test(d.type)).map((d) => ({ label: d.name, value: d.uid }))]}
                value={lokiUid}
                onChange={(opt) => setLokiUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Traces Correlator">
              <Combobox
                width={20}
                options={[{ label: 'None', value: '' }, ...datasources.filter((d) => /tempo|jaeger/i.test(d.type)).map((d) => ({ label: d.name, value: d.uid }))]}
                value={tempoUid}
                onChange={(opt) => setTempoUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Service">
              <Input width={18} value={serviceFilter} onChange={(e) => setServiceFilter(e.currentTarget.value)} placeholder="Optional service" />
            </InlineField>
            <InlineField label="Interval">
              <Combobox
                width={12}
                options={[
                  { label: '15s', value: '15' },
                  { label: '30s', value: '30' },
                  { label: '60s', value: '60' },
                ]}
                value={String(intervalSec)}
                onChange={(opt) => setIntervalSec(Number(opt?.value || 30))}
              />
            </InlineField>
            <Button
              icon="play"
              disabled={!dashboardUid || monitorStatus === 'running'}
              onClick={() => {
                setMonitorStatus('running');
                void executePollCycle();
              }}
            >
              Start Monitoring
            </Button>
            <Button
              variant="secondary"
              icon="pause"
              disabled={monitorStatus !== 'running'}
              onClick={() => setMonitorStatus('paused')}
            >
              Pause
            </Button>
            <Button
              variant="destructive"
              icon="square-shape"
              disabled={monitorStatus === 'stopped'}
              onClick={() => setMonitorStatus('stopped')}
            >
              Stop
            </Button>
          </InlineFieldRow>
          <div className={s.muted} style={{ marginTop: 6 }}>
            Poll Cycles Completed: {cycleCount} {lastPollAt ? `· Last Poll: ${new Date(lastPollAt).toLocaleTimeString()}` : ''}
          </div>
        </div>

        {error && <Alert title="Monitor Poll Error" severity="error">{error}</Alert>}

        <div className={s.card}>
          <h4 style={{ marginTop: 0 }}>Detected Live Incidents ({incidents.length})</h4>
          {incidents.length === 0 ? (
            <p className={s.muted}>
              {monitorStatus === 'stopped'
                ? 'Monitoring is currently stopped. Select a dashboard and click "Start Monitoring" to poll live signals.'
                : 'No active anomalies or error bursts detected in the last 15m window.'}
            </p>
          ) : (
            <Stack direction="column" gap={1}>
              {incidents.map((inc) => (
                <div key={inc.incidentId} style={{ border: '1px solid rgba(128,128,128,0.3)', padding: 10, borderRadius: 4 }}>
                  <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                    <div>
                      <Badge text={inc.incidentId} color="blue" /> <strong>{inc.title}</strong>
                    </div>
                    <Stack direction="row" gap={1}>
                      <SeverityBadge severity={inc.severity} />
                      <Badge
                        text={monitorStatus === 'stopped' && inc.status !== 'resolved' ? `LAST SEEN (${inc.status.toUpperCase()})` : inc.status.toUpperCase()}
                        color={inc.status === 'resolved' ? 'green' : monitorStatus === 'stopped' ? 'orange' : 'red'}
                      />
                    </Stack>
                  </Stack>
                  <div className={s.muted} style={{ marginTop: 4 }}>{inc.summary}</div>
                </div>
              ))}
            </Stack>
          )}
        </div>
      </div>
    </PluginPage>
  );
};
