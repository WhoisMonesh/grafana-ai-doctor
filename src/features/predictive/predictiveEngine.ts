import { DataFrame, FieldType } from '@grafana/data';
import { PredictiveForecastResult } from '../../types';
import { formatFieldIdentity } from '../../services/datasource/datasourceService';
import { normalizeTelemetryLabels } from '../../services/correlation/labelNormalizer';
import { computeLinearRegressionForecast, extractTimePointsFromFrames } from '../../services/correlation/statisticalCorrelation';

function inferForecastCategory(seriesName: string): {
  category: PredictiveForecastResult['category'];
  thresholdTarget?: number;
  unit?: string;
} {
  const lower = seriesName.toLowerCase();
  if (/disk|fs|filesystem|volume|storage|drive|mount/.test(lower)) {
    return { category: 'disk_exhaustion', thresholdTarget: 100, unit: '%' };
  }
  if (/mem|ram|heap|oom/.test(lower)) {
    return { category: 'memory_exhaustion', thresholdTarget: 100, unit: '%' };
  }
  if (/pool|conn/.test(lower)) {
    return { category: 'connection_pool_saturation', thresholdTarget: 100, unit: '%' };
  }
  if (/queue|backlog|lag|depth/.test(lower)) {
    return { category: 'queue_backlog', thresholdTarget: undefined, unit: 'items' };
  }
  if (/latency|duration|p95|p99/.test(lower)) {
    return { category: 'latency_trend', thresholdTarget: undefined, unit: 'ms' };
  }
  if (/error|5xx|fail/.test(lower)) {
    return { category: 'error_rate_trend', thresholdTarget: 5, unit: '%' };
  }
  return { category: 'capacity_risk', thresholdTarget: undefined, unit: '' };
}

export function generatePredictiveForecasts(
  frames: DataFrame[],
  horizonMinutes = 180
): PredictiveForecastResult[] {
  const forecasts: PredictiveForecastResult[] = [];

  for (const frame of frames) {
    const numFields = frame.fields.filter((f) => f.type === FieldType.number);
    for (const field of numFields) {
      const identity = formatFieldIdentity(frame, field);
      const dims = normalizeTelemetryLabels(identity.labels);
      const service = dims.service || 'unknown-service';

      const singleFrame: DataFrame = {
        ...frame,
        fields: frame.fields.filter((f) => f.type === FieldType.time || f === field),
      };
      const pts = extractTimePointsFromFrames([singleFrame]);
      const meta = inferForecastCategory(identity.fieldName);
      const reg = computeLinearRegressionForecast(pts, horizonMinutes, meta.thresholdTarget);

      if (!reg) {
        forecasts.push({
          id: `pred-insuff-${forecasts.length + 1}`,
          metricName: identity.fieldName,
          service,
          category: meta.category,
          currentValue: pts.length > 0 ? pts[pts.length - 1].val : 0,
          slopePerHour: 0,
          rSquared: 0,
          horizonMinutes,
          predictedValueAtHorizon: pts.length > 0 ? pts[pts.length - 1].val : 0,
          predictionIntervalLow: 0,
          predictionIntervalHigh: 0,
          estimatedThresholdBreachHours: null,
          thresholdTarget: meta.thresholdTarget,
          unit: meta.unit,
          dataQuality: 'suppressed_insufficient_history',
          assumptions: ['Requires >= 10 historical samples spanning >= 1 minute for Ordinary Least Squares projection.'],
          explanation: `Forecast suppressed for "${identity.fieldName}": insufficient historical points (${pts.length} found).`,
          suppressedReason: 'Insufficient history (< 10 data points).',
        });
        continue;
      }

      const quality: PredictiveForecastResult['dataQuality'] =
        reg.rSquared >= 0.65 ? 'reliable' : reg.suppressedReason ? 'suppressed_insufficient_history' : 'low_confidence';

      forecasts.push({
        id: `pred-${forecasts.length + 1}`,
        metricName: identity.fieldName,
        service,
        category: meta.category,
        currentValue: reg.currentValue,
        slopePerHour: reg.slopePerHour,
        rSquared: reg.rSquared,
        horizonMinutes,
        predictedValueAtHorizon: reg.predictedValueAtHorizon,
        predictionIntervalLow: reg.predictionIntervalLow,
        predictionIntervalHigh: reg.predictionIntervalHigh,
        estimatedThresholdBreachHours: reg.estimatedThresholdBreachHours,
        thresholdTarget: meta.thresholdTarget,
        unit: meta.unit,
        dataQuality: quality,
        assumptions: [
          'Assumes stationary linear continuation of the observed slope; step changes, scaling events, or deploys invalidate linear bounds.',
          '95% prediction interval widens with horizon distance.',
        ],
        explanation:
          quality === 'suppressed_insufficient_history'
            ? reg.suppressedReason!
            : `Linear OLS slope=${reg.slopePerHour > 0 ? '+' : ''}${reg.slopePerHour}/hr (R²=${reg.rSquared}). Projected value in ${Math.round(horizonMinutes / 60)}h: ${reg.predictedValueAtHorizon} (95% PI: ${reg.predictionIntervalLow}..${reg.predictionIntervalHigh}).`,
        suppressedReason: reg.suppressedReason,
      });
    }
  }

  return forecasts.sort((a, b) => Math.abs(b.slopePerHour) - Math.abs(a.slopePerHour));
}
