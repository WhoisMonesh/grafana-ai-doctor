import { analyzeTempoTraceDetail } from '../traces-analysis/tracesIntelligence';
import { exportReportAsJson, exportReportAsMarkdown } from '../incident-management/reportExporter';
import { InvestigationReport } from '../../types';

describe('features/traces-analysis & incident-management', () => {
  it('extracts service dependency edges and slow/error spans from Tempo trace payload', () => {
    const analysis = analyzeTempoTraceDetail(
      'trace-abc',
      {
        batches: [
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api-gateway' } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    spanId: 'span-1',
                    name: 'GET /checkout',
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '1900000000',
                    status: { code: 1 },
                  },
                ],
              },
            ],
          },
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'postgres-proxy' } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    spanId: 'span-2',
                    parentSpanId: 'span-1',
                    name: 'SELECT orders',
                    startTimeUnixNano: '1100000000',
                    endTimeUnixNano: '1850000000',
                    status: { code: 2, message: 'lock wait timeout' },
                    attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }],
                  },
                ],
              },
            ],
          },
        ],
      },
      500
    );

    expect(analysis.hasFailure).toBe(true);
    expect(analysis.edges).toEqual([{ parent: 'api-gateway', child: 'postgres-proxy', callCount: 1, errorCount: 1 }]);
    expect(analysis.issues.length).toBe(2);
  });

  it('exports complete Markdown and JSON investigation reports', () => {
    const rep: InvestigationReport = {
      id: 'inv-123',
      title: 'Checkout Latency Incident',
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
      createdBy: 'alice',
      orgId: 1,
      kind: 'rca',
      dashboardUid: 'checkout',
      dashboardTitle: 'Checkout',
      timeRange: { from: 'now-1h', to: 'now' },
      overallSeverity: 'high',
      confidence: 'high',
      findings: [],
      anomalies: [],
      diagnosis: {
        executiveSummary: 'DB lock contention increased p95 latency.',
        overallSeverity: 'high',
        affectedResources: ['postgres-proxy'],
        confirmedObservations: ['p95 latency rose 300%'],
        stronglySupportedConclusions: ['Postgres lock contention'],
        possibleExplanations: [],
        unknownInformation: [],
        detectedIssues: [],
        rootCauseHypotheses: [],
        confidence: 'high',
        operationalImpact: 'Checkout slowdowns',
        recommendedFixes: [],
        suggestedQueries: [],
        verificationSteps: [],
        generatedBy: 'deterministic_fallback',
        generatedAt: '2026-12-16T00:00:00Z',
      },
      remediations: [],
      verificationSteps: [],
      llmUsed: false,
      mcpUsed: false,
    };

    const md = exportReportAsMarkdown(rep);
    expect(md).toContain('# Grafana AI Doctor — Investigation Report');
    expect(md).toContain('inv-123');
    expect(md).toContain('DB lock contention increased p95 latency.');

    const parsed = JSON.parse(exportReportAsJson(rep));
    expect(parsed.id).toBe('inv-123');
  });
});
