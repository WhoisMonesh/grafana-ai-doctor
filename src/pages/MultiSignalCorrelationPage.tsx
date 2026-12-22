import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PluginPage } from '@grafana/runtime';
import { Alert, Badge, Button, Combobox, InlineField, InlineFieldRow, Input, Spinner, Stack, useStyles2 } from '@grafana/ui';
import { groupCorrelatedIncidents } from '../services/correlation/incidentGrouping';
import { buildCorrelatedEvidence } from '../services/correlation/correlationEngine';
import { buildLogqlFromFilters, discoverLokiLabels, runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../features/anomaly-detection/anomalyEngine';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { fetchFiringGrafanaAlerts, listDashboards, listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  CorrelatedIncidentGroup,
  CorrelationLink,
  DashboardSummaryItem,
  DatasourceHealthItem,
  EvidenceRecord,
  ServiceDependencyGraph,
  UnifiedIncidentTimelineEvent,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { EvidenceDrawerView } from '../components/EvidenceDrawerView';
import { IncidentTimelineView } from '../components/IncidentTimelineView';
import { ServiceDependencyGraphView } from '../components/ServiceDependencyGraphView';
import { SeverityBadge } from '../components/SeverityBadge';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface MultiSignalCorrelationPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const MultiSignalCorrelationPage: React.FC<MultiSignalCorrelationPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const policy = settingsToRedactionPolicy(settings);

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [dashboardUid, setDashboardUid] = useState(() => new URLSearchParams(location.search).get('dashboardUid') || '');
  const [lokiUid, setLokiUid] = useState('');
  const [tempoUid, setTempoUid] = useState('');
  const [serviceFilter, setServiceFilter] = useState(() => new URLSearchParams(location.search).get('service') || '');
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<CorrelatedIncidentGroup[]>([]);
  const [evidenceRecords, setEvidenceRecords] = useState<EvidenceRecord[]>([]);
  const [correlations, setCorrelations] = useState<CorrelationLink[]>([]);
  const [timeline, setTimeline] = useState<UnifiedIncidentTimelineEvent[]>([]);
  const [graph, setGraph] = useState<ServiceDependencyGraph | null>(null);

  useEffect(() => {
    const qp = new URLSearchParams(location.search);
    const uid = qp.get('dashboardUid') || '';

    void Promise.all([listDashboards('', 60), listDatasourcesWithHealth(false)]).then(([dList, dsList]) => {
      setDashboards(dList);
      setDatasources(dsList);
      if (uid) {
        setDashboardUid(uid);
      } else if (dList.length > 0) {
        setDashboardUid(dList[0].uid);
      }
      const l = dsList.find((d) => /loki|elastic|opensearch/i.test(d.type));
      const tr = dsList.find((d) => /tempo|jaeger/i.test(d.type));
      if (l) {
        setLokiUid(l.uid);
      }
      if (tr) {
        setTempoUid(tr.uid);
      }
    });
  }, [location.search]);

  const correlateAll = async () => {
    setRunning(true);
    setError(null);
    try {
      const snap = dashboardUid
        ? await collectDashboardSnapshot(dashboardUid, { executeQueries: true, fromOverride: fromRange, toOverride: toRange })
        : null;
      const lokiDs = datasources.find((d) => d.uid === lokiUid);
      const tempoDs = datasources.find((d) => d.uid === tempoUid);

      const logsPromise = lokiDs
        ? (async () => {
            const labels = await discoverLokiLabels(lokiDs.uid, fromRange, toRange);
            const q = buildLogqlFromFilters({ fallbackLabels: labels, focusPreset: 'errors', includeText: serviceFilter || undefined });
            return runLogsIntelligence(lokiDs.uid, lokiDs.name, q, policy, fromRange, toRange, { maxLines: 1000, datasourceType: lokiDs.type });
          })().catch(() => null)
        : Promise.resolve(null);

      const tracesPromise = tempoDs
        ? runTracesIntelligence(tempoDs.uid, tempoDs.name, serviceFilter, 400, fromRange, toRange, { datasourceType: tempoDs.type }).catch(() => null)
        : Promise.resolve(null);

      const [logsRes, tracesRes, firingAlerts] = await Promise.all([logsPromise, tracesPromise, fetchFiringGrafanaAlerts()]);

      const anomalies = snap
        ? snap.panels.flatMap((p) => detectAnomaliesInFrames(p.frames, getAnomalyConfig(settings?.anomalySensitivity ?? 'medium', 60), p.title, p.unit))
        : [];

      const out = buildCorrelatedEvidence({
        timeRange: { from: fromRange, to: toRange },
        logsResult: logsRes,
        tracesResult: tracesRes,
        anomalies,
        panelContext: snap?.panels.map((p) => ({
          panelTitle: p.title,
          datasourceUid: p.targets[0]?.datasourceUid,
          summaryText: p.queryErrors.length > 0 ? p.queryErrors.join('; ') : `Rows=${p.dataSummary.totalRows}`,
        })),
      });

      for (const a of firingAlerts) {
        out.registry.add({
          signalType: 'alert',
          datasourceUid: 'grafana-alerting',
          service: a.labels.service || 'alerting',
          resourceIdentity: a.name,
          timestamp: a.startsAt || new Date().toISOString(),
          timeRange: { from: fromRange, to: toRange },
          queryRef: `alert:${a.fingerprint}`,
          observedValue: `${a.state} (${a.severity})`,
          rawSummary: `${a.name}: ${a.summary}`,
          dataQuality: 'complete',
        });
      }

      const grouped = groupCorrelatedIncidents({
        anomalies,
        logsResult: logsRes,
        tracesResult: tracesRes,
        evidenceRecords: out.registry.getAll(),
      });

      setIncidents(grouped);
      setEvidenceRecords(out.registry.getAll());
      setCorrelations(out.correlationLinks);
      setTimeline(out.timelineEvents);
      setGraph(out.dependencyGraph);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Multi-signal correlation failed.');
    } finally {
      setRunning(false);
    }
  };

  const lokiSources = datasources.filter((d) => /loki|elastic|opensearch/i.test(d.type));
  const tempoSources = datasources.filter((d) => /tempo|jaeger/i.test(d.type));

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="multi-signal-correlation-page">
        <div>
          <h2 style={{ margin: 0 }}>Multi-Signal Correlation & Incident Grouping</h2>
          <span className={s.muted}>
            Unify dashboard Metrics, Loki Logs, Tempo Traces, Annotations, and Firing Alerts into deduplicated per-service incidents
          </span>
        </div>

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Dashboard">
              <Combobox
                width={28}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={dashboardUid || null}
                onChange={(opt) => setDashboardUid(opt?.value || '')}
              />
            </InlineField>
            {lokiSources.length > 0 && (
              <InlineField label="Logs Source">
                <Combobox
                  width={22}
                  options={[{ label: 'None', value: '' }, ...lokiSources.map((d) => ({ label: d.name, value: d.uid }))]}
                  value={lokiUid}
                  onChange={(opt) => setLokiUid(opt?.value || '')}
                />
              </InlineField>
            )}
            {tempoSources.length > 0 && (
              <InlineField label="Traces Source">
                <Combobox
                  width={22}
                  options={[{ label: 'None', value: '' }, ...tempoSources.map((d) => ({ label: d.name, value: d.uid }))]}
                  value={tempoUid}
                  onChange={(opt) => setTempoUid(opt?.value || '')}
                />
              </InlineField>
            )}
            <InlineField label="Service Filter">
              <Input width={20} value={serviceFilter} onChange={(e) => setServiceFilter(e.currentTarget.value)} placeholder="Optional service filter" />
            </InlineField>
            <TimeRangeSelector
              from={fromRange}
              to={toRange}
              onChange={(f, t) => {
                setFromRange(f);
                setToRange(t);
              }}
            />
            <Button icon="link" onClick={() => void correlateAll()} disabled={running}>
              {running ? 'Building Evidence Graph...' : 'Correlate All Signals'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && <Alert title="Correlation Error" severity="error">{error}</Alert>}
        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Collecting metrics, logs, traces, and alerts...</span>
          </Stack>
        )}

        {incidents.length > 0 && (
          <div className={s.card}>
            <h4 style={{ marginTop: 0 }}>Deduplicated Service Incidents ({incidents.length})</h4>
            <Stack direction="column" gap={1}>
              {incidents.map((inc) => (
                <div key={inc.incidentId} style={{ border: '1px solid rgba(128,128,128,0.3)', padding: 10, borderRadius: 4 }}>
                  <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                    <div>
                      <Badge text={inc.incidentId} color="purple" /> <strong>{inc.title}</strong>
                    </div>
                    <Stack direction="row" gap={1}>
                      <SeverityBadge severity={inc.severity} />
                      <Badge text={`Strength: ${inc.correlationStrength}`} color={inc.correlationStrength === 'strong' ? 'green' : 'blue'} />
                    </Stack>
                  </Stack>
                  <div className={s.muted} style={{ marginTop: 4 }}>{inc.summary} · Window: {inc.firstSeen} → {inc.lastSeen}</div>
                </div>
              ))}
            </Stack>
          </div>
        )}

        {correlations.length > 0 && (
          <div className={s.card}>
            <h4 style={{ marginTop: 0 }}>Cross-Signal Relationship Edges ({correlations.length})</h4>
            <ul className={s.listReset}>
              {correlations.map((c) => (
                <li key={c.id}>
                  <Badge text={c.evidenceId} color="green" /> <Badge text={c.strength} color={c.strength === 'strong' ? 'blue' : 'orange'} />{' '}
                  <strong>{c.sourceEvidenceId} ↔ {c.targetEvidenceId}</strong> ({c.relationshipType}) — {c.reason} <em>({c.causalDisclaimer})</em>
                </li>
              ))}
            </ul>
          </div>
        )}

        {graph && <ServiceDependencyGraphView graph={graph} evidenceRecords={evidenceRecords} />}
        {timeline.length > 0 && <IncidentTimelineView events={timeline} />}
        {evidenceRecords.length > 0 && <EvidenceDrawerView records={evidenceRecords} />}
      </div>
    </PluginPage>
  );
};
