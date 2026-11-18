package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRuntimeReceiptCleanupPreservesReplacement(t *testing.T) {
	file := filepath.Join(t.TempDir(), "runtime.json")
	first, second := []byte(`{"pid":1,"adminToken":"old"}`), []byte(`{"pid":2,"adminToken":"replacement"}`)
	if err := os.WriteFile(file, second, 0600); err != nil {
		t.Fatal(err)
	}
	removeOwnedRuntimeReceipt(file, first)
	if current, err := os.ReadFile(file); err != nil || string(current) != string(second) {
		t.Fatal("previous process removed the replacement's private receipt")
	}
	removeOwnedRuntimeReceipt(file, second)
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("terminated service left its private authorization receipt behind")
	}
}
