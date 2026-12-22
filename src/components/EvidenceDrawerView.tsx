import React, { useMemo, useState } from 'react';
import { Badge, Button, Input, Stack, useStyles2 } from '@grafana/ui';
import { EvidenceRecord, TelemetrySignalType } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';

interface EvidenceDrawerViewProps {
  records: EvidenceRecord[];
}

export const EvidenceDrawerView: React.FC<EvidenceDrawerViewProps> = ({ records }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [search, setSearch] = useState('');
  const [signalFilter, setSignalFilter] = useState<'all' | TelemetrySignalType>('all');
  const [expandedId, setExpandedId] = useState<string | null>(records[0]?.id ?? null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (signalFilter !== 'all' && r.signalType !== signalFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        r.id.toLowerCase().includes(q) ||
        r.service.toLowerCase().includes(q) ||
        r.resourceIdentity.toLowerCase().includes(q) ||
        r.sanitizedSummary.toLowerCase().includes(q)
      );
    });
  }, [records, search, signalFilter]);

  const buildExploreHref = (record: EvidenceRecord): string | null => {
    if (!record.datasourceUid || record.datasourceUid === 'correlation-engine' || record.datasourceUid === 'dashboard-panel') {
      return null;
    }
    const expr = record.queryRef.replace(/^panel:/, '');
    const left = encodeURIComponent(
      JSON.stringify({
        datasource: record.datasourceUid,
        queries: [{ refId: 'A', expr, query: expr }],
        range: record.timeRange,
      })
    );
    return `/explore?left=${left}`;
  };

  if (records.length === 0) {
    return (
      <div className={s.card} data-testid="evidence-drawer-empty">
        <h4 style={{ marginTop: 0 }}>Evidence Registry</h4>
        <p className={s.muted}>No evidence records collected yet. Run an investigation to inspect raw sanitized evidence.</p>
      </div>
    );
  }

  return (
    <div className={s.card} data-testid="evidence-drawer-view">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Evidence Registry ({records.length} records)</h4>
          <span className={s.muted}>
            Every diagnostic conclusion and root-cause claim references verified records below.
          </span>
        </div>
        <Stack direction="row" gap={1} wrap>
          {(['all', 'metric', 'log', 'trace', 'anomaly', 'correlation'] as const).map((sig) => (
            <Button
              key={sig}
              size="sm"
              variant={signalFilter === sig ? 'primary' : 'secondary'}
              onClick={() => setSignalFilter(sig)}
            >
              {sig === 'all' ? 'All' : sig.toUpperCase()}
            </Button>
          ))}
        </Stack>
      </div>

      <div style={{ marginBottom: 12 }}>
        <Input
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          placeholder="Filter by ID (MET-001, LOG-001), service, pod, or message..."
        />
      </div>

      <Stack direction="column" gap={1}>
        {filtered.map((rec) => {
          const isOpen = expandedId === rec.id;
          const exploreHref = buildExploreHref(rec);
          const sigColor =
            rec.signalType === 'anomaly' || rec.signalType === 'alert'
              ? 'red'
              : rec.signalType === 'log'
                ? 'orange'
                : rec.signalType === 'trace'
                  ? 'purple'
                  : rec.signalType === 'correlation'
                    ? 'green'
                    : 'blue';

          return (
            <div
              key={rec.id}
              style={{
                border: '1px solid rgba(128, 128, 128, 0.3)',
                borderRadius: 4,
                padding: '10px 12px',
              }}
            >
              <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Badge text={rec.id} color={sigColor} />
                  <strong>{rec.service}</strong>
                  <span className={s.muted}>{rec.resourceIdentity}</span>
                  <Badge text={rec.dataQuality} color={rec.dataQuality === 'complete' ? 'green' : 'orange'} />
                </div>
                <Stack direction="row" gap={1}>
                  {exploreHref && (
                    <a href={exploreHref} target="_blank" rel="noreferrer">
                      <Button size="sm" variant="secondary" icon="compass">
                        Explore
                      </Button>
                    </a>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => setExpandedId(isOpen ? null : rec.id)}>
                    {isOpen ? 'Hide Telemetry' : 'Inspect Telemetry'}
                  </Button>
                </Stack>
              </Stack>

              <div style={{ marginTop: 6 }}>{rec.sanitizedSummary}</div>

              {isOpen && (
                <div className={s.codeBox} style={{ marginTop: 8 }}>
                  <div>Observed: {rec.observedValue}</div>
                  {rec.baselineValue && <div>Baseline: {rec.baselineValue}</div>}
                  <div>Datasource UID: {rec.datasourceUid}</div>
                  <div>Query / Ref: {rec.queryRef}</div>
                  <div>Timestamp: {rec.timestamp}</div>
                  <div>Retrieved At: {rec.retrievedAt}</div>
                  {rec.correlationIds.length > 0 && <div>Correlation IDs: {rec.correlationIds.join(', ')}</div>}
                </div>
              )}
            </div>
          );
        })}
      </Stack>
    </div>
  );
};
