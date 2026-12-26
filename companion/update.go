// PLAN §21.2's launch check: one unauthenticated GET to the newest release,
// compared with this build's version. This file decides whether to say
// "Update available"; the one-click install lives in install.go.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// releasesLatestURL is a var, not a const, so a test build can point the
// launch check at a local release server with -ldflags (PLAN §28.108).
var releasesLatestURL = "https://api.github.com/repos/KanishJain0/CineDen/releases/latest"

const (
	releasesPageURL = "https://github.com/KanishJain0/CineDen/releases"
	sumsAssetName   = "SHA256SUMS.txt"
	updateTimeout   = 5 * time.Second
)

// updateInfo is what the install step needs from the newer release: its tag,
// this machine's asset name, and where the release holds the binary and its
// checksum list (§21.2a).
type updateInfo struct {
	tag       string
	assetName string
	assetURL  string
	sumsURL   string
}

// updateState holds what the launch check found. The check runs once, on
// launch, in its own goroutine, so the server answers before the network does.
// installing stops a second click from starting a second install.
type updateState struct {
	mu         sync.Mutex
	info       updateInfo
	installing bool
}

func (u *updateState) set(info updateInfo) {
	u.mu.Lock()
	u.info = info
	u.mu.Unlock()
}

func (u *updateState) get() updateInfo {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.info
}

// beginInstall claims the one install the app runs. It refuses when no update
// was found, when the tag is not the one offered, or when an install is
// already under way.
func (u *updateState) beginInstall(tag string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.info.tag == "" || u.info.tag != tag || u.installing {
		return false
	}
	u.installing = true
	return true
}

// endInstall lets a failed install be tried again. A successful one ends the
// process, so nothing calls this.
func (u *updateState) endInstall() {
	u.mu.Lock()
	u.installing = false
	u.mu.Unlock()
}

type releaseAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

type release struct {
	TagName string         `json:"tag_name"`
	Assets  []releaseAsset `json:"assets"`
}

type semver struct {
	major, minor, patch int
	suffix              string
}

// parseSemver reads `v<major>.<minor>.<patch>[-suffix]`, the form §21.2a fixes
// for a release tag and for the version the app reports. A leading `v` is
// optional so this build's own string and a tag compare with one function.
func parseSemver(raw string) (semver, bool) {
	s := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	// `+build` metadata is ignored, not read as a prerelease suffix.
	if i := strings.IndexByte(s, '+'); i >= 0 {
		s = s[:i]
	}
	core, suffix := s, ""
	if i := strings.IndexByte(s, '-'); i >= 0 {
		if i == len(s)-1 {
			return semver{}, false // a trailing `-` with no suffix
		}
		core, suffix = s[:i], s[i+1:]
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return semver{}, false
	}
	numbers := [3]int{}
	for i, part := range parts {
		if part == "" {
			return semver{}, false
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return semver{}, false
			}
		}
		n, err := strconv.Atoi(part)
		if err != nil {
			return semver{}, false
		}
		numbers[i] = n
	}
	return semver{major: numbers[0], minor: numbers[1], patch: numbers[2], suffix: suffix}, true
}

// newerThan orders by the three numbers, then by the suffix: no suffix is a
// release and beats any suffix, and two suffixes compare by their text and by a
// number at the end. That is enough for `-m0`, `-m9`, `-m10` and `-rc1`; a full
// SemVer precedence table is not built because nothing in the plan needs it.
func (v semver) newerThan(other semver) bool {
	if v.major != other.major {
		return v.major > other.major
	}
	if v.minor != other.minor {
		return v.minor > other.minor
	}
	if v.patch != other.patch {
		return v.patch > other.patch
	}
	if v.suffix == other.suffix {
		return false
	}
	if v.suffix == "" {
		return true
	}
	if other.suffix == "" {
		return false
	}
	return suffixNewer(v.suffix, other.suffix)
}

// suffixNewer compares two suffixes by their text, and by the digits at the end
// as a number, so `-m10` is newer than `-m9` (§28.107).
func suffixNewer(a, b string) bool {
	aText, aNum := splitSuffix(a)
	bText, bNum := splitSuffix(b)
	if aText != bText {
		return aText > bText
	}
	return aNum > bNum
}

func splitSuffix(s string) (string, int) {
	i := len(s)
	for i > 0 && s[i-1] >= '0' && s[i-1] <= '9' {
		i--
	}
	n, err := strconv.Atoi(s[i:])
	if err != nil {
		return s, 0
	}
	return s[:i], n
}

// companionAssetName is the release asset for this machine (§21.2a).
func companionAssetName(goos, goarch string) string {
	name := "cineden-companion-" + goos + "-" + goarch
	if goos == "windows" {
		name += ".exe"
	}
	return name
}

// latestNewer returns the newer release and an empty note, or an empty update
// and the line to print. A release that is newer but missing the binary,
// SHA256SUMS.txt or a download link for either counts as no update (§21.2a);
// nothing is executed here.
func latestNewer(ctx context.Context, client *http.Client, url, current, goos, goarch string) (updateInfo, string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return updateInfo{}, "check failed: " + err.Error()
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil {
		return updateInfo{}, "check failed: " + err.Error()
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return updateInfo{}, fmt.Sprintf("no update shown: releases/latest answered HTTP %d", resp.StatusCode)
	}

	var latest release
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&latest); err != nil {
		return updateInfo{}, "no update shown: unreadable release answer"
	}

	mine, ok := parseSemver(current)
	if !ok {
		return updateInfo{}, fmt.Sprintf("no update shown: this build's version %q is unreadable", current)
	}
	theirs, ok := parseSemver(latest.TagName)
	if !ok {
		return updateInfo{}, fmt.Sprintf("no update shown: release tag %q is unreadable", latest.TagName)
	}
	if !theirs.newerThan(mine) {
		return updateInfo{}, fmt.Sprintf("up to date (%s)", current)
	}

	want := companionAssetName(goos, goarch)
	var binary, sums *releaseAsset
	for i := range latest.Assets {
		switch latest.Assets[i].Name {
		case want:
			binary = &latest.Assets[i]
		case sumsAssetName:
			sums = &latest.Assets[i]
		}
	}
	if binary == nil || sums == nil || binary.BrowserDownloadURL == "" || sums.BrowserDownloadURL == "" {
		return updateInfo{}, fmt.Sprintf("no update shown: %s is missing %s or %s", latest.TagName, want, sumsAssetName)
	}
	return updateInfo{
		tag:       latest.TagName,
		assetName: want,
		assetURL:  binary.BrowserDownloadURL,
		sumsURL:   sums.BrowserDownloadURL,
	}, ""
}

// checkUpdate runs the launch check once and prints its lines. If a newer release
// exists it also raises the tray notification (§21.2.2). It never stops the
// app: a failed check is logged and the companion serves the file as usual.
func (c *companion) checkUpdate() {
	ctx, cancel := context.WithTimeout(context.Background(), updateTimeout)
	defer cancel()
	info, note := latestNewer(ctx, http.DefaultClient, releasesLatestURL, appVersion, runtime.GOOS, runtime.GOARCH)
	if info.tag == "" {
		fmt.Printf("update    : %s\n", note)
		return
	}
	c.update.set(info)
	fmt.Printf("update    : %s is available — choose Update now in the site's lobby\n", info.tag)
	fmt.Printf("          : %s\n", releasesPageURL)
	notifyUpdate(info.tag)
}
