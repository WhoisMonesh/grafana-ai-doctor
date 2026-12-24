package datasource

import (
	"regexp"
	"strings"
)

// QueryValidationFinding reports static issues found in PromQL or LogQL queries.
type QueryValidationFinding struct {
	Severity   string `json:"severity"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	Suggestion string `json:"suggestion,omitempty"`
}

// QueryValidationResult summarizes query syntax and best-practice checks.
type QueryValidationResult struct {
	Valid    bool                     `json:"valid"`
	Dialect  string                   `json:"dialect"`
	Findings []QueryValidationFinding `json:"findings"`
}

var (
	rateOnCounterRegex  = regexp.MustCompile(`\brate\s*\(\s*[^[]+\s*\)`)
	regexAllMatcher     = regexp.MustCompile(`=~\s*"\.\*"`)
	bareCounterSuffix   = regexp.MustCompile(`\b[a-zA-Z_:][a-zA-Z0-9_:]*_total\b`)
	highCardLabelRegex  = regexp.MustCompile(`by\s*\([^)]*(pod|instance|request_id|trace_id|user_id)[^)]*\)`)
	logqlBareStreamRe   = regexp.MustCompile(`^\s*\{\s*\}\s*$`)
)

// ValidateQuery performs deterministic, static checks on PromQL and LogQL queries.
func ValidateQuery(dialect, query string) QueryValidationResult {
	res := QueryValidationResult{
		Valid:    true,
		Dialect:  dialect,
		Findings: []QueryValidationFinding{},
	}

	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		res.Valid = false
		res.Findings = append(res.Findings, QueryValidationFinding{
			Severity: "high",
			Code:     "EMPTY_QUERY",
			Message:  "Query expression is empty.",
		})
		return res
	}

	if !hasBalancedDelimiters(trimmed) {
		res.Valid = false
		res.Findings = append(res.Findings, QueryValidationFinding{
			Severity:   "critical",
			Code:       "UNBALANCED_DELIMITERS",
			Message:    "Query contains unbalanced parentheses, brackets, or braces.",
			Suggestion: "Check matching (), [], and {} delimiters before executing.",
		})
	}

	if regexAllMatcher.MatchString(trimmed) {
		res.Findings = append(res.Findings, QueryValidationFinding{
			Severity:   "medium",
			Code:       "WILDCARD_REGEX_MATCHER",
			Message:    "Regex matcher `=~\".*\"` matches all values including empty strings and increases scan cost.",
			Suggestion: "Remove redundant `=~\".*\"` matchers or replace with `=~\".+\"` if non-empty is intended.",
		})
	}

	lowerDialect := strings.ToLower(dialect)
	if strings.Contains(lowerDialect, "prom") || lowerDialect == "promql" {
		if rateOnCounterRegex.MatchString(trimmed) {
			res.Valid = false
			res.Findings = append(res.Findings, QueryValidationFinding{
				Severity:   "critical",
				Code:       "RATE_MISSING_RANGE_VECTOR",
				Message:    "`rate()` requires a range vector selector (e.g. `[5m]` or `[$__rate_interval]`).",
				Suggestion: "Add `[$__rate_interval]` inside `rate(metric_total[$__rate_interval])`.",
			})
		}
		if bareCounterSuffix.MatchString(trimmed) && !strings.Contains(trimmed, "rate(") && !strings.Contains(trimmed, "increase(") && !strings.Contains(trimmed, "irate(") && !strings.Contains(trimmed, "resets(") {
			res.Findings = append(res.Findings, QueryValidationFinding{
				Severity:   "medium",
				Code:       "UNRATED_COUNTER",
				Message:    "Counter metric ending in `_total` is queried without `rate()`, `irate()`, or `increase()`.",
				Suggestion: "Wrap monotonic counters in `rate(...[$__rate_interval])` or `increase(...[$__interval])`.",
			})
		}
		if highCardLabelRegex.MatchString(trimmed) {
			res.Findings = append(res.Findings, QueryValidationFinding{
				Severity:   "low",
				Code:       "HIGH_CARDINALITY_AGGREGATION",
				Message:    "Aggregation groups by a potentially high-cardinality label (`pod`, `instance`, `request_id`, `trace_id`, or `user_id`).",
				Suggestion: "Ensure grouping cardinality is bounded for the selected time range.",
			})
		}
	}

	if strings.Contains(lowerDialect, "loki") || lowerDialect == "logql" {
		if logqlBareStreamRe.MatchString(trimmed) {
			res.Valid = false
			res.Findings = append(res.Findings, QueryValidationFinding{
				Severity:   "high",
				Code:       "EMPTY_LOG_STREAM_SELECTOR",
				Message:    "LogQL stream selector `{}` has no label matchers, which Loki rejects.",
				Suggestion: "Specify at least one stream label matcher, e.g. `{namespace=\"prod\"} |= \"error\"`.",
			})
		}
	}

	mutatingRe := regexp.MustCompile(`(?i)(?:^\s*(?:drop|delete|insert|update|alter|truncate|create|grant|revoke)\b|_delete_by_query|_update_by_query|/_bulk\b)`)
	if mutatingRe.MatchString(trimmed) {
		res.Valid = false
		res.Findings = append(res.Findings, QueryValidationFinding{
			Severity:   "critical",
			Code:       "READ_ONLY_VIOLATION",
			Message:    "Query contains mutating or destructive operations forbidden in Grafana AI Doctor's read-only diagnostic mode.",
			Suggestion: "Use read-only SELECT, Lucene, PPL, TraceQL, PromQL, or LogQL inspection queries.",
		})
	}

	return res
}

func hasBalancedDelimiters(s string) bool {
	stack := make([]rune, 0, 16)
	inSingle := false
	inDouble := false
	escaped := false

	for _, r := range s {
		if escaped {
			escaped = false
			continue
		}
		if r == '\\' && (inSingle || inDouble) {
			escaped = true
			continue
		}
		if r == '\'' && !inDouble {
			inSingle = !inSingle
			continue
		}
		if r == '"' && !inSingle {
			inDouble = !inDouble
			continue
		}
		if inSingle || inDouble {
			continue
		}
		switch r {
		case '(', '[', '{':
			stack = append(stack, r)
		case ')', ']', '}':
			if len(stack) == 0 {
				return false
			}
			top := stack[len(stack)-1]
			if (r == ')' && top != '(') || (r == ']' && top != '[') || (r == '}' && top != '{') {
				return false
			}
			stack = stack[:len(stack)-1]
		}
	}
	return !inSingle && !inDouble && len(stack) == 0
}
