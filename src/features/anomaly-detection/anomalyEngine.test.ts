import { FieldType, toDataFrame } from '@grafana/data';
import { detectAnomaliesInFrames, getAnomalyConfig } from './anomalyEngine';

describe('features/anomaly-detection/anomalyEngine', () => {
  it('detects sudden spikes, drops, and missing telemetry from numeric DataFrames', () => {
    const spikeFrame = toDataFrame({
      name: 'http_latency_p95',
      fields: [
        { name: 'time', type: FieldType.time, values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => n * 60000) },
        { name: 'value', type: FieldType.number, values: [100, 102, 99, 101, 100, 98, 101, 450, 480, 510] },
      ],
    });
    const missingFrame = toDataFrame({
      name: 'scrape_series',
      fields: [
        { name: 'time', type: FieldType.time, values: [1, 2, 3, 4, 5, 6].map((n) => n * 60000) },
        { name: 'value', type: FieldType.number, values: [1, null, null, null, null, null] },
      ],
    });

    const anomalies = detectAnomaliesInFrames(
      [spikeFrame, missingFrame],
      getAnomalyConfig('medium', 60),
      'API Latency'
    );

    expect(anomalies.some((a) => a.type === 'latency_regression' || a.type === 'sudden_spike')).toBe(true);
    expect(anomalies.some((a) => a.type === 'missing_telemetry')).toBe(true);
    expect(anomalies.some((a) => a.type === 'repeated_failure')).toBe(true);
  });
});
