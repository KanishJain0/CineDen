// PLAN §21.2's launch check: one unauthenticated GET to the newest release,
// compared with this build's version. Nothing is downloaded or run: the install
// step waits for the installer (§21.2.3), so this file only decides whether to
// say "Update available" and where to point a person who wants it.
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

const (
	releasesLatestURL = "https://api.github.com/repos/KanishJain0/CineDen/releases/latest"
	releasesPageURL   = "https://github.com/KanishJain0/CineDen/releases"
	sumsAssetName     = "SHA256SUMS.txt"
	updateTimeout     = 5 * time.Second
)

// updateState holds the tag /health reports. The check runs once, on launch, in
// its own goroutine, so the server answers before the network does.
type updateState struct {
	mu  sync.Mutex
	tag string
}

func (u *updateState) set(tag string) {
	u.mu.Lock()
	u.tag = tag
	u.mu.Unlock()
}

func (u *updateState) get() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.tag
}

type releaseAsset struct {
	Name string `json:"name"`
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

// latestNewer returns the newer release's tag and an empty note, or an empty tag
// and the line to print. A release that is newer but missing the binary or
// SHA256SUMS.txt counts as no update (§21.2a); nothing is executed.
func latestNewer(ctx context.Context, client *http.Client, url, current, goos, goarch string) (string, string) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", "check failed: " + err.Error()
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil {
		return "", "check failed: " + err.Error()
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Sprintf("no update shown: releases/latest answered HTTP %d", resp.StatusCode)
	}

	var latest release
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&latest); err != nil {
		return "", "no update shown: unreadable release answer"
	}

	mine, ok := parseSemver(current)
	if !ok {
		return "", fmt.Sprintf("no update shown: this build's version %q is unreadable", current)
	}
	theirs, ok := parseSemver(latest.TagName)
	if !ok {
		return "", fmt.Sprintf("no update shown: release tag %q is unreadable", latest.TagName)
	}
	if !theirs.newerThan(mine) {
		return "", fmt.Sprintf("up to date (%s)", current)
	}

	want := companionAssetName(goos, goarch)
	var haveBinary, haveSums bool
	for _, asset := range latest.Assets {
		switch asset.Name {
		case want:
			haveBinary = true
		case sumsAssetName:
			haveSums = true
		}
	}
	if !haveBinary || !haveSums {
		return "", fmt.Sprintf("no update shown: %s is missing %s or %s", latest.TagName, want, sumsAssetName)
	}
	return latest.TagName, ""
}

// checkUpdate runs the launch check once and prints its one line. It never stops
// the app: a failed check is logged and the companion serves the file as usual.
func (c *companion) checkUpdate() {
	ctx, cancel := context.WithTimeout(context.Background(), updateTimeout)
	defer cancel()
	tag, note := latestNewer(ctx, http.DefaultClient, releasesLatestURL, appVersion, runtime.GOOS, runtime.GOARCH)
	if tag == "" {
		fmt.Printf("update    : %s\n", note)
		return
	}
	c.update.set(tag)
	fmt.Printf("update    : %s is available — the install step is off until the installer exists\n", tag)
	fmt.Printf("          : %s\n", releasesPageURL)
}
