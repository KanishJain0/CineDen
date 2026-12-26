package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstallDirFrom(t *testing.T) {
	dir, err := installDirFrom(`C:\Users\sam\AppData\Local`)
	if err != nil || dir != filepath.Join(`C:\Users\sam\AppData\Local`, "Programs", "CineDen") {
		t.Errorf("installDirFrom = %q, %v", dir, err)
	}
	if _, err := installDirFrom("  "); err == nil {
		t.Error("installDirFrom(\"\") should fail when LOCALAPPDATA is missing")
	}
}

func TestParseSums(t *testing.T) {
	const a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	text := strings.Join([]string{
		"# comment",
		a + "  cineden-companion-windows-amd64.exe",
		b + " *other-file.zip",
		"not a line",
		strings.Repeat("z", 64) + "  bad-hex.txt",
		b + "  twice.exe",
		a + "  twice.exe",
		"",
	}, "\n")
	sums := parseSums(text)
	if got := sums["cineden-companion-windows-amd64.exe"]; got != a {
		t.Errorf("binary sum = %q", got)
	}
	if got := sums["other-file.zip"]; got != b {
		t.Errorf("binary-mode sum = %q", got)
	}
	if got, ok := sums["bad-hex.txt"]; ok {
		t.Errorf("non-hex line was accepted: %q", got)
	}
	if got, ok := sums["twice.exe"]; !ok || got != "" {
		t.Errorf("duplicate name should map to an empty sum, got %q (present %v)", got, ok)
	}
}

func TestDownloadVerified(t *testing.T) {
	payload := []byte("new companion bytes")
	digestBytes := sha256.Sum256(payload)
	digest := hex.EncodeToString(digestBytes[:])

	newServer := func(sums, body string, status int) *httptest.Server {
		mux := http.NewServeMux()
		mux.HandleFunc("/SHA256SUMS.txt", func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(sums))
		})
		mux.HandleFunc("/cineden-companion-windows-amd64.exe", func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		})
		return httptest.NewServer(mux)
	}

	t.Run("matching checksum", func(t *testing.T) {
		server := newServer(digest+"  cineden-companion-windows-amd64.exe\n", string(payload), 200)
		defer server.Close()
		dir := t.TempDir()
		info := updateInfo{
			tag:       "v0.1.0",
			assetName: "cineden-companion-windows-amd64.exe",
			assetURL:  server.URL + "/cineden-companion-windows-amd64.exe",
			sumsURL:   server.URL + "/SHA256SUMS.txt",
		}
		path, err := downloadVerified(context.Background(), server.Client(), info, dir)
		if err != nil {
			t.Fatalf("downloadVerified: %v", err)
		}
		if got, _ := os.ReadFile(path); string(got) != string(payload) {
			t.Errorf("downloaded bytes = %q", got)
		}
	})

	t.Run("wrong checksum removes the file", func(t *testing.T) {
		server := newServer(strings.Repeat("0", 64)+"  cineden-companion-windows-amd64.exe\n", string(payload), 200)
		defer server.Close()
		dir := t.TempDir()
		info := updateInfo{
			tag:       "v0.1.0",
			assetName: "cineden-companion-windows-amd64.exe",
			assetURL:  server.URL + "/cineden-companion-windows-amd64.exe",
			sumsURL:   server.URL + "/SHA256SUMS.txt",
		}
		if _, err := downloadVerified(context.Background(), server.Client(), info, dir); err == nil || !strings.Contains(err.Error(), "SHA-256") {
			t.Fatalf("err = %v; want a SHA-256 mismatch", err)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Errorf("dir is not empty after a mismatch: %v", entries)
		}
	})

	t.Run("missing checksum line", func(t *testing.T) {
		server := newServer("", string(payload), 200)
		defer server.Close()
		dir := t.TempDir()
		info := updateInfo{
			tag:       "v0.1.0",
			assetName: "cineden-companion-windows-amd64.exe",
			assetURL:  server.URL + "/cineden-companion-windows-amd64.exe",
			sumsURL:   server.URL + "/SHA256SUMS.txt",
		}
		if _, err := downloadVerified(context.Background(), server.Client(), info, dir); err == nil {
			t.Fatal("downloadVerified accepted a file with no checksum line")
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Errorf("dir is not empty: %v", entries)
		}
	})

	t.Run("download answers 404", func(t *testing.T) {
		server := newServer(digest+"  cineden-companion-windows-amd64.exe\n", "not found", 404)
		defer server.Close()
		dir := t.TempDir()
		info := updateInfo{
			tag:       "v0.1.0",
			assetName: "cineden-companion-windows-amd64.exe",
			assetURL:  server.URL + "/cineden-companion-windows-amd64.exe",
			sumsURL:   server.URL + "/SHA256SUMS.txt",
		}
		if _, err := downloadVerified(context.Background(), server.Client(), info, dir); err == nil {
			t.Fatal("downloadVerified accepted a 404")
		}
	})
}

