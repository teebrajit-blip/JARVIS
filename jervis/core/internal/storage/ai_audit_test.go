package storage

import (
	"fmt"
	"testing"
)

func TestAIAuditLogIsLocalOrderedAndBounded(t *testing.T) {
	store := openTestStore(t)
	if err := store.RecordAIExchange("create a cube", `{"objects":[]}`, "ok", `{"actions":[]}`, ""); err != nil {
		t.Fatalf("RecordAIExchange: %v", err)
	}
	if err := store.RecordAIExchange("not json", `{"objects":[]}`, "invalid", "raw model output", "I didn't understand that."); err != nil {
		t.Fatalf("RecordAIExchange second: %v", err)
	}

	entries, err := store.RecentAILog(10)
	if err != nil {
		t.Fatalf("RecentAILog: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("entries = %d, want 2", len(entries))
	}
	if entries[0].Text != "not json" || entries[0].Status != "invalid" {
		t.Fatalf("newest entry = %+v", entries[0])
	}
	if entries[0].RawOutput != "raw model output" || entries[0].Message != "I didn't understand that." {
		t.Fatalf("raw output/message not preserved: %+v", entries[0])
	}
	if entries[0].At.IsZero() || entries[1].Text != "create a cube" || entries[1].Status != "ok" {
		t.Fatalf("entries out of order: %+v", entries)
	}

	for i := 0; i < 60; i++ {
		if err := store.RecordAIExchange(fmt.Sprintf("text %d", i), "{}", "unavailable", "", "offline"); err != nil {
			t.Fatalf("RecordAIExchange %d: %v", i, err)
		}
	}
	limited, err := store.RecentAILog(1)
	if err != nil {
		t.Fatal(err)
	}
	if len(limited) != 1 || limited[0].Text != "text 59" {
		t.Fatalf("limit 1 = %+v", limited)
	}
	capped, err := store.RecentAILog(100)
	if err != nil {
		t.Fatal(err)
	}
	if len(capped) != 50 {
		t.Fatalf("limit cap = %d, want 50", len(capped))
	}
}
