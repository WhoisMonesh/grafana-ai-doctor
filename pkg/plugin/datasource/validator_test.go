package datasource

import "testing"

func TestValidateQuery(t *testing.T) {
	res := ValidateQuery("prometheus", "rate(http_requests_total)")
	if res.Valid {
		t.Fatal("expected rate without range vector to be invalid")
	}
	if len(res.Findings) == 0 || res.Findings[0].Code != "RATE_MISSING_RANGE_VECTOR" {
		t.Fatalf("unexpected findings: %+v", res.Findings)
	}

	valid := ValidateQuery("prometheus", `sum by (service) (rate(http_requests_total[5m]))`)
	if !valid.Valid {
		t.Fatalf("expected valid query, got findings: %+v", valid.Findings)
	}

	lokiEmpty := ValidateQuery("loki", `{}`)
	if lokiEmpty.Valid {
		t.Fatal("expected empty LogQL selector to be invalid")
	}

	unbalanced := ValidateQuery("prometheus", `sum(rate(up[5m])`)
	if unbalanced.Valid {
		t.Fatal("expected unbalanced parens to be invalid")
	}

	mutatingSql := ValidateQuery("sql", `DELETE FROM users WHERE id = 1`)
	if mutatingSql.Valid {
		t.Fatal("expected DELETE SQL query to be blocked by read-only policy")
	}
	if len(mutatingSql.Findings) == 0 || mutatingSql.Findings[0].Code != "READ_ONLY_VIOLATION" {
		t.Fatalf("expected READ_ONLY_VIOLATION finding, got %+v", mutatingSql.Findings)
	}

	pplValid := ValidateQuery("ppl", `source = logs-* | where SeverityText = "ERROR" | stats count()`)
	if !pplValid.Valid {
		t.Fatalf("expected valid PPL query, got %+v", pplValid.Findings)
	}
}
