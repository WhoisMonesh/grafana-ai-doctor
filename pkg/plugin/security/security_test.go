package security

import "testing"

func TestRedactText(t *testing.T) {
	raw := "Authorization: Bearer my-secret-token-123456 email=admin@corp.example ip=10.20.30.40 sk-abcdefghijklmnop12345"
	redacted, count := RedactText(raw, RedactionOptions{
		Enabled:      true,
		RedactEmails: true,
		RedactIPs:    true,
	})
	if count < 4 {
		t.Fatalf("expected >=4 redactions, got %d (%s)", count, redacted)
	}
	for _, secret := range []string{"my-secret-token-123456", "admin@corp.example", "10.20.30.40", "sk-abcdefghijklmnop12345"} {
		if contains(redacted, secret) {
			t.Fatalf("secret %q still present in %q", secret, redacted)
		}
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
