package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/whoismatrix/aidoctor/pkg/plugin/analysis"
)

type mockCallResourceResponseSender struct {
	response *backend.CallResourceResponse
}

func (s *mockCallResourceResponseSender) Send(response *backend.CallResourceResponse) error {
	s.response = response
	return nil
}

func pCtx(login, role string, orgID int64) backend.PluginContext {
	ns := fmt.Sprintf("org-%d", orgID)
	if login == "" {
		return backend.PluginContext{Namespace: ns}
	}
	return backend.PluginContext{
		Namespace: ns,
		User: &backend.User{
			Login: login,
			Role:  role,
		},
	}
}

func TestCheckHealth(t *testing.T) {
	inst, err := NewApp(context.Background(), backend.AppInstanceSettings{})
	if err != nil {
		t.Fatalf("NewApp error: %s", err)
	}
	app := inst.(*App)
	res, err := app.CheckHealth(context.Background(), &backend.CheckHealthRequest{})
	if err != nil {
		t.Fatalf("CheckHealth error: %s", err)
	}
	if res.Status != backend.HealthStatusOk {
		t.Fatalf("expected HealthStatusOk, got %v", res.Status)
	}
}

func TestCallResourceAuthorizationAndRoutes(t *testing.T) {
	inst, err := NewApp(context.Background(), backend.AppInstanceSettings{
		JSONData: []byte(`{"retentionDays":14,"redactionEnabled":true,"redactEmails":true}`),
	})
	if err != nil {
		t.Fatalf("new app: %s", err)
	}
	app := inst.(*App)
	app.store = analysis.NewReportStore(14)

	cases := []struct {
		name      string
		pCtx      backend.PluginContext
		method    string
		path      string
		body      []byte
		expStatus int
	}{
		{
			name:      "ping allows health probe",
			pCtx:      pCtx("", "", 0),
			method:    http.MethodGet,
			path:      "ping",
			expStatus: http.StatusOK,
		},
		{
			name:      "capabilities rejects unauthenticated request",
			pCtx:      pCtx("", "", 0),
			method:    http.MethodGet,
			path:      "capabilities",
			expStatus: http.StatusUnauthorized,
		},
		{
			name:      "capabilities succeeds for authenticated viewer",
			pCtx:      pCtx("alice", "Viewer", 99),
			method:    http.MethodGet,
			path:      "capabilities",
			expStatus: http.StatusOK,
		},
		{
			name:      "validate-query detects missing range vector",
			pCtx:      pCtx("alice", "Viewer", 99),
			method:    http.MethodPost,
			path:      "validate-query",
			body:      []byte(`{"dialect":"prometheus","query":"rate(http_requests_total)"}`),
			expStatus: http.StatusOK,
		},
		{
			name:      "redact scrubs tokens",
			pCtx:      pCtx("alice", "Viewer", 99),
			method:    http.MethodPost,
			path:      "redact",
			body:      []byte(`{"text":"Bearer supersecretvalue12345 user=bob@example.com"}`),
			expStatus: http.StatusOK,
		},
		{
			name:      "reports rejects unauthenticated post",
			pCtx:      pCtx("", "", 0),
			method:    http.MethodPost,
			path:      "reports",
			body:      []byte(`{"id":"inv-1","title":"Test","kind":"rca","overallSeverity":"high","confidence":"high","payload":{"ok":true}}`),
			expStatus: http.StatusUnauthorized,
		},
		{
			name:      "reports saves valid investigation",
			pCtx:      pCtx("alice", "Editor", 99),
			method:    http.MethodPost,
			path:      "reports",
			body:      []byte(`{"id":"inv-test-1","title":"High Latency","kind":"rca","overallSeverity":"high","confidence":"high","payload":{"summary":"real"}}`),
			expStatus: http.StatusCreated,
		},
		{
			name:      "cross-user viewer cannot read alice report",
			pCtx:      pCtx("bob", "Viewer", 99),
			method:    http.MethodGet,
			path:      "reports/inv-test-1",
			expStatus: http.StatusForbidden,
		},
		{
			name:      "same-org admin can read alice report",
			pCtx:      pCtx("carol", "Admin", 99),
			method:    http.MethodGet,
			path:      "reports/inv-test-1",
			expStatus: http.StatusOK,
		},
		{
			name:      "different-org admin cannot read org 99 report",
			pCtx:      pCtx("carol", "Admin", 100),
			method:    http.MethodGet,
			path:      "reports/inv-test-1",
			expStatus: http.StatusForbidden,
		},
		{
			name:      "owner can delete own report",
			pCtx:      pCtx("alice", "Editor", 99),
			method:    http.MethodDelete,
			path:      "reports/inv-test-1",
			expStatus: http.StatusOK,
		},
		{
			name:      "not found handler returns 404",
			pCtx:      pCtx("", "", 0),
			method:    http.MethodGet,
			path:      "not_found",
			expStatus: http.StatusNotFound,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var r mockCallResourceResponseSender
			err := app.CallResource(context.Background(), &backend.CallResourceRequest{
				PluginContext: tc.pCtx,
				Method:        tc.method,
				Path:          tc.path,
				Body:          tc.body,
			}, &r)
			if err != nil {
				t.Fatalf("CallResource error: %s", err)
			}
			if r.response == nil {
				t.Fatal("nil response")
			}
			if r.response.Status != tc.expStatus {
				t.Fatalf("expected status %d, got %d (body=%s)", tc.expStatus, r.response.Status, string(r.response.Body))
			}

			if tc.path == "redact" && tc.expStatus == http.StatusOK {
				var out map[string]any
				if err := json.Unmarshal(r.response.Body, &out); err != nil {
					t.Fatalf("unmarshal redact: %s", err)
				}
				if bytes.Contains(r.response.Body, []byte("supersecretvalue12345")) || bytes.Contains(r.response.Body, []byte("bob@example.com")) {
					t.Fatalf("secret or email leaked in redact output: %s", string(r.response.Body))
				}
			}
		})
	}
}

func TestRateLimiterBlocksAbuse(t *testing.T) {
	inst, err := NewApp(context.Background(), backend.AppInstanceSettings{})
	if err != nil {
		t.Fatalf("new app: %s", err)
	}
	app := inst.(*App)
	app.limiter = newUserRateLimiter(2, time.Minute)

	for i := 0; i < 3; i++ {
		var r mockCallResourceResponseSender
		err := app.CallResource(context.Background(), &backend.CallResourceRequest{
			PluginContext: pCtx("alice", "Editor", 1),
			Method:        http.MethodPost,
			Path:          "validate-query",
			Body:          []byte(`{"dialect":"prometheus","query":"up"}`),
		}, &r)
		if err != nil {
			t.Fatalf("CallResource error: %s", err)
		}
		if i < 2 && r.response.Status != http.StatusOK {
			t.Fatalf("expected 200 on request %d, got %d", i+1, r.response.Status)
		}
		if i == 2 && r.response.Status != http.StatusTooManyRequests {
			t.Fatalf("expected 429 on request %d, got %d", i+1, r.response.Status)
		}
	}
}
