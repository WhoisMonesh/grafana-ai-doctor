import { DataFrame, FieldType } from '@grafana/data';
import { formatFieldIdentity } from '../../services/datasource/datasourceService';
import { normalizeTelemetryLabels } from '../../services/correlation/labelNormalizer';
import {
  AnomalyAlgorithm,
  AnomalyDetectionConfig,
  AnomalySensitivity,
  DetectedAnomaly,
  SeverityLevel,
} from '../../types';

export function getAnomalyConfig(
  sensitivity: AnomalySensitivity = 'medium',
  windowMinutes = 60,
  algorithm: AnomalyAlgorithm = 'combined',
  baselineRatio = 0.7
): AnomalyDetectionConfig {
  const zScoreThreshold =
    sensitivity === 'strict' ? 1.8 : sensitivity === 'high' ? 2.2 : sensitivity === 'low' ? 4.0 : 3.0;
  return {
    sensitivity,
    windowMinutes,
    zScoreThreshold,
    minPoints: 6,
    algorithm,
    baselineRatio: Math.min(0.85, Math.max(0.4, baselineRatio)),
    minPersistenceSamples: sensitivity === 'low' ? 3 : 2,
  };
}

/**
 * Runs statistical anomaly detection on real DataFrame time series.
 * Supports MAD Z-score, classical Z-score, EWMA control limits, Quantile IQR fences,
 * Change-Point step shifts, counter-reset suppression, missing/stale/flatline checks,
 * variance surges, and capacity saturation detection.
 */
