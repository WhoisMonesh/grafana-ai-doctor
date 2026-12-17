import { DataFrame, FieldType } from '@grafana/data';
import { AnomalyDetectionConfig, AnomalySensitivity, DetectedAnomaly, SeverityLevel } from '../../types';

export function getAnomalyConfig(
  sensitivity: AnomalySensitivity = 'medium',
  windowMinutes = 60
): AnomalyDetectionConfig {
  const zScoreThreshold = sensitivity === 'high' ? 2.2 : sensitivity === 'low' ? 4.0 : 3.0;
  return {
    sensitivity,
    windowMinutes,
    zScoreThreshold,
    minPoints: 6,
  };
}

/**
 * Runs numerical statistical anomaly detection on real DataFrame time series.
 * Uses robust MAD (Median Absolute Deviation) + mean/stdDev Z-score, baseline shifts,
 * missing telemetry ratios, and domain-specific saturation/error checks.
 */
export function detectAnomaliesInFrames(
  frames: DataFrame[],
  config: AnomalyDetectionConfig,
  panelTitle?: string
): DetectedAnomaly[] {
  const anomalies: DetectedAnomaly[] = [];

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    const numericFields = frame.fields.filter((f) => f.type === FieldType.number);

    for (const field of numericFields) {
      const seriesLabel = frame.name ? `${frame.name} (${field.name})` : field.name;
      const rawVals = field.values ?? [];
      const points: Array<{ ts: string; val: number }> = [];
      let missingCount = 0;

      for (let i = 0; i < rawVals.length; i++) {
        const v = rawVals[i];
        const rawTime = timeField?.values?.[i];
        const ts = formatTimestamp(rawTime);
        if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
          missingCount++;
        } else {
          points.push({ ts, val: v });
        }
      }

      // 1. Missing telemetry detector
      if (rawVals.length >= config.minPoints && missingCount / rawVals.length >= 0.4) {
        const pct = Math.round((missingCount / rawVals.length) * 100);
        anomalies.push({
          id: `anom-missing-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          type: 'missing_telemetry',
          severity: pct >= 80 ? 'high' : 'medium',
          timestamp: points[points.length - 1]?.ts || new Date().toISOString(),
          observedValue: null,
          baselineMean: points.length > 0 ? mean(points.map((p) => p.val)) : 0,
          baselineStdDev: 0,
          zScore: null,
          deviationPercent: null,
          evidence: `${missingCount} of ${rawVals.length} samples (${pct}%) are null/NaN or missing.`,
        });
      }

      if (points.length < config.minPoints) {
        continue;
      }

      // Split earlier 70% as baseline, latest 30% as evaluation window
      const splitIdx = Math.max(4, Math.floor(points.length * 0.7));
      const baseline = points.slice(0, splitIdx).map((p) => p.val);
      const recent = points.slice(splitIdx);

      const baseMean = mean(baseline);
      const baseStd = stdDev(baseline, baseMean);
      const baseMedian = median(baseline);
      const baseMad = mad(baseline, baseMedian);

      // 2. Point-wise spike / drop detection across recent points using both MAD & stdDev
      let maxSpike: { pt: { ts: string; val: number }; z: number } | null = null;
      let maxDrop: { pt: { ts: string; val: number }; z: number } | null = null;
      let consecutiveBreaches = 0;

      for (const pt of recent) {
        const robustScale = baseMad > 0 ? baseMad * 1.4826 : baseStd;
        if (robustScale <= 1e-9) {
          // Constant baseline: detect sudden non-zero jump
          if (Math.abs(pt.val - baseMedian) > Math.max(1e-6, Math.abs(baseMedian) * 0.5)) {
            const pseudoZ = config.zScoreThreshold + 1.5;
            if (pt.val > baseMedian && (!maxSpike || pseudoZ > maxSpike.z)) {
              maxSpike = { pt, z: pseudoZ };
            } else if (pt.val < baseMedian && (!maxDrop || pseudoZ > maxDrop.z)) {
              maxDrop = { pt, z: pseudoZ };
            }
            consecutiveBreaches++;
          }
          continue;
        }

        const z = (pt.val - baseMedian) / robustScale;
        if (z >= config.zScoreThreshold) {
          consecutiveBreaches++;
          if (!maxSpike || z > maxSpike.z) {
            maxSpike = { pt, z };
          }
        } else if (z <= -config.zScoreThreshold) {
          consecutiveBreaches++;
          if (!maxDrop || Math.abs(z) > maxDrop.z) {
            maxDrop = { pt, z: Math.abs(z) };
          }
        }
      }

      if (maxSpike) {
        const devPct = baseMean !== 0 ? ((maxSpike.pt.val - baseMean) / Math.abs(baseMean)) * 100 : null;
        const lowerContext = `${seriesLabel} ${panelTitle ?? ''}`.toLowerCase();
        const type: DetectedAnomaly['type'] = /error|5xx|fail/.test(lowerContext)
          ? 'error_rate_surge'
          : /latency|duration|p95|p99/.test(lowerContext)
            ? 'latency_regression'
            : 'sudden_spike';

        anomalies.push({
          id: `anom-spike-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          type,
          severity: classifyZSeverity(maxSpike.z),
          timestamp: maxSpike.pt.ts,
          observedValue: round4(maxSpike.pt.val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4(maxSpike.z),
          deviationPercent: devPct !== null ? round4(devPct) : null,
          evidence: `Observed ${round4(maxSpike.pt.val)} vs baseline mean ${round4(baseMean)} (robust z=${maxSpike.z.toFixed(2)}).`,
        });
      }

      if (maxDrop) {
        const devPct = baseMean !== 0 ? ((maxDrop.pt.val - baseMean) / Math.abs(baseMean)) * 100 : null;
        anomalies.push({
          id: `anom-drop-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          type: 'sudden_drop',
          severity: classifyZSeverity(maxDrop.z),
          timestamp: maxDrop.pt.ts,
          observedValue: round4(maxDrop.pt.val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4(-maxDrop.z),
          deviationPercent: devPct !== null ? round4(devPct) : null,
          evidence: `Dropped to ${round4(maxDrop.pt.val)} vs baseline mean ${round4(baseMean)} (robust z=-${maxDrop.z.toFixed(2)}).`,
        });
      }

      // 3. Baseline shift between earlier window and recent window
      const recentMean = mean(recent.map((p) => p.val));
      if (baseStd > 0 && Math.abs(recentMean - baseMean) / baseStd >= config.zScoreThreshold * 0.85) {
        const shiftPct = baseMean !== 0 ? ((recentMean - baseMean) / Math.abs(baseMean)) * 100 : null;
        anomalies.push({
          id: `anom-shift-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          type: 'baseline_deviation',
          severity: 'medium',
          timestamp: recent[recent.length - 1].ts,
          observedValue: round4(recentMean),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4((recentMean - baseMean) / baseStd),
          deviationPercent: shiftPct !== null ? round4(shiftPct) : null,
          evidence: `Recent window mean (${round4(recentMean)}) shifted significantly from baseline mean (${round4(baseMean)}).`,
        });
      }

      // 4. Repeated failure / sustained threshold breach
      if (consecutiveBreaches >= 3) {
        anomalies.push({
          id: `anom-repeat-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          type: 'repeated_failure',
          severity: 'high',
          timestamp: recent[recent.length - 1].ts,
          observedValue: round4(recent[recent.length - 1].val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: null,
          deviationPercent: null,
          evidence: `${consecutiveBreaches} sample(s) in the recent evaluation window breached the ${config.zScoreThreshold}σ threshold.`,
        });
      }
    }
  }

  return anomalies;
}

function classifyZSeverity(absZ: number): SeverityLevel {
  if (absZ >= 5.0) {
    return 'critical';
  }
  if (absZ >= 3.8) {
    return 'high';
  }
  if (absZ >= 2.8) {
    return 'medium';
  }
  return 'low';
}

function mean(vals: number[]): number {
  return vals.length === 0 ? 0 : vals.reduce((a, b) => a + b, 0) / vals.length;
}

function stdDev(vals: number[], avg: number): number {
  if (vals.length < 2) {
    return 0;
  }
  const variance = vals.reduce((acc, v) => acc + Math.pow(v - avg, 2), 0) / (vals.length - 1);
  return Math.sqrt(variance);
}

function median(vals: number[]): number {
  if (vals.length === 0) {
    return 0;
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mad(vals: number[], med: number): number {
  return median(vals.map((v) => Math.abs(v - med)));
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function formatTimestamp(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  if (typeof raw === 'string' && raw) {
    return raw;
  }
  return new Date().toISOString();
}
