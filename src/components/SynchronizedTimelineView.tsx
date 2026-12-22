import React, { useMemo, useState } from 'react';
import { Badge, Button, Stack, useStyles2 } from '@grafana/ui';
import { SynchronizedBucketPoint } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';

interface SynchronizedTimelineViewProps {
  timeline: SynchronizedBucketPoint[];
  metricLabel?: string;
  onSelectBucket?: (bucket: SynchronizedBucketPoint) => void;
}

export const SynchronizedTimelineView: React.FC<SynchronizedTimelineViewProps> = ({
  timeline,
  metricLabel = 'Metric Value',
  onSelectBucket,
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [zoomLevel, setZoomLevel] = useState<1 | 2 | 4>(1);
  const [panStartRatio, setPanStartRatio] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const visibleSlice = useMemo(() => {
    if (timeline.length === 0) {
      return [];
    }
    const windowSize = Math.max(4, Math.ceil(timeline.length / zoomLevel));
    const maxStart = Math.max(0, timeline.length - windowSize);
    const startIdx = Math.min(maxStart, Math.floor(panStartRatio * maxStart));
    return timeline.slice(startIdx, startIdx + windowSize);
  }, [panStartRatio, timeline, zoomLevel]);

  if (timeline.length === 0) {
    return (
      <div className={s.card} data-testid="synchronized-timeline-empty">
        <h4 style={{ marginTop: 0 }}>Synchronized Metric + Log Timeline</h4>
        <p className={s.muted}>Run correlation analysis to render synchronized time-series buckets and error markers.</p>
      </div>
    );
  }

  const width = 920;
  const height = 250;
  const padL = 48;
  const padR = 48;
  const padT = 24;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const metricVals = visibleSlice.map((p) => p.metricValue).filter((v): v is number => v !== null && Number.isFinite(v));
  const baselineVals = visibleSlice.map((p) => p.baselineMetricValue).filter((v): v is number => v !== null && Number.isFinite(v));
  const allM = [...metricVals, ...baselineVals];
  const minM = allM.length > 0 ? Math.min(...allM) : 0;
  const maxM = allM.length > 0 ? Math.max(...allM) : 1;
  const rangeM = maxM - minM > 1e-9 ? maxM - minM : 1;

  const maxLog = Math.max(1, ...visibleSlice.map((p) => p.logErrorCount));
  const n = Math.max(1, visibleSlice.length);

  const getX = (idx: number) => (n === 1 ? padL + innerW / 2 : padL + (idx / (n - 1)) * innerW);
  const getMetricY = (val: number) => padT + innerH - ((val - minM) / rangeM) * innerH;

  const metricPathPoints = visibleSlice
    .map((pt, i) => (pt.metricValue !== null ? `${getX(i).toFixed(1)},${getMetricY(pt.metricValue).toFixed(1)}` : null))
    .filter((p): p is string => Boolean(p));

  const baselineVal = baselineVals[0];
  const baselineY = baselineVal !== undefined ? getMetricY(baselineVal) : null;

  const activeIdx = hoveredIdx !== null && visibleSlice[hoveredIdx] ? hoveredIdx : selectedIdx;
  const activeBucket = activeIdx !== null ? visibleSlice[activeIdx] : null;

  return (
    <div className={s.card} data-testid="synchronized-timeline-view">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Synchronized Metric & Log Correlation Timeline</h4>
          <span className={s.muted}>
            {metricLabel} (line) synchronized with Log Error Histogram (bars), Anomaly Markers, and Annotations. Click any point or bar to inspect.
          </span>
        </div>
        <Stack direction="row" gap={1} alignItems="center">
          <Button size="sm" variant={zoomLevel === 1 ? 'primary' : 'secondary'} onClick={() => { setZoomLevel(1); setPanStartRatio(0); }}>
            1x
          </Button>
          <Button size="sm" variant={zoomLevel === 2 ? 'primary' : 'secondary'} onClick={() => setZoomLevel(2)}>
            2x Zoom
          </Button>
          <Button size="sm" variant={zoomLevel === 4 ? 'primary' : 'secondary'} onClick={() => setZoomLevel(4)}>
            4x Zoom
          </Button>
          {zoomLevel > 1 && (
            <>
              <Button size="sm" variant="secondary" onClick={() => setPanStartRatio((p) => Math.max(0, p - 0.25))}>
                ◀ Pan Left
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setPanStartRatio((p) => Math.min(1, p + 0.25))}>
                Pan Right ▶
              </Button>
            </>
          )}
        </Stack>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: '100%', maxHeight: 280, background: 'rgba(128,128,128,0.05)', borderRadius: 4 }}
        >
          {/* Baseline reference line */}
          {baselineY !== null && (
            <line
              x1={padL}
              x2={width - padR}
              y1={baselineY}
              y2={baselineY}
              stroke="#73bf69"
              strokeDasharray="5 4"
              strokeWidth={1.5}
            />
          )}

          {/* Hover / Selected Crosshair */}
          {activeIdx !== null && visibleSlice[activeIdx] && (
            <line
              x1={getX(activeIdx)}
              x2={getX(activeIdx)}
              y1={padT}
              y2={height - padB}
              stroke="#5794f2"
              strokeDasharray="3 3"
              strokeWidth={1.2}
            />
          )}

          {/* Anomaly & Log Histogram Bars */}
          {visibleSlice.map((pt, i) => {
            const x = getX(i);
            const barW = Math.max(6, Math.min(26, innerW / n - 4));
            const barH = (pt.logErrorCount / maxLog) * (innerH * 0.65);
            return (
              <g
                key={pt.timestampIso}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => {
                  setSelectedIdx(i);
                  onSelectBucket?.(pt);
                }}
              >
                {pt.hasMetricAnomaly && (
                  <rect
                    x={x - barW / 2 - 2}
                    y={padT}
                    width={barW + 4}
                    height={innerH}
                    fill="rgba(224, 47, 68, 0.14)"
                  />
                )}
                {pt.annotationLabel && (
                  <line x1={x} x2={x} y1={padT} y2={height - padB} stroke="#b877d9" strokeWidth={2} strokeDasharray="4 2" />
                )}
                {pt.logErrorCount > 0 && (
                  <rect
                    x={x - barW / 2}
                    y={height - padB - barH}
                    width={barW}
                    height={barH}
                    fill={pt.hasLogBurst ? '#e02f44' : '#ff9830'}
                    opacity={0.72}
                    rx={2}
                  />
                )}
                {pt.hasTraceError && <circle cx={x} cy={padT + 8} r={4} fill="#b877d9" />}
                {pt.metricValue !== null && (
                  <circle
                    cx={x}
                    cy={getMetricY(pt.metricValue)}
                    r={activeIdx === i ? 5 : 3}
                    fill={pt.hasMetricAnomaly ? '#e02f44' : '#5794f2'}
                  />
                )}
              </g>
            );
          })}

          {/* Metric Series Line */}
          {metricPathPoints.length > 1 && (
            <polyline fill="none" stroke="#5794f2" strokeWidth={2} points={metricPathPoints.join(' ')} />
          )}

          {/* Left Y-axis labels (Metrics) */}
          <text x={6} y={padT + 10} fontSize={10} fill="currentColor" opacity={0.7}>
            {maxM.toFixed(2)}
          </text>
          <text x={6} y={height - padB} fontSize={10} fill="currentColor" opacity={0.7}>
            {minM.toFixed(2)}
          </text>

          {/* Right Y-axis labels (Log Errors) */}
          <text x={width - padR + 6} y={padT + 10} fontSize={10} fill="#ff9830">
            {maxLog} err
          </text>
          <text x={width - padR + 6} y={height - padB} fontSize={10} fill="#ff9830">
            0 err
          </text>

          {/* Time labels */}
          <text x={padL} y={height - 10} fontSize={10} fill="currentColor" opacity={0.7}>
            {visibleSlice[0].timestampIso.slice(11, 19)}Z
          </text>
          <text x={width - padR - 56} y={height - 10} fontSize={10} fill="currentColor" opacity={0.7}>
            {visibleSlice[visibleSlice.length - 1].timestampIso.slice(11, 19)}Z
          </text>
        </svg>
      </div>

      <div style={{ marginTop: 8 }}>
        <Stack direction="row" gap={1.5} alignItems="center" wrap>
          <Badge text="Metric Series (Blue)" color="blue" />
          <Badge text="Baseline Ref (Green)" color="green" />
          <Badge text="Log Errors / Bursts (Orange/Red)" color="orange" />
          <Badge text="Metric Anomaly Region (Red)" color="red" />
          <Badge text="Deploy / Trace Marker (Purple)" color="purple" />
        </Stack>
      </div>

      {activeBucket && (
        <div className={s.codeBox} style={{ marginTop: 10 }}>
          <div>
            <strong>Interval:</strong> {activeBucket.timestampIso} · <strong>Metric:</strong>{' '}
            {activeBucket.metricValue ?? 'N/A'} (baseline: {activeBucket.baselineMetricValue ?? 'N/A'}) ·{' '}
            <strong>Log Errors:</strong> {activeBucket.logErrorCount} (total lines: {activeBucket.logTotal}) ·{' '}
            <strong>Rolling r:</strong> {activeBucket.rollingCorrelation ?? 'N/A'}
            {activeBucket.annotationLabel ? ` · Deploy/Annotation: ${activeBucket.annotationLabel}` : ''}
          </div>
          {activeBucket.matchedLogSignatures.length > 0 && (
            <div>
              <strong>Signatures in interval:</strong> {activeBucket.matchedLogSignatures.join(' | ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
