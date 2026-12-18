export interface StaticQueryIssue {
  code: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  message: string;
  suggestion: string;
  rewrittenQuery?: string;
}

export function lintObservabilityQuery(datasourceType: string | undefined, rawExpr: string): StaticQueryIssue[] {
  const expr = (rawExpr || '').trim();
  const ds = (datasourceType || '').toLowerCase();
  const issues: StaticQueryIssue[] = [];

  if (
    ds === 'testdata' ||
    ds === 'grafana-testdata-datasource' ||
    ds === 'grafana' ||
    ds === '__expr__' ||
    ds === 'datasource' ||
    expr.startsWith('scenario:')
  ) {
    return issues;
  }

  if (!expr) {
    issues.push({
      code: 'EMPTY_QUERY',
      severity: 'high',
      message: 'Panel query expression is empty.',
      suggestion: 'Provide a valid query expression for this data source.',
    });
    return issues;
  }

  if (!hasBalancedBrackets(expr)) {
    issues.push({
      code: 'UNBALANCED_BRACKETS',
      severity: 'critical',
      message: 'Query has unbalanced parentheses, square brackets, or curly braces.',
      suggestion: 'Verify matching (), [], and {} pairs.',
    });
  }

  if (/=~\s*["']\.\*["']/.test(expr)) {
    issues.push({
      code: 'WILDCARD_REGEX_MATCHER',
      severity: 'medium',
      message: 'Matcher `=~".*"` scans every label value including empty labels.',
      suggestion: 'Remove redundant `=~".*"` matchers or use `=~".+"` to match non-empty values.',
      rewrittenQuery: expr.replace(/,?\s*[a-zA-Z_][a-zA-Z0-9_]*=~\s*["']\.\*["']/g, ''),
    });
  }

  if (ds.includes('prom') || ds.includes('mimir') || isLikelyPromQL(expr)) {
    const missingRangeMatch = expr.match(/\b(rate|irate|increase)\s*\(\s*([a-zA-Z_:][a-zA-Z0-9_:]*(\{[^}]*\})?)\s*\)/);
    if (missingRangeMatch) {
      const fn = missingRangeMatch[1];
      const inner = missingRangeMatch[2];
      issues.push({
        code: 'RATE_MISSING_RANGE_VECTOR',
        severity: 'critical',
        message: `\`${fn}()\` requires a range vector selector such as \`[$__rate_interval]\` or \`[5m]\`.`,
        suggestion: `Append \`[$__rate_interval]\` inside \`${fn}(...)\`.`,
        rewrittenQuery: expr.replace(missingRangeMatch[0], `${fn}(${inner}[$__rate_interval])`),
      });
    }

    if (
      /\b[a-zA-Z_:][a-zA-Z0-9_:]*_total\b/.test(expr) &&
      !/\b(rate|irate|increase|resets|changes|delta|idelta)\s*\(/.test(expr)
    ) {
      issues.push({
        code: 'UNRATED_COUNTER',
        severity: 'medium',
        message: 'Counter metric (`*_total`) is queried raw instead of computing its rate or increase.',
        suggestion: 'Wrap monotonic counters in `rate(...[$__rate_interval])` or `increase(...[$__interval])`.',
        rewrittenQuery: `rate((${expr})[$__rate_interval])`,
      });
    }

    if (/histogram_quantile\s*\(/.test(expr) && !/\ble\b/.test(expr) && !/sum\s+by\s*\([^)]*\ble\b/.test(expr)) {
      issues.push({
        code: 'HISTOGRAM_QUANTILE_MISSING_LE',
        severity: 'high',
        message: '`histogram_quantile()` typically requires preserving the `le` bucket label in `sum by (..., le)`.',
        suggestion: 'Include `le` in the `by (...)` aggregation clause.',
      });
    }

    if (/\bby\s*\([^)]*(pod|instance|request_id|trace_id|user_id)[^)]*\)/.test(expr)) {
      issues.push({
        code: 'HIGH_CARDINALITY_GROUPING',
        severity: 'low',
        message: 'Query aggregates by a high-cardinality label (`pod`, `instance`, `request_id`, or `trace_id`).',
        suggestion: 'Group by coarser dimensions like `service`, `namespace`, or `job` where possible.',
      });
    }
  }

  if (ds.includes('loki') || isLikelyLogQL(expr)) {
    if (/^\{\s*\}$/.test(expr)) {
      issues.push({
        code: 'EMPTY_LOGQL_SELECTOR',
        severity: 'critical',
        message: 'LogQL stream selector `{}` has no label matchers and will be rejected by Loki.',
        suggestion: 'Add at least one stream label matcher such as `{namespace="production"}`.',
      });
    }
    if (/\|\=\s*["']\s*["']/.test(expr)) {
      issues.push({
        code: 'EMPTY_LOGQL_FILTER',
        severity: 'low',
        message: 'Empty line filter `|= ""` has no effect.',
        suggestion: 'Remove empty line filter or provide an error substring such as `|= "error"`.',
      });
    }
  }

  return issues;
}

function isLikelyPromQL(expr: string): boolean {
  return /\b(rate|histogram_quantile|sum|avg|max|min|increase)\s*\(/.test(expr) || /_total\b|_bucket\b/.test(expr);
}

function isLikelyLogQL(expr: string): boolean {
  return /\|=|\|~|!=|!~|\|\s*(json|logfmt|regexp|pattern)/.test(expr);
}

function hasBalancedBrackets(input: string): boolean {
  const stack: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (const ch of input) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) {
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const top = stack.pop();
      if ((ch === ')' && top !== '(') || (ch === ']' && top !== '[') || (ch === '}' && top !== '{')) {
        return false;
      }
    }
  }
  return !inSingle && !inDouble && stack.length === 0;
}
