import { analyzeTempoTraceDetail } from '../traces-analysis/tracesIntelligence';
import { exportReportAsHtml, exportReportAsJson, exportReportAsMarkdown, exportReportAsPrintPdf } from '../incident-management/reportExporter';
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

    const html = exportReportAsHtml(rep);
    expect(html).toContain('inv-123');
    expect(html).toContain('DB lock contention increased p95 latency.');
    expect(html).toContain('<style>');

    jest.useFakeTimers();
    const printSpy = jest.fn();
    const appendSpy = jest.spyOn(document.body, 'appendChild');
    const removeSpy = jest.spyOn(document.body, 'removeChild');
    appendSpy.mockImplementation((node: Node) => {
      const iframe = node as HTMLIFrameElement;
      if (iframe && iframe.tagName === 'IFRAME') {
        Object.defineProperty(iframe, 'contentWindow', {
          value: { focus: jest.fn(), print: printSpy, onafterprint: null },
          configurable: true,
        });
      }
      return node;
    });
    removeSpy.mockImplementation((node: Node) => node);
    const rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    const printRes = exportReportAsPrintPdf(rep);
    jest.runAllTimers();
    expect(printRes.ok).toBe(true);
    expect(printSpy).toHaveBeenCalledTimes(1);
    rafSpy.mockRestore();
    appendSpy.mockRestore();
    removeSpy.mockRestore();
    jest.useRealTimers();
  });

  it('detects sibling retry attempts with normalized operation names', () => {
    const retryAnalysis = analyzeTempoTraceDetail(
      'trace-retry',
      {
        batches: [
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'payment-service' } }] },
            scopeSpans: [
              {
                spans: [
                  { spanId: 'p1', name: 'POST /charge', startTimeUnixNano: '1000000000', endTimeUnixNano: '3000000000', status: { code: 2 } },
                  { spanId: 'c1', parentSpanId: 'p1', name: 'HikariPool.getConnection (attempt 1)', startTimeUnixNano: '1100000000', endTimeUnixNano: '1900000000', status: { code: 2 } },
                  { spanId: 'c2', parentSpanId: 'p1', name: 'HikariPool.getConnection (attempt 2)', startTimeUnixNano: '1910000000', endTimeUnixNano: '2950000000', status: { code: 2 } },
                ],
              },
            ],
          },
        ],
      },
      500
    );
    expect(retryAnalysis.retrySpanCount).toBeGreaterThanOrEqual(2);
    expect(retryAnalysis.issues.some((i) => i.category === 'retry_storm')).toBe(true);
  });
});
