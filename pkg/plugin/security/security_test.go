package security

import (
	"context"
	"net/http"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func TestRedactText(t *testing.T) {
	raw := "Authorization: Bearer my-secret-token-123456 email=admin@corp.example ip=10.20.30.40 sk-abcdefghijklmnop12345 postgres://dbuser:Pass99@pg.internal:5432/app -----BEGIN EC PRIVATE KEY-----\nabcdef12345\n-----END EC PRIVATE KEY-----"
	redacted, count := RedactText(raw, RedactionOptions{
		Enabled:      true,
		RedactEmails: true,
		RedactIPs:    true,
	})
	if count < 6 {
		t.Fatalf("expected >=6 redactions, got %d (%s)", count, redacted)
	}
	for _, secret := range []string{"my-secret-token-123456", "admin@corp.example", "10.20.30.40", "sk-abcdefghijklmnop12345", "Pass99", "abcdef12345"} {
		if contains(redacted, secret) {
			t.Fatalf("secret %q still present in %q", secret, redacted)
		}
	}
}

func TestExtractUserContextRejectsSpoofedHeaders(t *testing.T) {
	req, err := http.NewRequest(http.MethodGet, "/capabilities", nil)
	if err != nil {
		t.Fatalf("new request: %s", err)
	}
	req.Header.Set("X-Grafana-User", "attacker")
	req.Header.Set("X-Grafana-Role", "Admin")

	ctx := backend.WithPluginContext(context.Background(), backend.PluginContext{Namespace: "org-1"})
	if _, err := ExtractUserContext(ctx, req); err == nil {
		t.Fatal("expected ExtractUserContext to reject spoofed headers when PluginContext.User is nil")
	}
}

func contains(haystack, needle string) bool {
	return len(needle) > 0 && len(haystack) >= len(needle) && (haystack == needle || indexOf(haystack, needle) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i <= len(s)-len(sub); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
