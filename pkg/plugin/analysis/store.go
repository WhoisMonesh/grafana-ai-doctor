package analysis

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/whoismatrix/aidoctor/pkg/plugin/security"
)

var (
	ErrNotFound = errors.New("investigation report not found")
	ErrInvalid  = errors.New("invalid investigation payload")
)

// StoredReport represents an org- and user-scoped persisted diagnostic investigation.
type StoredReport struct {
	ID             string          `json:"id"`
	Title          string          `json:"title"`
	CreatedAt      string          `json:"createdAt"`
	UpdatedAt      string          `json:"updatedAt"`
	CreatedBy      string          `json:"createdBy"`
	Namespace      string          `json:"namespace"`
	OrgID          int64           `json:"orgId"`
	Kind           string          `json:"kind"`
	DashboardUID   string          `json:"dashboardUid,omitempty"`
	DashboardTitle string          `json:"dashboardTitle,omitempty"`
	PanelID        *int            `json:"panelId,omitempty"`
	PanelTitle     string          `json:"panelTitle,omitempty"`
	OverallSev     string          `json:"overallSeverity"`
	Confidence     string          `json:"confidence"`
	Payload        json.RawMessage `json:"payload"`
}

// ReportStore manages org-isolated investigation reports with configurable retention.
type ReportStore struct {
	mu            sync.RWMutex
	reports       map[string]StoredReport
	retentionDays int
	storageFile   string
}

// NewReportStore initializes an investigation store, optionally persisted to a private file.
func NewReportStore(storageFile string, retentionDays int) *ReportStore {
	if retentionDays <= 0 {
		retentionDays = 30
	}
	s := &ReportStore{
		reports:       make(map[string]StoredReport),
		retentionDays: retentionDays,
		storageFile:   storageFile,
	}
	if storageFile != "" {
		_ = s.loadFromDisk()
	}
	return s
}

// Save stores or updates a report scoped to the authenticated user's organization.
func (s *ReportStore) Save(user security.UserContext, r StoredReport) (StoredReport, error) {
	if !security.ValidateIdentifier(r.ID) || r.Title == "" || len(r.Payload) == 0 {
		return StoredReport{}, ErrInvalid
	}
	now := time.Now().UTC().Format(time.RFC3339)
	s.mu.Lock()
	defer s.mu.Unlock()

	s.evictExpiredLocked()

	if existing, ok := s.reports[r.ID]; ok {
		if existing.Namespace != user.Namespace || (!user.IsAdmin() && existing.CreatedBy != user.Login) {
			return StoredReport{}, security.ErrCrossOrgAccess
		}
		r.CreatedAt = existing.CreatedAt
		r.CreatedBy = existing.CreatedBy
	} else {
		if r.CreatedAt == "" {
			r.CreatedAt = now
		}
		r.CreatedBy = user.Login
	}
	r.Namespace = user.Namespace
	r.OrgID = user.OrgID
	r.UpdatedAt = now
	s.reports[r.ID] = r
	_ = s.persistLocked()
	return r, nil
}

// List returns all non-expired reports visible to the user within their organization.
func (s *ReportStore) List(user security.UserContext) []StoredReport {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.evictExpiredLocked()

	items := make([]StoredReport, 0)
	for _, r := range s.reports {
		if r.Namespace != user.Namespace {
			continue
		}
		// Multi-user isolation: non-admin users only see their own reports unless shared in future.
		if !user.IsAdmin() && r.CreatedBy != user.Login {
			continue
		}
		items = append(items, r)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].UpdatedAt > items[j].UpdatedAt
	})
	return items
}

// Get retrieves a specific report if accessible by the user.
func (s *ReportStore) Get(user security.UserContext, id string) (StoredReport, error) {
	if !security.ValidateIdentifier(id) {
		return StoredReport{}, ErrInvalid
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	r, ok := s.reports[id]
	if !ok {
		return StoredReport{}, ErrNotFound
	}
	if r.Namespace != user.Namespace || (!user.IsAdmin() && r.CreatedBy != user.Login) {
		return StoredReport{}, security.ErrCrossOrgAccess
	}
	return r, nil
}

// Delete removes a report if the user is the owner or an Org Admin.
func (s *ReportStore) Delete(user security.UserContext, id string) error {
	if !security.ValidateIdentifier(id) {
		return ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	r, ok := s.reports[id]
	if !ok {
		return ErrNotFound
	}
	if r.Namespace != user.Namespace || (!user.IsAdmin() && r.CreatedBy != user.Login) {
		return security.ErrCrossOrgAccess
	}
	delete(s.reports, id)
	_ = s.persistLocked()
	return nil
}

func (s *ReportStore) evictExpiredLocked() {
	cutoff := time.Now().UTC().AddDate(0, 0, -s.retentionDays)
	for id, r := range s.reports {
		ts, err := time.Parse(time.RFC3339, r.UpdatedAt)
		if err == nil && ts.Before(cutoff) {
			delete(s.reports, id)
		}
	}
}

func (s *ReportStore) persistLocked() error {
	if s.storageFile == "" {
		return nil
	}
	dir := filepath.Dir(s.storageFile)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(s.reports)
	if err != nil {
		return err
	}
	return os.WriteFile(s.storageFile, data, 0o600)
}

func (s *ReportStore) loadFromDisk() error {
	data, err := os.ReadFile(s.storageFile)
	if err != nil {
		return err
	}
	var loaded map[string]StoredReport
	if err := json.Unmarshal(data, &loaded); err != nil {
		return err
	}
	if loaded != nil {
		s.reports = loaded
	}
	return nil
}
