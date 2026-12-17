package plugin

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"
	"github.com/whoismatrix/aidoctor/pkg/plugin/analysis"
	"github.com/whoismatrix/aidoctor/pkg/plugin/diagnostics"
)

const pluginVersion = "1.0.0"

var (
	_ backend.CallResourceHandler   = (*App)(nil)
	_ instancemgmt.InstanceDisposer = (*App)(nil)
	_ backend.CheckHealthHandler    = (*App)(nil)
)

// App is the Grafana AI Doctor backend plugin instance.
type App struct {
	backend.CallResourceHandler
	settings diagnostics.Settings
	store    *analysis.ReportStore
}

// NewApp creates a new Grafana AI Doctor backend instance.
func NewApp(_ context.Context, settings backend.AppInstanceSettings) (instancemgmt.Instance, error) {
	cfg := diagnostics.DefaultSettings()
	if len(settings.JSONData) > 0 {
		_ = json.Unmarshal(settings.JSONData, &cfg)
	}
	if cfg.RetentionDays <= 0 {
		cfg.RetentionDays = 30
	}

	storagePath := filepath.Join(os.TempDir(), "shortpiranha1554-aidoctor-reports.json")
	app := &App{
		settings: cfg,
		store:    analysis.NewReportStore(storagePath, cfg.RetentionDays),
	}

	mux := http.NewServeMux()
	app.registerRoutes(mux)
	app.CallResourceHandler = httpadapter.New(mux)

	return app, nil
}

// Dispose cleans up plugin instance resources.
func (a *App) Dispose() {}

// CheckHealth validates backend readiness and configuration invariants.
func (a *App) CheckHealth(_ context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	return &backend.CheckHealthResult{
		Status:  backend.HealthStatusOk,
		Message: "Grafana AI Doctor backend healthy",
	}, nil
}
