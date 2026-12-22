import { DataFrame, FieldType } from '@grafana/data';
import { CorrelationAlgorithmName, SignalPrecedence, StatisticalCorrelationMetric } from '../../types';

export interface TimePoint {
  tsMs: number;
  val: number;
}

export interface AlignedSeriesPair {
  timestampsMs: number[];
  x: number[];
  y: number[];
  samplingIntervalSec: number;
  missingDataPercent: number;
}

export function extractTimePointsFromFrames(frames: DataFrame[], preferSeriesMatch?: string): TimePoint[] {
  let chosen: TimePoint[] = [];
  let bestScore = -1;

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    const numFields = frame.fields.filter((f) => f.type === FieldType.number);
    if (!timeField || numFields.length === 0) {
      continue;
    }
    for (const nf of numFields) {
      const nameStr = `${frame.name || ''} ${nf.name || ''} ${JSON.stringify(nf.labels || {})}`.toLowerCase();
      const matchBoost = preferSeriesMatch && nameStr.includes(preferSeriesMatch.toLowerCase()) ? 10_000 : 0;
      const pts: TimePoint[] = [];
      const vals = nf.values ?? [];
      for (let i = 0; i < vals.length; i++) {
        const rawT = timeField.values[i];
        const rawV = vals[i];
        if (typeof rawV !== 'number' || !Number.isFinite(rawV)) {
          continue;
        }
        const ms =
          typeof rawT === 'number'
            ? rawT > 1e14
              ? Math.floor(rawT / 1e6)
              : rawT < 1e11
                ? rawT * 1000
                : rawT
            : Date.parse(String(rawT));
        if (Number.isFinite(ms) && ms > 0) {
          pts.push({ tsMs: ms, val: rawV });
        }
      }
      if (pts.length + matchBoost > bestScore && pts.length > 0) {
        bestScore = pts.length + matchBoost;
        chosen = pts;
      }
    }
  }
  return chosen.sort((a, b) => a.tsMs - b.tsMs);
}

export function alignSeriesIntoBuckets(
  metricPoints: TimePoint[],
  logPoints: TimePoint[],
  fromMs: number,
  toMs: number,
  bucketCount = 24
): AlignedSeriesPair {
  const safeCount = Math.max(6, Math.min(60, bucketCount));
  const totalSpan = Math.max(60_000, toMs - fromMs);
  const bucketMs = Math.max(5_000, Math.floor(totalSpan / safeCount));

  const timestampsMs: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  let missingBuckets = 0;

  for (let i = 0; i < safeCount; i++) {
    const start = fromMs + i * bucketMs;
    const end = i === safeCount - 1 ? toMs + 1 : start + bucketMs;
    timestampsMs.push(start);

    const mInBucket = metricPoints.filter((p) => p.tsMs >= start && p.tsMs < end).map((p) => p.val);
    const lInBucket = logPoints.filter((p) => p.tsMs >= start && p.tsMs < end).map((p) => p.val);

    if (mInBucket.length === 0) {
      missingBuckets++;
    }
    const mVal = mInBucket.length > 0 ? mInBucket.reduce((a, b) => a + b, 0) / mInBucket.length : Number.NaN;
    const lVal = lInBucket.reduce((a, b) => a + b, 0);

    if (Number.isFinite(mVal)) {
      x.push(Number(mVal.toFixed(4)));
      y.push(lVal);
    }
  }

  return {
    timestampsMs,
    x,
    y,
    samplingIntervalSec: Math.round(bucketMs / 1000),
    missingDataPercent: Number(((missingBuckets / safeCount) * 100).toFixed(1)),
  };
}

export function computePearsonCorrelation(x: number[], y: number[]): { r: number | null; limitation?: string } {
  const n = Math.min(x.length, y.length);
  if (n < 5) {
    return { r: null, limitation: `Insufficient aligned samples (${n} < 5 required for Pearson r).` };
  }
  const meanX = x.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const meanY = y.slice(0, n).reduce((a, b) => a + b, 0) / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom <= 1e-12) {
    return { r: null, limitation: 'Zero variance in one or both series; Pearson correlation undefined.' };
  }
  const val = Math.max(-1, Math.min(1, num / denom));
  return { r: Number(val.toFixed(4)) };
}

