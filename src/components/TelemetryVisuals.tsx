import React, { useState } from 'react';
import { Badge, Stack, useStyles2 } from '@grafana/ui';
import { getDoctorSharedStyles } from '../styles/theme';

export const CapacityBar: React.FC<{ valuePercent: number; label: string; detail?: string }> = ({
  valuePercent,
  label,
  detail,
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const clamped = Math.max(0, Math.min(100, valuePercent));
  const color = clamped >= 95 ? '#ef4444' : clamped >= 85 ? '#f59e0b' : '#22c55e';

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 3, flexWrap: 'wrap' }}>
        <code style={{ fontSize: 12 }}>{label}</code>
        <span style={{ fontSize: 12, fontWeight: 600, color }}>
          {valuePercent.toFixed(1)}% {detail ? <span className={s.muted}>({detail})</span> : null}
        </span>
      </div>
      <div style={{ height: 6, width: '100%', background: 'rgba(128,128,128,0.2)', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${clamped}%`, height: '100%', background: color, borderRadius: 3 }} />
      </div>
    </div>
  );
};

export const LogTrendTimeline: React.FC<{
  buckets: Array<{ timestamp: string; total: number; errors: number }>;
}> = ({ buckets }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (buckets.length === 0) {
    return null;
  }

  const maxCount = Math.max(1, ...buckets.map((b) => b.total));
  const activeBucket = hoveredIdx !== null ? buckets[hoveredIdx] : buckets[buckets.length - 1];

  return (
    <div className={s.card}>
      <div className={s.cardHeader}>
        <h4 style={{ margin: 0 }}>Log & Error Volume Timeline ({buckets.length} bucket(s))</h4>
        {activeBucket && (
          <Stack direction="row" gap={1} alignItems="center">
            <Badge text={`${activeBucket.timestamp.slice(11, 16)} UTC`} color="blue" />
            <Badge text={`${activeBucket.total} total`} color="purple" />
            <Badge text={`${activeBucket.errors} errors`} color={activeBucket.errors > 0 ? 'red' : 'green'} />
          </Stack>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 74, paddingTop: 8 }}>
        {buckets.map((b, idx) => {
          const totalPct = Math.max(6, Math.round((b.total / maxCount) * 100));
          const errPct = b.total > 0 ? Math.round((b.errors / b.total) * 100) : 0;
          return (
            <div
              key={b.timestamp}
              onMouseEnter={() => setHoveredIdx(idx)}
              title={`${b.timestamp}: ${b.total} lines (${b.errors} errors)`}
              style={{
                flex: 1,
                height: `${totalPct}%`,
                background: 'rgba(59, 130, 246, 0.35)',
                borderRadius: 2,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                overflow: 'hidden',
                cursor: 'pointer',
              }}
            >
              {errPct > 0 && (
                <div style={{ height: `${errPct}%`, width: '100%', background: '#ef4444' }} />
              )}
            </div>
          );
        })}
      </div>
      <div className={s.muted} style={{ marginTop: 6, fontSize: 11 }}>
        Blue = total log volume, Red = error/warning density over the inspected window
      </div>
    </div>
  );
};
