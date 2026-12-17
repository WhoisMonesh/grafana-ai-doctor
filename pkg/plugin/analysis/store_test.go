package analysis

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/whoismatrix/aidoctor/pkg/plugin/security"
)

func TestReportStoreRetentionAndIsolation(t *testing.T) {
	storeFile := filepath.Join(t.TempDir(), "reports.json")
	store := NewReportStore(storeFile, 7)

	alice := security.UserContext{Login: "alice", Role: "Editor", Namespace: "org-1", OrgID: 1}
	bob := security.UserContext{Login: "bob", Role: "Viewer", Namespace: "org-1", OrgID: 1}
	otherOrgAdmin := security.UserContext{Login: "root", Role: "Admin", Namespace: "org-2", OrgID: 2}

	_, err := store.Save(alice, StoredReport{
		ID:         "rep-1",
		Title:      "API Latency",
		Kind:       "rca",
		OverallSev: "high",
		Confidence: "high",
		Payload:    json.RawMessage(`{"ok":true}`),
	})
	if err != nil {
		t.Fatalf("Save failed: %s", err)
	}

	// Inject an expired report directly to verify retention eviction
	store.mu.Lock()
	store.reports["rep-old"] = StoredReport{
		ID:         "rep-old",
		Title:      "Expired",
		CreatedBy:  "alice",
		Namespace:  "org-1",
		OrgID:      1,
		UpdatedAt:  time.Now().UTC().AddDate(0, 0, -30).Format(time.RFC3339),
		Payload:    json.RawMessage(`{"old":true}`),
	}
	store.mu.Unlock()

	aliceReports := store.List(alice)
	if len(aliceReports) != 1 || aliceReports[0].ID != "rep-1" {
		t.Fatalf("expected only non-expired rep-1 for alice, got %+v", aliceReports)
	}

	if got := store.List(bob); len(got) != 0 {
		t.Fatalf("expected multi-user isolation for bob, got %d reports", len(got))
	}
	if got := store.List(otherOrgAdmin); len(got) != 0 {
		t.Fatalf("expected org isolation for org 2, got %d reports", len(got))
	}
}