function rankArray(vals: number[]): number[] {
  const indexed = vals.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(vals.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function computeSpearmanCorrelation(x: number[], y: number[]): { rho: number | null; limitation?: string } {
  const n = Math.min(x.length, y.length);
  if (n < 5) {
    return { rho: null, limitation: `Insufficient aligned samples (${n} < 5 required for Spearman rho).` };
  }
  const rx = rankArray(x.slice(0, n));
  const ry = rankArray(y.slice(0, n));
  const res = computePearsonCorrelation(rx, ry);
  return { rho: res.r, limitation: res.limitation };
}

export function computeCrossCorrelationWithLag(
  metricSeries: number[],
  logSeries: number[],
  samplingIntervalSec: number,
  maxLag = 4
): {
  bestLagBuckets: number;
  timeLagSec: number;
  peakCoefficient: number | null;
  precedence: SignalPrecedence;
  limitation?: string;
} {
  const n = Math.min(metricSeries.length, logSeries.length);
  if (n < 6) {
    return {
      bestLagBuckets: 0,
      timeLagSec: 0,
      peakCoefficient: null,
      precedence: 'insufficient_samples',
      limitation: `Cross-correlation requires >= 6 aligned buckets (found ${n}).`,
    };
  }

  let bestLag = 0;
  let bestAbs = -1;
  let bestVal: number | null = null;
  const boundedLag = Math.min(maxLag, Math.floor(n / 3));

  for (let lag = -boundedLag; lag <= boundedLag; lag++) {
    const sx: number[] = [];
    const sy: number[] = [];
    for (let i = 0; i < n; i++) {
      const j = i + lag;
      if (j >= 0 && j < n) {
        sx.push(metricSeries[i]);
        sy.push(logSeries[j]);
      }
    }
    const res = computePearsonCorrelation(sx, sy);
    if (res.r !== null && Math.abs(res.r) > bestAbs) {
      bestAbs = Math.abs(res.r);
      bestVal = res.r;
      bestLag = lag;
    }
  }

  if (bestVal === null) {
    return {
      bestLagBuckets: 0,
      timeLagSec: 0,
      peakCoefficient: null,
      precedence: 'insufficient_samples',
      limitation: 'Could not compute valid lagged correlation due to flat/constant series.',
    };
  }

  // Positive lag: metric[i] correlates strongest with log[i + lag] => metrics changed BEFORE logs
  const precedence: SignalPrecedence =
    bestLag > 0 ? 'metrics_preceded_logs' : bestLag < 0 ? 'logs_preceded_metrics' : 'simultaneous';

  return {
    bestLagBuckets: bestLag,
    timeLagSec: bestLag * samplingIntervalSec,
    peakCoefficient: bestVal,
    precedence,
  };
}

export function computeEventCoincidence(
  metricEventTimesMs: number[],
  logEventTimesMs: number[],
  toleranceMs = 120_000
): { score: number | null; matchedPairs: number } {
  if (metricEventTimesMs.length === 0 || logEventTimesMs.length === 0) {
    return { score: null, matchedPairs: 0 };
  }
  let matched = 0;
  for (const mt of metricEventTimesMs) {
    if (logEventTimesMs.some((lt) => Math.abs(lt - mt) <= toleranceMs)) {
      matched++;
    }
  }
  const denom = Math.max(metricEventTimesMs.length, logEventTimesMs.length);
  return {
    score: Number((matched / denom).toFixed(3)),
    matchedPairs: matched,
  };
}

export function detectChangePointIndex(series: number[]): number | null {
  if (series.length < 6) {
    return null;
  }
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  let cusum = 0;
  let maxAbs = 0;
  let changeIdx = 0;
  for (let i = 0; i < series.length; i++) {
    cusum += series[i] - mean;
    if (Math.abs(cusum) > maxAbs) {
      maxAbs = Math.abs(cusum);
      changeIdx = i;
    }
  }
  return maxAbs > 0 ? changeIdx : null;
}

export function computeRollingCorrelation(x: number[], y: number[], windowSize = 5): Array<number | null> {
  const n = Math.min(x.length, y.length);
  const out: Array<number | null> = [];
  for (let i = 0; i < n; i++) {
    if (i + 1 < windowSize) {
      out.push(null);
      continue;
    }
    const sx = x.slice(i - windowSize + 1, i + 1);
    const sy = y.slice(i - windowSize + 1, i + 1);
    out.push(computePearsonCorrelation(sx, sy).r);
  }
  return out;
}

export function normalizeTrafficAdjustedRate(logErrorCount: number, trafficValue: number | null): number | null {
  if (trafficValue === null || !Number.isFinite(trafficValue) || trafficValue <= 1e-6) {
    return null;
  }
  return Number((logErrorCount / trafficValue).toFixed(4));
}

export function computeStatisticalCorrelationBundle(
  x: number[],
  y: number[],
  samplingIntervalSec: number,
  missingDataPercent: number,
  preferredMethod: CorrelationAlgorithmName = 'cross_correlation_lag',
  metricAnomalyTimesMs: number[] = [],
  logBurstTimesMs: number[] = [],
  toleranceMs = 120_000
): StatisticalCorrelationMetric {
  const sampleCount = Math.min(x.length, y.length);
  const limitations: string[] = [];

  if (missingDataPercent > 35) {
    limitations.push(`High missing telemetry rate (${missingDataPercent}% of intervals lacked samples).`);
  }
  if (sampleCount < 6) {
    limitations.push(`Low sample count (n=${sampleCount}); treat statistical coefficients cautiously.`);
  }

  const pearson = computePearsonCorrelation(x, y);
  const spearman = computeSpearmanCorrelation(x, y);
  const lag = computeCrossCorrelationWithLag(x, y, samplingIntervalSec);
  const coincidence = computeEventCoincidence(metricAnomalyTimesMs, logBurstTimesMs, toleranceMs);

  let chosenCoeff: number | null = lag.peakCoefficient;
  if (preferredMethod === 'pearson') {
    chosenCoeff = pearson.r;
    if (pearson.limitation) {
      limitations.push(pearson.limitation);
    }
  } else if (preferredMethod === 'spearman') {
    chosenCoeff = spearman.rho;
    if (spearman.limitation) {
      limitations.push(spearman.limitation);
    }
  } else if (preferredMethod === 'event_coincidence') {
    chosenCoeff = coincidence.score;
  } else if (lag.limitation) {
    limitations.push(lag.limitation);
  }

  return {
    method: preferredMethod,
    sampleCount,
    samplingIntervalSec,
    timeLagSec: lag.timeLagSec,
    precedence: lag.precedence,
    coefficient: chosenCoeff,
    coincidenceScore: coincidence.score,
    missingDataPercent,
    limitations,
    causalDisclaimer:
      'Statistical correlation and time-lag precedence quantify shared timing/direction only and do not independently prove causality.',
  };
}

export function computeLinearRegressionForecast(
  points: TimePoint[],
  horizonMinutes: number,
  thresholdTarget?: number
): {
  slopePerHour: number;
  rSquared: number;
  currentValue: number;
  predictedValueAtHorizon: number;
  predictionIntervalLow: number;
  predictionIntervalHigh: number;
  estimatedThresholdBreachHours: number | null;
  suppressedReason?: string;
} | null {
  if (points.length < 10) {
    return null;
  }
  const t0 = points[0].tsMs;
  const xs = points.map((p) => (p.tsMs - t0) / 3_600_000); // hours
  const ys = points.map((p) => p.val);
  const n = xs.length;
  const spanHours = xs[n - 1];
  if (spanHours <= 0.01) {
    return null;
  }

  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxx += Math.pow(xs[i] - meanX, 2);
    sxy += (xs[i] - meanX) * (ys[i] - meanY);
    syy += Math.pow(ys[i] - meanY, 2);
  }
  if (sxx <= 1e-9) {
    return null;
  }

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const pred = intercept + slope * xs[i];
    sse += Math.pow(ys[i] - pred, 2);
  }
  const rSquared = syy > 1e-12 ? Math.max(0, Math.min(1, 1 - sse / syy)) : 0;
  const stdErr = n > 2 ? Math.sqrt(sse / (n - 2)) : 0;

  const targetX = spanHours + horizonMinutes / 60;
  const predicted = intercept + slope * targetX;
  const margin = 1.96 * stdErr * Math.sqrt(1 + 1 / n + Math.pow(targetX - meanX, 2) / sxx);

  let estimatedThresholdBreachHours: number | null = null;
  if (thresholdTarget !== undefined && slope > 1e-6) {
    const breachTotalX = (thresholdTarget - intercept) / slope;
    const hoursFromNow = breachTotalX - spanHours;
    if (hoursFromNow > 0 && hoursFromNow <= 720) {
      estimatedThresholdBreachHours = Number(hoursFromNow.toFixed(1));
    }
  }

  const suppressedReason =
    rSquared < 0.25
      ? `Suppressed high-confidence forecast: low linear fit (R²=${rSquared.toFixed(2)} < 0.25) indicates noisy or non-monotonic data.`
      : undefined;

  return {
    slopePerHour: Number(slope.toFixed(4)),
    rSquared: Number(rSquared.toFixed(3)),
    currentValue: Number(ys[n - 1].toFixed(4)),
    predictedValueAtHorizon: Number(predicted.toFixed(4)),
    predictionIntervalLow: Number((predicted - margin).toFixed(4)),
    predictionIntervalHigh: Number((predicted + margin).toFixed(4)),
    estimatedThresholdBreachHours,
    suppressedReason,
  };
}
