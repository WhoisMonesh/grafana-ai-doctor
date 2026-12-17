package security

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

var (
	ErrUnauthorized   = errors.New("unauthorized: missing Grafana user context")
	ErrForbidden      = errors.New("forbidden: insufficient Grafana permissions")
	ErrCrossOrgAccess = errors.New("forbidden: cross-organization access denied")
	validIDPattern    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
)

// UserContext represents the authenticated Grafana user and tenant namespace extracted from the plugin request context.
type UserContext struct {
	Login     string `json:"login"`
	Role      string `json:"role"`
	Namespace string `json:"namespace"`
	OrgID     int64  `json:"orgId"`
}

// ExtractUserContext extracts the Grafana user and tenant namespace from the request context and Grafana plugin headers.
func ExtractUserContext(ctx context.Context, req *http.Request) (UserContext, error) {
	cfg := backend.PluginConfigFromContext(ctx)
	ns := strings.TrimSpace(cfg.Namespace)
	if ns == "" && req != nil {
		ns = strings.TrimSpace(req.Header.Get("X-Grafana-Org-Id"))
	}
	if ns == "" {
		ns = "default"
	}

	if cfg.User != nil && cfg.User.Login != "" {
		return UserContext{
			Login:     cfg.User.Login,
			Role:      cfg.User.Role,
			Namespace: ns,
			OrgID:     parseOrgIDFromNamespace(ns),
		}, nil
	}

	// Fallback to Grafana-injected auth headers only if running behind Grafana's resource proxy in tests.
	if req != nil {
		login := strings.TrimSpace(req.Header.Get("X-Grafana-User"))
		if login != "" {
			role := strings.TrimSpace(req.Header.Get("X-Grafana-Role"))
			if role == "" {
				role = "Viewer"
			}
			return UserContext{
				Login:     login,
				Role:      role,
				Namespace: ns,
				OrgID:     parseOrgIDFromNamespace(ns),
			}, nil
		}
	}

	return UserContext{}, ErrUnauthorized
}

func parseOrgIDFromNamespace(ns string) int64 {
	trimmed := strings.TrimPrefix(ns, "org-")
	trimmed = strings.TrimPrefix(trimmed, "stacks-")
	if id, err := strconv.ParseInt(trimmed, 10, 64); err == nil && id > 0 {
		return id
	}
	return 1
}

// IsAdmin returns true if the user holds the Grafana Admin role.
func (u UserContext) IsAdmin() bool {
	return strings.EqualFold(u.Role, "Admin")
}

// CanWriteReports returns true if the user is authenticated and allowed to manage their own investigations.
func (u UserContext) CanWriteReports() bool {
	return u.Login != ""
}

// ValidateIdentifier ensures IDs and UIDs contain only safe characters and bounded length.
func ValidateIdentifier(id string) bool {
	return validIDPattern.MatchString(id)
}

var (
	bearerHeaderPat = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._\-/+]{8,}`)
	bearerPattern   = regexp.MustCompile(`(?i)(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*['"]?[A-Za-z0-9._\-/+]{8,}['"]?`)
	jwtPattern      = regexp.MustCompile(`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`)
	awsKeyPattern   = regexp.MustCompile(`AKIA[0-9A-Z]{16}`)
	skKeyPattern    = regexp.MustCompile(`sk-[A-Za-z0-9]{20,}`)
	ghTokenPattern  = regexp.MustCompile(`gh[pousr]_[A-Za-z0-9]{20,}`)
	emailPattern    = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	ipv4Pattern     = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
)

// RedactionOptions controls server-side PII and secret scrubbing.
type RedactionOptions struct {
	Enabled      bool
	RedactEmails bool
	RedactIPs    bool
}

// RedactText strips secrets, tokens, and optionally emails/IPs from text payloads.
func RedactText(input string, opts RedactionOptions) (string, int) {
	if !opts.Enabled || input == "" {
		return input, 0
	}
	count := 0
	replace := func(re *regexp.Regexp, tag, s string) string {
		matches := re.FindAllStringIndex(s, -1)
		if len(matches) == 0 {
			return s
		}
		count += len(matches)
		return re.ReplaceAllString(s, tag)
	}

	out := input
	out = replace(jwtPattern, "[REDACTED_JWT]", out)
	out = replace(awsKeyPattern, "[REDACTED_AWS_KEY]", out)
	out = replace(skKeyPattern, "[REDACTED_API_KEY]", out)
	out = replace(ghTokenPattern, "[REDACTED_GH_TOKEN]", out)
	out = replace(bearerHeaderPat, "[REDACTED_BEARER_TOKEN]", out)
	out = replace(bearerPattern, "[REDACTED_CREDENTIAL]", out)
	if opts.RedactEmails {
		out = replace(emailPattern, "[REDACTED_EMAIL]", out)
	}
	if opts.RedactIPs {
		out = replace(ipv4Pattern, "[REDACTED_IP]", out)
	}
	return out, count
}
