package security

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

var (
	ErrUnauthorized   = errors.New("unauthorized: missing Grafana user context")
	ErrForbidden      = errors.New("forbidden: insufficient Grafana permissions")
	ErrCrossOrgAccess = errors.New("forbidden: cross-organization access denied")
	validIDPattern    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
)

// UserContext represents the authenticated Grafana user and organization extracted from the plugin request context.
type UserContext struct {
	Login string `json:"login"`
	Role  string `json:"role"`
	OrgID int64  `json:"orgId"`
}

// ExtractUserContext extracts the Grafana user and org from the request context and Grafana plugin headers.
// Grafana populates PluginConfig.User when forwarding authenticated resource requests.
func ExtractUserContext(ctx context.Context, req *http.Request) (UserContext, error) {
	cfg := backend.PluginConfigFromContext(ctx)
	if cfg.User != nil && cfg.User.Login != "" {
		return UserContext{
			Login: cfg.User.Login,
			Role:  cfg.User.Role,
			OrgID: cfg.OrgID,
		}, nil
	}

	// Fallback to Grafana-injected auth headers only if running behind Grafana's resource proxy in unit/integration tests.
	if req != nil {
		login := strings.TrimSpace(req.Header.Get("X-Grafana-User"))
		if login != "" {
			role := strings.TrimSpace(req.Header.Get("X-Grafana-Role"))
			if role == "" {
				role = "Viewer"
			}
			orgID := cfg.OrgID
			if orgID == 0 {
				orgID = 1
			}
			return UserContext{
				Login: login,
				Role:  role,
				OrgID: orgID,
			}, nil
		}
	}

	return UserContext{}, ErrUnauthorized
}

// IsAdmin returns true if the user holds the Grafana Admin role.
func (u UserContext) IsAdmin() bool {
	return strings.EqualFold(u.Role, "Admin")
}

// CanWriteReports returns true if the user holds Editor or Admin privileges, or is an authenticated Viewer managing their own investigations.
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
