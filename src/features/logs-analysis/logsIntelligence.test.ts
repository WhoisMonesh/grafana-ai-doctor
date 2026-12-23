import { FieldType, toDataFrame } from '@grafana/data';
import { buildLogqlFromFilters, buildLogQueryForDatasource, clusterAndMinimizeLogs } from './logsIntelligence';
import { settingsToRedactionPolicy } from '../../utils/security';

describe('features/logs-analysis/logsIntelligence', () => {
  it('clusters recurring log errors and redacts secrets/emails', () => {
    const frame = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [1700000000000, 1700000005000, 1700000010000] },
        {
          name: 'Line',
          type: FieldType.string,
          values: [
            'ERROR db connection timeout for user=alice@example.com token=Bearer secret-tok-123456',
            'ERROR db connection timeout for user=bob@example.com token=Bearer secret-tok-654321',
            'FATAL out of memory killed process 4421',
          ],
        },
      ],
    });

    const result = clusterAndMinimizeLogs(
      'loki-1',
      'Loki',
      '{app="api"}',
      [frame],
      settingsToRedactionPolicy({ redactionEnabled: true, redactEmails: true })
    );

    expect(result.totalLinesAnalyzed).toBe(3);
    expect(result.errorLineCount).toBe(3);
    expect(result.redactedItemsCount).toBeGreaterThanOrEqual(4);
    expect(result.clusters).toHaveLength(2);
    expect(result.clusters[0].count).toBe(2);
    expect(result.clusters[0].redactedExampleLine).not.toContain('alice@example.com');
    expect(result.clusters[0].redactedExampleLine).not.toContain('secret-tok-123456');
    expect(result.clusters[1].category).toBe('oom');
  });

  it('builds valid LogQL from selective filters and classifies disk exhaustion logs', () => {
    const query = buildLogqlFromFilters({
      labelName: 'service_name',
      labelValue: 'credit-cards',
      focusPreset: 'disk_io',
      includeText: 'Z:',
      excludeText: 'health',
    });
    expect(query).toContain('{service_name="credit-cards"}');
    expect(query).toContain('no space left');
    expect(query).toContain('|= "Z:"');
    expect(query).toContain('!= "health"');

    const diskFrame = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [1700000000000] },
        { name: 'Line', type: FieldType.string, values: ['ERROR write failed on drive Z:: No space left on device (ENOSPC)'] },
      ],
    });
    const res = clusterAndMinimizeLogs('loki-1', 'Loki', query, [diskFrame], settingsToRedactionPolicy({}));
    expect(res.clusters[0].category).toBe('disk_io');
    expect(res.clusters[0].severity).toBe('critical');

    const critFrame = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [1700000001000] },
        { name: 'Line', type: FieldType.string, values: ['level=error service=credit-cards-app msg="Disk space critical 99.6% used on device=Z: write_buffer_stalled"'] },
      ],
    });
    const resCrit = clusterAndMinimizeLogs('loki-1', 'Loki', query, [critFrame], settingsToRedactionPolicy({}));
    expect(resCrit.clusters[0].category).toBe('disk_io');
    expect(resCrit.clusters[0].severity).toBe('critical');
  });

  it('builds OpenSearch Lucene queries and parses OTel/OpenSearch wide log frames', () => {
    const luceneQ = buildLogQueryForDatasource('grafana-opensearch-datasource', {
      labelName: 'resource.service.name',
      labelValue: 'checkout-otel',
      focusPreset: 'timeouts_db',
    });
    expect(luceneQ).toContain('resource.service.name:"checkout-otel"');
    expect(luceneQ).toContain('AND');
    expect(luceneQ).not.toContain('|~');

    const osFrame = toDataFrame({
      fields: [
        { name: '@timestamp', type: FieldType.time, values: [1700000002000] },
        { name: 'severityText', type: FieldType.string, values: ['ERROR'] },
        { name: 'resource.service.name', type: FieldType.string, values: ['checkout-otel'] },
        { name: 'traceId', type: FieldType.string, values: ['tr-otel-5001'] },
        { name: 'body', type: FieldType.string, values: ['HikariPool-1 connection timeout after 30000ms'] },
      ],
    });
    const resOs = clusterAndMinimizeLogs('os-1', 'OpenSearch', luceneQ, [osFrame], settingsToRedactionPolicy({}), 500, 'grafana-opensearch-datasource');
    expect(resOs.clusters[0].service).toBe('checkout-otel');
    expect(resOs.clusters[0].category).toBe('connection_pool');
    expect(resOs.clusters[0].relatedTraceIds).toContain('tr-otel-5001');
    expect(resOs.suggestedQueries[0].query).toContain('severityText');
  });
});
