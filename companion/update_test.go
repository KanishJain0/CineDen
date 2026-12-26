package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseSemver(t *testing.T) {
	cases := []struct {
		in   string
		want semver
		ok   bool
	}{
		{"0.0.0-m0", semver{0, 0, 0, "m0"}, true},
		{"v1.2.3", semver{1, 2, 3, ""}, true},
		{"v0.10.0-rc1", semver{0, 10, 0, "rc1"}, true},
		{"v0.0.0-m0+sha", semver{0, 0, 0, "m0"}, true},
		{"v1.2.3+sha", semver{1, 2, 3, ""}, true},
		{"0.0.0-m10", semver{0, 0, 0, "m10"}, true},
		{"v1.2.3-", semver{}, false},
		{"1.2", semver{}, false},
		{"v1.2.x", semver{}, false},
		{"", semver{}, false},
		{"nightly", semver{}, false},
	}
	for _, c := range cases {
		got, ok := parseSemver(c.in)
		if ok != c.ok || got != c.want {
			t.Errorf("parseSemver(%q) = %+v, %v; want %+v, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestNewerThan(t *testing.T) {
	must := func(s string) semver {
		v, ok := parseSemver(s)
		if !ok {
			t.Fatalf("parseSemver(%q) failed", s)
		}
		return v
	}
	cases := []struct {
		a, b string
		want bool
	}{
		{"0.0.1", "0.0.0-m0", true},
		{"0.1.0", "0.0.9", true},
		{"1.0.0", "0.99.99", true},
		{"0.0.0-m1", "0.0.0-m0", true},
		{"0.0.0-m10", "0.0.0-m9", true},
		{"0.0.0-m9", "0.0.0-m10", false},
		{"0.0.0-rc2", "0.0.0-rc1", true},
		{"0.0.0-b1", "0.0.0-a9", true},
		{"0.0.0", "0.0.0-m1", true},
		{"0.0.0-m0", "0.0.0", false},
		{"0.0.0-m0", "0.0.0-m0", false},
		{"0.0.0", "0.0.0", false},
	}
	for _, c := range cases {
		if got := must(c.a).newerThan(must(c.b)); got != c.want {
			t.Errorf("%s newerThan %s = %v; want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestCompanionAssetName(t *testing.T) {
	if got := companionAssetName("windows", "amd64"); got != "cineden-companion-windows-amd64.exe" {
		t.Errorf("windows asset = %q", got)
	}
	if got := companionAssetName("darwin", "arm64"); got != "cineden-companion-darwin-arm64" {
		t.Errorf("darwin asset = %q", got)
	}
}

func TestLatestNewer(t *testing.T) {
	const withAssets = `{"tag_name":"v0.0.0-m0","assets":[{"name":"cineden-companion-windows-amd64.exe","browser_download_url":"https://example.test/exe"},{"name":"SHA256SUMS.txt","browser_download_url":"https://example.test/sums"}]}`
	cases := []struct {
		name     string
		status   int
		body     string
		current  string
		wantInfo updateInfo
		wantLog  string
	}{
		{"newer with both assets", 200, withAssets, "0.0.0-a0", updateInfo{"v0.0.0-m0", "cineden-companion-windows-amd64.exe", "https://example.test/exe", "https://example.test/sums"}, ""},
		{"same version", 200, withAssets, "0.0.0-m0", updateInfo{}, "up to date (0.0.0-m0)"},
		{"older release", 200, `{"tag_name":"v0.0.0-m0","assets":[]}`, "0.1.0", updateInfo{}, "up to date (0.1.0)"},
		{"missing sums", 200, `{"tag_name":"v0.1.0","assets":[{"name":"cineden-companion-windows-amd64.exe","browser_download_url":"https://example.test/exe"}]}`, "0.0.0-m0", updateInfo{}, "no update shown: v0.1.0 is missing cineden-companion-windows-amd64.exe or SHA256SUMS.txt"},
		{"missing binary", 200, `{"tag_name":"v0.1.0","assets":[{"name":"SHA256SUMS.txt","browser_download_url":"https://example.test/sums"}]}`, "0.0.0-m0", updateInfo{}, "no update shown: v0.1.0 is missing cineden-companion-windows-amd64.exe or SHA256SUMS.txt"},
		{"missing download link", 200, `{"tag_name":"v0.1.0","assets":[{"name":"cineden-companion-windows-amd64.exe"},{"name":"SHA256SUMS.txt","browser_download_url":"https://example.test/sums"}]}`, "0.0.0-m0", updateInfo{}, "no update shown: v0.1.0 is missing cineden-companion-windows-amd64.exe or SHA256SUMS.txt"},
		{"not found", 404, `{}`, "0.0.0-m0", updateInfo{}, "no update shown: releases/latest answered HTTP 404"},
		{"unreadable tag", 200, `{"tag_name":"nightly","assets":[{"name":"cineden-companion-windows-amd64.exe","browser_download_url":"https://example.test/exe"},{"name":"SHA256SUMS.txt","browser_download_url":"https://example.test/sums"}]}`, "0.0.0-m0", updateInfo{}, `no update shown: release tag "nightly" is unreadable`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(c.status)
				_, _ = w.Write([]byte(c.body))
			}))
			defer server.Close()

			info, note := latestNewer(context.Background(), server.Client(), server.URL, c.current, "windows", "amd64")
			if info != c.wantInfo || note != c.wantLog {
				t.Errorf("latestNewer() = %+v, %q; want %+v, %q", info, note, c.wantInfo, c.wantLog)
			}
		})
	}
}

func TestLatestNewerNetworkFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	url := server.URL
	server.Close()

	info, note := latestNewer(context.Background(), http.DefaultClient, url, "0.0.0-m0", "windows", "amd64")
	if info.tag != "" {
		t.Errorf("tag = %q; want empty", info.tag)
	}
	if note == "" || note[:12] != "check failed" {
		t.Errorf("note = %q; want a check-failed line", note)
	}
}

func TestUpdateState(t *testing.T) {
	var state updateState
	if got := state.get(); got.tag != "" {
		t.Errorf("empty state = %+v", got)
	}
	state.set(updateInfo{tag: "v0.1.0"})
	if got := state.get(); got.tag != "v0.1.0" {
		t.Errorf("state = %+v", got)
	}
	if state.beginInstall("v0.2.0") {
		t.Error("beginInstall accepted a tag that was not offered")
	}
	if !state.beginInstall("v0.1.0") {
		t.Fatal("first beginInstall refused")
	}
	if state.beginInstall("v0.1.0") {
		t.Error("second beginInstall accepted while one was running")
	}
	state.endInstall()
	if !state.beginInstall("v0.1.0") {
		t.Error("beginInstall refused after endInstall")
	}
}
