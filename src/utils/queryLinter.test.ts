import { lintObservabilityQuery } from './queryLinter';

describe('utils/queryLinter', () => {
  it('flags rate() missing range vector and proposes rewritten query', () => {
    const issues = lintObservabilityQuery('prometheus', 'rate(http_requests_total)');
    expect(issues.some((i) => i.code === 'RATE_MISSING_RANGE_VECTOR')).toBe(true);
    const fix = issues.find((i) => i.code === 'RATE_MISSING_RANGE_VECTOR');
    expect(fix?.rewrittenQuery).toContain('[$__rate_interval]');
  });

  it('flags unrated *_total counters and missing le in histogram_quantile', () => {
    const counterIssues = lintObservabilityQuery('prometheus', 'sum(http_requests_total)');
    expect(counterIssues.some((i) => i.code === 'UNRATED_COUNTER')).toBe(true);

    const histIssues = lintObservabilityQuery('prometheus', 'histogram_quantile(0.95, sum by (job) (rate(req_bucket[5m])))');
    expect(histIssues.some((i) => i.code === 'HISTOGRAM_QUANTILE_MISSING_LE')).toBe(true);
  });

  it('flags empty LogQL selector and unbalanced brackets', () => {
    const lokiIssues = lintObservabilityQuery('loki', '{}');
    expect(lokiIssues.some((i) => i.code === 'EMPTY_LOGQL_SELECTOR')).toBe(true);

    const badParens = lintObservabilityQuery('prometheus', 'sum(rate(up[5m])');
    expect(badParens.some((i) => i.code === 'UNBALANCED_BRACKETS')).toBe(true);
  });
});
