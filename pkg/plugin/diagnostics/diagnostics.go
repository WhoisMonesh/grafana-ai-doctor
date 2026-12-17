package diagnostics

import (
	"github.com/whoismatrix/aidoctor/pkg/plugin/security"
)

// Settings mirrors non-secret plugin jsonData settings stored by Grafana.
type Settings struct {
	EnableMCP          bool     `json:"enableMcp"`
	PreferredModel     string   `json:"preferredModel"`
	LLMTimeoutMs       int      `json:"llmTimeoutMs"`
	MaxContextTokens   int      `json:"maxContextTokens"`
	RedactionEnabled   bool     `json:"redactionEnabled"`
	RedactEmails       bool     `json:"redactEmails"`
	RedactIPs          bool     `json:"redactIps"`
	CustomRedactPats   []string `json:"customRedactPatterns"`
	AnomalySensitivity string   `json:"anomalySensitivity"`
	RetentionDays      int      `json:"retentionDays"`
}

// DefaultSettings returns safe production defaults when plugin settings have not been customized yet.
func DefaultSettings() Settings {
	return Settings{
		EnableMCP:          true,
		PreferredModel:     "base",
		LLMTimeoutMs:       60000,
		MaxContextTokens:   6000,
		RedactionEnabled:   true,
		RedactEmails:       true,
		RedactIPs:          false,
		AnomalySensitivity: "medium",
		RetentionDays:      30,
	}
}

// Capabilities describes the authenticated user's capabilities and plugin state.
type Capabilities struct {
	Status          string `json:"status"`
	PluginVersion   string `json:"pluginVersion"`
	UserLogin       string `json:"userLogin"`
	UserRole        string `json:"userRole"`
	OrgID           int64  `json:"orgId"`
	RetentionDays   int    `json:"retentionDays"`
	RedactionActive bool   `json:"redactionActive"`
	Permissions     struct {
		CanReadDashboards   bool `json:"canReadDashboards"`
		CanQueryDatasources bool `json:"canQueryDatasources"`
		CanManageReports    bool `json:"canManageReports"`
		IsAdmin             bool `json:"isAdmin"`
	} `json:"permissions"`
}

// BuildCapabilities builds a RBAC-accurate capability summary for the current user.
func BuildCapabilities(user security.UserContext, settings Settings, version string) Capabilities {
	c := Capabilities{
		Status:          "ok",
		PluginVersion:   version,
		UserLogin:       user.Login,
		UserRole:        user.Role,
		OrgID:           user.OrgID,
		RetentionDays:   settings.RetentionDays,
		RedactionActive: settings.RedactionEnabled,
	}
	c.Permissions.CanReadDashboards = user.Login != ""
	c.Permissions.CanQueryDatasources = user.Login != ""
	c.Permissions.CanManageReports = user.CanWriteReports()
	c.Permissions.IsAdmin = user.IsAdmin()
	return c
}
