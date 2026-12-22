import React from 'react';
import { Badge, Stack, useStyles2 } from '@grafana/ui';
import { UnifiedIncidentTimelineEvent } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';
import { SeverityBadge } from './SeverityBadge';

interface IncidentTimelineViewProps {
  events: UnifiedIncidentTimelineEvent[];
}

export const IncidentTimelineView: React.FC<IncidentTimelineViewProps> = ({ events }) => {
  const s = useStyles2(getDoctorSharedStyles);

  if (events.length === 0) {
    return (
      <div className={s.card} data-testid="timeline-empty">
        <h4 style={{ marginTop: 0 }}>Unified Incident Timeline</h4>
        <p className={s.muted}>No timestamped telemetry events observed across metrics, logs, or traces.</p>
      </div>
    );
  }

  return (
    <div className={s.card} data-testid="incident-timeline-view">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Unified Cross-Signal Incident Timeline</h4>
          <span className={s.muted}>
            Ordered chronologically strictly from real telemetry sample, log, anomaly, and trace timestamps.
          </span>
        </div>
        <Badge text={`${events.length} events`} color="blue" />
      </div>

      <Stack direction="column" gap={1.5}>
        {events.map((evt) => (
          <div
            key={evt.id}
            style={{
              borderLeft: '3px solid #5794f2',
              paddingLeft: 12,
              paddingTop: 4,
              paddingBottom: 4,
            }}
          >
            <Stack direction="row" gap={1} alignItems="center" wrap>
              <code style={{ fontSize: 12 }}>{evt.timestamp}</code>
              <Badge text={evt.signalType.toUpperCase()} color="purple" />
              <SeverityBadge severity={evt.severity} />
              {evt.evidenceId && <Badge text={evt.evidenceId} color="blue" />}
              <strong>{evt.title}</strong>
            </Stack>
            <div className={s.muted} style={{ marginTop: 4 }}>
              {evt.detail}
            </div>
          </div>
        ))}
      </Stack>
    </div>
  );
};