export function detectAnomaliesInFrames(
  frames: DataFrame[],
  config: AnomalyDetectionConfig,
  panelTitle?: string,
  panelUnit?: string
): DetectedAnomaly[] {
  const anomalies: DetectedAnomaly[] = [];
  const algorithm = config.algorithm ?? 'combined';
  const baselineRatio = config.baselineRatio ?? 0.7;

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    const numericFields = frame.fields.filter((f) => f.type === FieldType.number);

    for (const field of numericFields) {
      const identity = formatFieldIdentity(frame, field);
      const seriesLabel = identity.fieldName;
      const normDims = normalizeTelemetryLabels(identity.labels);
      const affectedService = normDims.service;
      const rawVals = field.values ?? [];
      const points: Array<{ ts: string; ms: number; val: number }> = [];
      let missingCount = 0;

      for (let i = 0; i < rawVals.length; i++) {
        const v = rawVals[i];
        const rawTime = timeField?.values?.[i];
        const ms = parseTimeMs(rawTime);
        const ts = ms > 0 ? new Date(ms).toISOString() : formatTimestamp(rawTime);
        if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
          missingCount++;
        } else {
          points.push({ ts, ms, val: v });
        }
      }

      // 1. Missing telemetry detector
      if (rawVals.length >= config.minPoints && missingCount / rawVals.length >= 0.4) {
        const pct = Math.round((missingCount / rawVals.length) * 100);
        anomalies.push({
          id: `anom-missing-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          affectedService,
          detectionMethod: 'missing_sample_ratio',
          confidence: pct >= 70 ? 'high' : 'medium',
          type: 'missing_telemetry',
          severity: pct >= 80 ? 'high' : 'medium',
          timestamp: points[points.length - 1]?.ts || new Date().toISOString(),
          observedValue: null,
          baselineMean: points.length > 0 ? round4(mean(points.map((p) => p.val))) : 0,
          baselineStdDev: 0,
          zScore: null,
          deviationPercent: null,
          evidence: `${missingCount} of ${rawVals.length} samples (${pct}%) on "${seriesLabel}" are null/NaN/Inf.`,
        });
      }

      // 2. Stale / Frozen-telemetry detector (only when series actually stopped advancing)
      if (points.length >= config.minPoints) {
        const latestMs = points[points.length - 1].ms;
        if (latestMs > 1e12 && Date.now() - latestMs > Math.max(15 * 60_000, config.windowMinutes * 60_000 * 0.5)) {
          const ageMin = Math.round((Date.now() - latestMs) / 60_000);
          anomalies.push({
            id: `anom-stale-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'sample_staleness_check',
            confidence: 'high',
            type: 'stale_telemetry',
            severity: ageMin > 60 ? 'high' : 'medium',
            timestamp: points[points.length - 1].ts,
            observedValue: ageMin,
            baselineMean: 0,
            baselineStdDev: 0,
            zScore: null,
            deviationPercent: null,
            evidence: `Latest sample on "${seriesLabel}" is ${ageMin}m old (stale/delayed ingestion).`,
          });
        }
      }

      // 3. Resource saturation / capacity ceiling detector
      if (points.length >= 1) {
        const latestVal = points[points.length - 1].val;
        const latestTs = points[points.length - 1].ts;
        const ctxLower = `${seriesLabel} ${panelTitle ?? ''}`.toLowerCase();
        const isPercentRatio = panelUnit === 'percentunit' && latestVal <= 1.05 && latestVal >= 0;
        const pctValue = isPercentRatio ? round4(latestVal * 100) : round4(latestVal);
        const isFreeMetric = /\bfree\b|\bavail(able)?\b|\bremaining\b/.test(ctxLower) && !/\bused\b/.test(ctxLower);
        const isLatencyOrTrace =
          panelUnit === 'ms' ||
          panelUnit === 's' ||
          panelUnit === 'ns' ||
          panelUnit === 'µs' ||
          /latency|duration|response_time|p95|p99|trace|span|elapsed/.test(ctxLower);
        const isResourceMetric =
          !isLatencyOrTrace &&
          (panelUnit === 'percent' ||
            panelUnit === 'percentunit' ||
            /cpu|mem|ram|disk|fs|filesystem|volume|drive|mount|storage|space|saturation|util|pool|conn/.test(ctxLower));

        if (isResourceMetric && !isFreeMetric && pctValue >= 85 && pctValue <= 100.5) {
          const baseAvg = round4(mean(points.map((p) => (isPercentRatio ? p.val * 100 : p.val))));
          anomalies.push({
            id: `anom-sat-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'capacity_saturation_threshold',
            confidence: 'high',
            type: 'resource_saturation',
            severity: pctValue >= 95 ? 'critical' : 'high',
            timestamp: latestTs,
            expectedRange: '< 85%',
            observedValue: pctValue,
            baselineMean: baseAvg,
            baselineStdDev: round4(stdDev(points.map((p) => p.val), mean(points.map((p) => p.val)))),
            zScore: null,
            deviationPercent: baseAvg > 0 ? round4(((pctValue - baseAvg) / baseAvg) * 100) : null,
            evidence: `Capacity utilization on "${seriesLabel}" is ${pctValue}% (window avg=${baseAvg}%).`,
          });
        } else if (isResourceMetric && isFreeMetric && (panelUnit === 'percent' || panelUnit === 'percentunit' || pctValue <= 100) && pctValue <= 15 && pctValue >= 0) {
          const baseAvg = round4(mean(points.map((p) => (isPercentRatio ? p.val * 100 : p.val))));
          anomalies.push({
            id: `anom-free-low-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'capacity_headroom_threshold',
            confidence: 'high',
            type: 'resource_saturation',
            severity: pctValue <= 5 ? 'critical' : 'high',
            timestamp: latestTs,
            expectedRange: '> 15%',
            observedValue: pctValue,
            baselineMean: baseAvg,
            baselineStdDev: 0,
            zScore: null,
            deviationPercent: null,
            evidence: `Free capacity on "${seriesLabel}" dropped to ${pctValue}% remaining.`,
          });
        }
      }

      if (algorithm === 'saturation_only' || points.length < config.minPoints) {
        continue;
      }

      // Split baseline vs recent window
      const splitIdx = Math.max(4, Math.min(points.length - 1, Math.floor(points.length * baselineRatio)));
      const baseline = points.slice(0, splitIdx).map((p) => p.val);
      const recent = points.slice(splitIdx);

      const baseMean = mean(baseline);
      const baseStd = stdDev(baseline, baseMean);
      const baseMedian = median(baseline);
      const baseMad = mad(baseline, baseMedian);
      const isCumulativeCounter = isLikelyCumulativeCounter(seriesLabel, points.map((p) => p.val));

      // Flatline detection when non-zero active gauge suddenly freezes identically across >= 8 recent points
      if (recent.length >= 8 && baseStd > 0) {
        const recentUnique = new Set(recent.map((p) => p.val));
        if (recentUnique.size === 1) {
          anomalies.push({
            id: `anom-flatline-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'zero_variance_flatline',
            confidence: 'medium',
            type: 'flatline',
            severity: 'low',
            timestamp: recent[recent.length - 1].ts,
            startTime: recent[0].ts,
            observedValue: round4(recent[0].val),
            baselineMean: round4(baseMean),
            baselineStdDev: round4(baseStd),
            zScore: null,
            deviationPercent: null,
            evidence: `Series "${seriesLabel}" froze at exact constant ${round4(recent[0].val)} across all ${recent.length} recent samples.`,
          });
        }
      }

      // 4. MAD / Z-score spike & drop detection with counter reset protection
      let maxSpike: { pt: { ts: string; ms: number; val: number }; z: number } | null = null;
      let maxDrop: { pt: { ts: string; ms: number; val: number }; z: number } | null = null;
      let consecutiveBreaches = 0;

      for (let idx = 0; idx < recent.length; idx++) {
        const pt = recent[idx];
        const prevVal = idx > 0 ? recent[idx - 1].val : baseline[baseline.length - 1];
        const nextVal = idx + 1 < recent.length ? recent[idx + 1].val : undefined;

        // Ignore cumulative counter reset drop toward zero when subsequent sample climbs back from low value
        const looksLikeCounterReset =
          isCumulativeCounter &&
          prevVal > 0 &&
          pt.val < prevVal * 0.2 &&
          pt.val >= 0 &&
          (nextVal === undefined || nextVal >= pt.val);

        const center = algorithm === 'zscore' ? baseMean : baseMedian;
        const scale =
          algorithm === 'zscore'
            ? baseStd
            : algorithm === 'mad'
              ? baseMad * 1.4826
              : baseMad > 0
                ? baseMad * 1.4826
                : baseStd;

        if (scale <= 1e-9) {
          if (Math.abs(pt.val - center) > Math.max(1e-6, Math.abs(center) * 0.5)) {
            const pseudoZ = config.zScoreThreshold + 1.5;
            if (pt.val > center && (!maxSpike || pseudoZ > maxSpike.z)) {
              maxSpike = { pt, z: pseudoZ };
            } else if (!looksLikeCounterReset && pt.val < center && (!maxDrop || pseudoZ > maxDrop.z)) {
              maxDrop = { pt, z: pseudoZ };
            }
            consecutiveBreaches++;
          }
          continue;
        }

        const z = (pt.val - center) / scale;
        if (z >= config.zScoreThreshold) {
          consecutiveBreaches++;
          if (!maxSpike || z > maxSpike.z) {
            maxSpike = { pt, z };
          }
        } else if (z <= -config.zScoreThreshold && !looksLikeCounterReset) {
          consecutiveBreaches++;
          if (!maxDrop || Math.abs(z) > maxDrop.z) {
            maxDrop = { pt, z: Math.abs(z) };
          }
        }
      }

      if (maxSpike && (algorithm === 'combined' || algorithm === 'mad' || algorithm === 'zscore')) {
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
          affectedService,
          detectionMethod: algorithm === 'zscore' ? 'classical_zscore' : 'robust_mad_zscore',
          confidence: maxSpike.z >= 4 ? 'high' : 'medium',
          type,
          severity: classifyZSeverity(maxSpike.z),
          timestamp: maxSpike.pt.ts,
          startTime: recent[0].ts,
          expectedRange: `${round4(baseMedian)} ± ${round4((baseMad > 0 ? baseMad * 1.4826 : baseStd) * config.zScoreThreshold)}`,
          observedValue: round4(maxSpike.pt.val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4(maxSpike.z),
          deviationPercent: devPct !== null ? round4(devPct) : null,
          evidence: `Observed ${round4(maxSpike.pt.val)} on "${seriesLabel}" vs baseline mean ${round4(baseMean)} (z=${maxSpike.z.toFixed(2)}).`,
        });
      }

      if (maxDrop && (algorithm === 'combined' || algorithm === 'mad' || algorithm === 'zscore')) {
        const devPct = baseMean !== 0 ? ((maxDrop.pt.val - baseMean) / Math.abs(baseMean)) * 100 : null;
        anomalies.push({
          id: `anom-drop-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          affectedService,
          detectionMethod: algorithm === 'zscore' ? 'classical_zscore' : 'robust_mad_zscore',
          confidence: maxDrop.z >= 4 ? 'high' : 'medium',
          type: 'sudden_drop',
          severity: classifyZSeverity(maxDrop.z),
          timestamp: maxDrop.pt.ts,
          startTime: recent[0].ts,
          observedValue: round4(maxDrop.pt.val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4(-maxDrop.z),
          deviationPercent: devPct !== null ? round4(devPct) : null,
          evidence: `Dropped to ${round4(maxDrop.pt.val)} on "${seriesLabel}" vs baseline mean ${round4(baseMean)} (z=-${maxDrop.z.toFixed(2)}).`,
        });
      }

      // 5. EWMA sustained trend deviation
      if ((algorithm === 'combined' || algorithm === 'ewma') && recent.length >= 3) {
        const ewmaVal = computeEwma(points.map((p) => p.val), 0.35);
        const tol = Math.max(baseStd * 1.5, Math.abs(baseMean) * 0.25);
        if (tol > 0 && Math.abs(ewmaVal - baseMean) > tol * (config.zScoreThreshold / 2.2)) {
          const shiftPct = baseMean !== 0 ? ((ewmaVal - baseMean) / Math.abs(baseMean)) * 100 : null;
          anomalies.push({
            id: `anom-ewma-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'ewma_trend',
            confidence: 'medium',
            type: 'trend_change',
            severity: 'medium',
            timestamp: recent[recent.length - 1].ts,
            startTime: recent[0].ts,
            observedValue: round4(ewmaVal),
            baselineMean: round4(baseMean),
            baselineStdDev: round4(baseStd),
            zScore: baseStd > 0 ? round4((ewmaVal - baseMean) / baseStd) : null,
            deviationPercent: shiftPct !== null ? round4(shiftPct) : null,
            evidence: `EWMA smoothed level (${round4(ewmaVal)}) diverged from baseline (${round4(baseMean)}) on "${seriesLabel}".`,
          });
        }
      }

      // 6. Quantile IQR fence outlier check (optional explicit or non-Gaussian support)
      if ((algorithm === 'quantile_iqr' || algorithm === 'combined') && baseline.length >= 6) {
        const q1 = quantile(baseline, 0.25);
        const q3 = quantile(baseline, 0.75);
        const iqr = q3 - q1;
        const fence = iqr > 0 ? iqr * (config.sensitivity === 'strict' ? 1.5 : 2.5) : 0;
        const latestVal = recent[recent.length - 1].val;
        if (fence > 0 && (latestVal > q3 + fence || latestVal < q1 - fence)) {
          anomalies.push({
            id: `anom-iqr-${seriesLabel}-${anomalies.length}`,
            seriesName: seriesLabel,
            panelTitle,
            affectedService,
            detectionMethod: 'quantile_iqr_fence',
            confidence: 'medium',
            type: latestVal > q3 + fence ? 'sudden_spike' : 'sudden_drop',
            severity: 'medium',
            timestamp: recent[recent.length - 1].ts,
            expectedRange: `[${round4(q1 - fence)}, ${round4(q3 + fence)}]`,
            observedValue: round4(latestVal),
            baselineMean: round4(baseMedian),
            baselineStdDev: round4(iqr),
            zScore: null,
            deviationPercent: baseMedian !== 0 ? round4(((latestVal - baseMedian) / Math.abs(baseMedian)) * 100) : null,
            evidence: `Latest value ${round4(latestVal)} fell outside IQR fence [${round4(q1 - fence)}, ${round4(q3 + fence)}] on "${seriesLabel}".`,
          });
        }
      }

      // 7. Change-point mean shift detection
      const recentMean = mean(recent.map((p) => p.val));
      const recentStd = stdDev(recent.map((p) => p.val), recentMean);
      if (
        (algorithm === 'combined' || algorithm === 'change_point') &&
        baseStd > 0 &&
        Math.abs(recentMean - baseMean) / baseStd >= config.zScoreThreshold * 0.85
      ) {
        const shiftPct = baseMean !== 0 ? ((recentMean - baseMean) / Math.abs(baseMean)) * 100 : null;
        anomalies.push({
          id: `anom-shift-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          affectedService,
          detectionMethod: 'change_point_mean_shift',
          confidence: 'high',
          type: 'baseline_deviation',
          severity: 'medium',
          timestamp: recent[recent.length - 1].ts,
          startTime: recent[0].ts,
          durationMs: recent[recent.length - 1].ms > recent[0].ms ? recent[recent.length - 1].ms - recent[0].ms : undefined,
          observedValue: round4(recentMean),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: round4((recentMean - baseMean) / baseStd),
          deviationPercent: shiftPct !== null ? round4(shiftPct) : null,
          evidence: `Recent window mean (${round4(recentMean)}) shifted significantly on "${seriesLabel}" from baseline mean (${round4(baseMean)}).`,
        });
      }

      // 8. Variance surge detection
      if (baseStd > 0 && recent.length >= 4 && recentStd / baseStd >= 3.0) {
        anomalies.push({
          id: `anom-var-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          affectedService,
          detectionMethod: 'variance_ratio',
          confidence: 'medium',
          type: 'increased_variance',
          severity: 'medium',
          timestamp: recent[recent.length - 1].ts,
          observedValue: round4(recentStd),
          baselineMean: round4(baseStd),
          baselineStdDev: round4(baseStd),
          zScore: null,
          deviationPercent: round4(((recentStd - baseStd) / baseStd) * 100),
          evidence: `StdDev on "${seriesLabel}" increased ${(recentStd / baseStd).toFixed(1)}x (baseline=${round4(baseStd)}, recent=${round4(recentStd)}).`,
        });
      }

      // 9. Repeated failure / persistence threshold breach
      if (consecutiveBreaches >= (config.minPersistenceSamples ?? 3)) {
        anomalies.push({
          id: `anom-repeat-${seriesLabel}-${anomalies.length}`,
          seriesName: seriesLabel,
          panelTitle,
          affectedService,
          detectionMethod: 'persistence_threshold',
          confidence: 'high',
          type: 'repeated_failure',
          severity: 'high',
          timestamp: recent[recent.length - 1].ts,
          observedValue: round4(recent[recent.length - 1].val),
          baselineMean: round4(baseMean),
          baselineStdDev: round4(baseStd),
          zScore: null,
          deviationPercent: null,
          evidence: `${consecutiveBreaches} sample(s) on "${seriesLabel}" breached the ${config.zScoreThreshold}σ threshold.`,
        });
      }
    }
  }

  return deduplicateAnomalies(anomalies);
}

function deduplicateAnomalies(items: DetectedAnomaly[]): DetectedAnomaly[] {
  const rank: Record<SeverityLevel, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
  const map = new Map<string, DetectedAnomaly>();
  for (const item of items) {
    const key = `${item.seriesName}::${item.type}`;
    const existing = map.get(key);
    if (!existing || rank[item.severity] > rank[existing.severity]) {
      map.set(key, item);
    }
  }
  return Array.from(map.values());
}

function isLikelyCumulativeCounter(seriesName: string, values: number[]): boolean {
  if (/(_total|_count|_sum|_bucket|\bcounter\b)/i.test(seriesName)) {
    return true;
  }
  if (values.length < 5 || values.some((v) => v < 0)) {
    return false;
  }
  let increases = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] >= values[i - 1]) {
      increases++;
    }
  }
  return increases >= values.length - 2;
}

function computeEwma(values: number[], alpha = 0.35): number {
  let ewma = values[0] ?? 0;
  for (let i = 1; i < values.length; i++) {
    ewma = alpha * values[i] + (1 - alpha) * ewma;
  }
  return ewma;
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) {
    return sorted[lo];
  }
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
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

function parseTimeMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e14 ? Math.floor(raw / 1e6) : raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatTimestamp(raw: unknown): string {
  const ms = parseTimeMs(raw);
  if (ms > 0) {
    return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}