func TestDownloadAssetLimit(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("0123456789"))
	}))
	defer server.Close()
	dest := filepath.Join(t.TempDir(), "big.bin")
	if _, _, err := downloadAsset(context.Background(), server.Client(), server.URL, dest, 4); err == nil {
		t.Fatal("downloadAsset accepted a file over its limit")
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Errorf("oversized download was left on disk: %v", err)
	}
}

func TestInstallBinary(t *testing.T) {
	dir := t.TempDir()
	self := filepath.Join(dir, "downloaded.exe")
	target := filepath.Join(dir, "installed", installedExeName)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(self, []byte("new build"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("old build"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := installBinary(self, target); err != nil {
		t.Fatalf("installBinary: %v", err)
	}
	if got, _ := os.ReadFile(target); string(got) != "new build" {
		t.Errorf("installed file = %q", got)
	}
	if _, err := os.Stat(target + ".new"); !os.IsNotExist(err) {
		t.Errorf("staged file was left behind: %v", err)
	}

	// Installing the installed copy over itself is a no-op, not an error.
	if err := installBinary(target, target); err != nil {
		t.Errorf("installBinary(target, target): %v", err)
	}
	if got, _ := os.ReadFile(target); string(got) != "new build" {
		t.Errorf("file changed after self install = %q", got)
	}
}

func TestHandleUpdateRefusals(t *testing.T) {
	newCompanion := func() *companion {
		return &companion{token: "0123456789abcdef0123456789abcdef", allowed: map[string]bool{"https://cineden.test": true}}
	}
	post := func(c *companion, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/s/"+c.token+"/update", strings.NewReader(body))
		req.Header.Set("Origin", "https://cineden.test")
		rec := httptest.NewRecorder()
		c.handleSecure(rec, req)
		return rec
	}

	c := newCompanion()
	if rec := post(c, `{"tag":"v0.0.0-m1"}`); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "no update is available") {
		t.Errorf("no update: %d %s", rec.Code, rec.Body)
	}

	c.update.set(updateInfo{tag: "v0.0.0-m1"})
	if rec := post(c, `{"tag":"v0.0.0-m0"}`); rec.Code != http.StatusConflict {
		t.Errorf("wrong tag: %d %s", rec.Code, rec.Body)
	}
	if rec := post(c, `not json`); rec.Code != http.StatusBadRequest {
		t.Errorf("bad body: %d %s", rec.Code, rec.Body)
	}

	// A second claim while an install runs is refused.
	if !c.update.beginInstall("v0.0.0-m1") {
		t.Fatal("first claim was refused")
	}
	if rec := post(c, `{"tag":"v0.0.0-m1"}`); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "already installing") {
		t.Errorf("second claim: %d %s", rec.Code, rec.Body)
	}
	c.update.endInstall()
}

func TestHandleUpdateNeedsTokenAndOrigin(t *testing.T) {
	c := &companion{token: "0123456789abcdef0123456789abcdef", allowed: map[string]bool{"https://cineden.test": true}}
	c.update.set(updateInfo{tag: "v0.0.0-m1"})

	req := httptest.NewRequest(http.MethodPost, "/s/ffffffffffffffffffffffffffffffff/update", strings.NewReader(`{"tag":"v0.0.0-m1"}`))
	req.Header.Set("Origin", "https://cineden.test")
	rec := httptest.NewRecorder()
	c.handleSecure(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("wrong token: %d", rec.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/s/"+c.token+"/update", strings.NewReader(`{"tag":"v0.0.0-m1"}`))
	req.Header.Set("Origin", "https://evil.test")
	rec = httptest.NewRecorder()
	c.handleSecure(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("wrong origin: %d", rec.Code)
	}

	req = httptest.NewRequest(http.MethodOptions, "/s/"+c.token+"/update", nil)
	req.Header.Set("Origin", "https://cineden.test")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "content-type")
	rec = httptest.NewRecorder()
	c.handleSecure(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Errorf("preflight: %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Headers"); !strings.Contains(got, "content-type") {
		t.Errorf("preflight allow-headers = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "POST") {
		t.Errorf("preflight allow-methods = %q", got)
	}
}
