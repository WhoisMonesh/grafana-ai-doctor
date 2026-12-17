import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Badge,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Input,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { AppPluginSettings, DatasourceHealthItem, LogsAnalysisResult } from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { SeverityBadge } from '../components/SeverityBadge';

interface LogsIntelligencePageProps {
  settings?: Partial<AppPluginSettings>;
}

export const LogsIntelligencePage: React.FC<LogsIntelligencePageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const redactionPolicy = settingsToRedactionPolicy(settings);

  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [logql, setLogql] = useState('{job=~".+"} |= "error"');
  const [fromRange, setFromRange] = useState('now-1h');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LogsAnalysisResult | null>(null);

  useEffect(() => {
    void listDatasourcesWithHealth(false).then((list) => {
      const logDs = list.filter((d) => /loki|elastic|opensearch|cloudwatch/i.test(d.type));
      setDatasources(logDs);
      if (logDs.length > 0) {
        setSelectedUid(logDs[0].uid);
      }
    });
  }, []);

  const analyzeLogs = async () => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await runLogsIntelligence(ds.uid, ds.name, logql, redactionPolicy, fromRange, 'now');
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Log query execution failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="logs-intelligence-page">
        <div>
          <h2 style={{ margin: 0 }}>Logs Intelligence</h2>
          <span className={s.muted}>
            Cluster recurring error signatures from Loki with automatic secret/PII redaction and data minimization
          </span>
        </div>

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Log Data Source">
              <Combobox
                width={28}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
                placeholder="No Loki/log data source found"
              />
            </InlineField>
            <InlineField label="LogQL Query" grow>
              <Input
                width={42}
                value={logql}
                onChange={(e) => setLogql(e.currentTarget.value)}
                placeholder='{namespace="prod"} |= "error"'
              />
            </InlineField>
            <InlineField label="Window">
              <Combobox
                width={15}
                options={[
                  { label: 'Last 15m', value: 'now-15m' },
                  { label: 'Last 1h', value: 'now-1h' },
                  { label: 'Last 6h', value: 'now-6h' },
                ]}
                value={fromRange}
                onChange={(opt) => setFromRange(opt?.value || 'now-1h')}
              />
            </InlineField>
            <Button icon="file-alt" onClick={() => void analyzeLogs()} disabled={!selectedUid || running}>
              {running ? 'Clustering Logs...' : 'Analyze Logs'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Logs Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Fetching logs, redacting sensitive values, and clustering recurring patterns...</span>
          </Stack>
        )}

        {result && (
          <>
            <div className={s.grid4}>
              <div className={s.statCard}>
                <span className={s.muted}>Lines Analyzed</span>
                <span className={s.statValue}>{result.totalLinesAnalyzed}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Error / Warning Lines</span>
                <span className={s.statValue}>{result.errorLineCount}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Clustered Patterns</span>
                <span className={s.statValue}>{result.clusters.length}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Secrets / PII Redacted</span>
                <span className={s.statValue}>{result.redactedItemsCount}</span>
              </div>
            </div>

            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Clustered Error Patterns</h4>
              {result.clusters.length === 0 ? (
                <p className={s.muted}>No log lines matched the query in the selected time window.</p>
              ) : (
                <Stack direction="column" gap={1.5}>
                  {result.clusters.map((c) => (
                    <div key={c.fingerprint} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 10 }}>
                      <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                        <SeverityBadge severity={c.severity} />
                        <Badge text={c.category} color="blue" />
                        <Badge text={`${c.count} occurrences`} color="purple" />
                        <span className={s.muted}>
                          {c.firstSeen} → {c.lastSeen}
                        </span>
                      </Stack>
                      <div style={{ marginTop: 6 }}>
                        <strong>Pattern:</strong> <code>{c.pattern}</code>
                      </div>
                      <pre className={s.codeBox}>{c.redactedExampleLine}</pre>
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
