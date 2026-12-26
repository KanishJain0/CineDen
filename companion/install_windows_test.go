//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	// The helper mode runs this test binary as a copy of the installed
	// companion, so TestOtherInstances can count a real second process.
	if os.Getenv("CINEDEN_INSTALL_TEST_HELPER") == "sleep" {
		time.Sleep(20 * time.Second)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestOtherInstances(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "cineden-companion.exe")
	data, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, data, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := otherInstances(target); got != 0 {
		t.Fatalf("before: otherInstances = %d; want 0", got)
	}

	helper := exec.Command(target)
	helper.Env = append(os.Environ(), "CINEDEN_INSTALL_TEST_HELPER=sleep")
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = helper.Process.Kill()
		_ = helper.Wait()
	}()

	deadline := time.Now().Add(5 * time.Second)
	for otherInstances(target) == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if got := otherInstances(target); got != 1 {
		t.Fatalf("with one helper running: otherInstances = %d; want 1", got)
	}
	if got := otherInstances(filepath.Join(filepath.Dir(target), "nope.exe")); got != 0 {
		t.Errorf("a file nothing runs: otherInstances = %d; want 0", got)
	}
	// The same count with a different letter case, as Windows paths compare.
	if got := otherInstances(filepath.Join(filepath.Dir(target), "CINEDEN-COMPANION.EXE")); got != 1 {
		t.Errorf("upper-case path: otherInstances = %d; want 1", got)
	}

	// Once the helper is gone, the count is zero again.
	if err := helper.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = helper.Wait()
	deadline = time.Now().Add(5 * time.Second)
	for otherInstances(target) > 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if got := otherInstances(target); got != 0 {
		t.Errorf("after the helper exits: otherInstances = %d; want 0", got)
	}
}
