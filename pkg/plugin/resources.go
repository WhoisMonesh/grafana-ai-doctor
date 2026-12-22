package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/whoismatrix/aidoctor/pkg/plugin/analysis"
	"github.com/whoismatrix/aidoctor/pkg/plugin/datasource"
	"github.com/whoismatrix/aidoctor/pkg/plugin/diagnostics"
	"github.com/whoismatrix/aidoctor/pkg/plugin/security"
)

const maxRequestBodyBytes = 2 << 20 // 2 MiB cap for report/validation payloads

type userRateLimiter struct {
	mu      sync.Mutex
	maxReq  int
	window  time.Duration
	buckets map[string][]time.Time
}

func newUserRateLimiter(maxReq int, window time.Duration) *userRateLimiter {
	return &userRateLimiter{
		maxReq:  maxReq,
		window:  window,
		buckets: make(map[string][]time.Time),
	}
}

func (rl *userRateLimiter) allow(user security.UserContext) bool {
	if rl == nil {
		return true
	}
	key := fmt.Sprintf("%d:%s", user.OrgID, user.Login)
	now := time.Now()
	cutoff := now.Add(-rl.window)

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if len(rl.buckets) > 1000 {
		for k, times := range rl.buckets {
			if len(times) == 0 || times[len(times)-1].Before(cutoff) {
				delete(rl.buckets, k)
			}
		}
	}

	hist := rl.buckets[key]
	pruned := hist[:0]
	for _, ts := range hist {
		if ts.After(cutoff) {
			pruned = append(pruned, ts)
		}
	}
	if len(pruned) >= rl.maxReq {
		rl.buckets[key] = pruned
		return false
	}
	rl.buckets[key] = append(pruned, now)
	return true
}

func (a *App) registerRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/ping", a.handlePing)
	mux.HandleFunc("/capabilities", a.handleCapabilities)
	mux.HandleFunc("/validate-query", a.handleValidateQuery)
	mux.HandleFunc("/redact", a.handleRedact)
	mux.HandleFunc("/reports", a.handleReports)
	mux.HandleFunc("/reports/", a.handleReportByID)
}

func (a *App) handlePing(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"message": "ok"})
}

func (a *App) handleCapabilities(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	user, err := security.ExtractUserContext(req.Context(), req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	caps := diagnostics.BuildCapabilities(user, a.settings, pluginVersion)
	writeJSON(w, http.StatusOK, caps)
}

func (a *App) handleValidateQuery(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	user, err := security.ExtractUserContext(req.Context(), req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	if !a.limiter.allow(user) {
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	var payload struct {
		Dialect string `json:"dialect"`
		Query   string `json:"query"`
	}
	if err := decodeJSONBody(req, &payload); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	result := datasource.ValidateQuery(payload.Dialect, payload.Query)
	writeJSON(w, http.StatusOK, result)
}

func (a *App) handleRedact(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	user, err := security.ExtractUserContext(req.Context(), req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	if !a.limiter.allow(user) {
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	var payload struct {
		Text string `json:"text"`
	}
	if err := decodeJSONBody(req, &payload); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	redacted, count := security.RedactText(payload.Text, security.RedactionOptions{
		Enabled:      a.settings.RedactionEnabled,
		RedactEmails: a.settings.RedactEmails,
		RedactIPs:    a.settings.RedactIPs,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"redactedText":  redacted,
		"redactedCount": count,
	})
}

func (a *App) handleReports(w http.ResponseWriter, req *http.Request) {
	user, err := security.ExtractUserContext(req.Context(), req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	if !a.limiter.allow(user) {
		http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
		return
	}
	switch req.Method {
	case http.MethodGet:
		reports := a.store.List(user)
		writeJSON(w, http.StatusOK, map[string]any{"reports": reports})
	case http.MethodPost:
		var report analysis.StoredReport
		if err := decodeJSONBody(req, &report); err != nil {
			http.Error(w, "invalid report payload", http.StatusBadRequest)
			return
		}
		saved, err := a.store.Save(user, report)
		if err != nil {
			if errors.Is(err, security.ErrCrossOrgAccess) {
				http.Error(w, err.Error(), http.StatusForbidden)
				return
			}
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		writeJSON(w, http.StatusCreated, saved)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (a *App) handleReportByID(w http.ResponseWriter, req *http.Request) {
	user, err := security.ExtractUserContext(req.Context(), req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/reports/")
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") {
		http.Error(w, "invalid report id", http.StatusBadRequest)
		return
	}

	switch req.Method {
	case http.MethodGet:
		r, err := a.store.Get(user, id)
		if err != nil {
			handleStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, r)
	case http.MethodDelete:
		if err := a.store.Delete(user, id); err != nil {
			handleStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func handleStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, security.ErrCrossOrgAccess):
		http.Error(w, err.Error(), http.StatusForbidden)
	case errors.Is(err, analysis.ErrNotFound):
		http.Error(w, err.Error(), http.StatusNotFound)
	default:
		http.Error(w, err.Error(), http.StatusBadRequest)
	}
}

func decodeJSONBody(req *http.Request, dst any) error {
	defer func() { _ = req.Body.Close() }()
	limited := io.LimitReader(req.Body, maxRequestBodyBytes)
	return json.NewDecoder(limited).Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
