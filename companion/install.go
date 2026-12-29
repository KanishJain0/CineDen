// PLAN §21.2.3: the one-click install. A release carries the new companion as
// cineden-companion-windows-amd64.exe plus SHA256SUMS.txt (§21.2a), so the
// downloaded file is the new build itself. The running companion downloads it
// to a temp folder, checks its SHA-256 against its line in the published list,
// starts it with -install, and exits. The installer copies itself into the
// per-user folder, replaces the installed copy, and starts it again with the
// arguments the old one had. No step asks for administrator rights.
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	// installedExeName is the name of the copy in the per-user folder. The
	// release asset keeps its §21.2a name; only the installed copy is renamed.
	installedExeName = "cineden-companion.exe"
	// maxDownloadBytes bounds the download. The companion is about 10 MB
	// (§6.5); 128 MiB leaves room for growth and stops a runaway file.
	maxDownloadBytes = 128 << 20
	sumsLimitBytes   = 1 << 20
	downloadTimeout  = 2 * time.Minute
	// replaceWait is how long the installer retries while the old companion
	// closes and lets go of the installed file.
	replaceWait = 15 * time.Second
	// launchWait lets the HTTP answer reach the page before the companion exits.
	launchWait = 400 * time.Millisecond
)

// installDirFrom is the per-user install folder: %LOCALAPPDATA%\Programs\CineDen.
// A user's own AppData folder needs no administrator rights to write (§21.2.4).
func installDirFrom(localAppData string) (string, error) {
	localAppData = strings.TrimSpace(localAppData)
	if localAppData == "" {
		return "", errors.New("LOCALAPPDATA is not set: cannot choose a per-user install folder")
	}
	return filepath.Join(localAppData, "Programs", "CineDen"), nil
}

// parseSums reads SHA256SUMS.txt: one `<sha256>  <asset name>` line per binary
// (§21.2a). A `*` before the name (the binary-mode marker) is accepted. A
// malformed line is ignored, and a name listed twice maps to "" so a lookup
// for it fails instead of trusting one of two answers.
func parseSums(text string) map[string]string {
	sums := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		digest := strings.ToLower(fields[0])
		if decoded, err := hex.DecodeString(digest); err != nil || len(decoded) != sha256.Size {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name == "" {
			continue
		}
		if _, twice := sums[name]; twice {
			sums[name] = ""
			continue
		}
		sums[name] = digest
	}
	return sums
}

func fetchSums(ctx context.Context, client *http.Client, url string) (map[string]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not fetch %s: %v", sumsAssetName, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered HTTP %d", sumsAssetName, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, sumsLimitBytes+1))
	if err != nil {
		return nil, fmt.Errorf("could not read %s: %v", sumsAssetName, err)
	}
	if len(body) > sumsLimitBytes {
		return nil, fmt.Errorf("%s is larger than %d MB", sumsAssetName, sumsLimitBytes>>20)
	}
	return parseSums(string(body)), nil
}

// downloadAsset streams one asset to dest and returns its SHA-256 and size. A
// file larger than limit is refused. On any error dest is removed.
func downloadAsset(ctx context.Context, client *http.Client, url, dest string, limit int64) (string, int64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", 0, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, fmt.Errorf("download failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("download answered HTTP %d", resp.StatusCode)
	}

	file, err := os.Create(dest)
	if err != nil {
		// The message is sent to the page, so it names no local path (C9).
		return "", 0, errors.New("cannot write the download to the temp folder")
	}
	hash := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(file, hash), io.LimitReader(resp.Body, limit+1))
	closeErr := file.Close()
	if copyErr != nil {
		os.Remove(dest)
		return "", 0, fmt.Errorf("download stopped: %v", copyErr)
	}
	if closeErr != nil {
		os.Remove(dest)
		return "", 0, closeErr
	}
	if written > limit {
		os.Remove(dest)
		return "", 0, fmt.Errorf("download is larger than %d MB", limit>>20)
	}
	return hex.EncodeToString(hash.Sum(nil)), written, nil
}

// downloadVerified fetches the checksum list, downloads this machine's binary
// into dir and compares its SHA-256 with its line. It returns the path of the
// file to run. On any failure the file is removed and nothing is run.
func downloadVerified(ctx context.Context, client *http.Client, info updateInfo, dir string) (string, error) {
	sums, err := fetchSums(ctx, client, info.sumsURL)
	if err != nil {
		return "", err
	}
	want := sums[info.assetName]
	if want == "" {
		return "", fmt.Errorf("%s has no usable line for %s", sumsAssetName, info.assetName)
	}
	dest := filepath.Join(dir, info.assetName)
	got, size, err := downloadAsset(ctx, client, info.assetURL, dest, maxDownloadBytes)
	if err != nil {
		return "", err // downloadAsset has already removed dest
	}
	if size == 0 {
		os.Remove(dest)
		return "", errors.New("the download was empty")
	}
	if !hmac.Equal([]byte(got), []byte(want)) {
		os.Remove(dest)
		return "", errors.New("the download did not match its published SHA-256")
	}
	return dest, nil
}

// launchInstaller starts the downloaded file in install mode and hands it the
// arguments this companion was started with, so the new copy can serve the
// same file and site after the install (§21.2.3: "can relaunch it").
func launchInstaller(installer string, relaunchArgs []string) error {
	cmd := exec.Command(installer, append([]string{"-install", "--"}, relaunchArgs...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Start()
}

// runInstall is the -install side. It copies this build into the per-user
// folder, replacing the copy already there, and restarts it with args when the
// old companion handed some over. It returns the process exit code.
func runInstall(args []string) int {
	dir, err := installDirFrom(os.Getenv("LOCALAPPDATA"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "install   : %v\n", err)
		return 1
	}
	self, err := os.Executable()
	if err != nil {
		fmt.Fprintf(os.Stderr, "install   : cannot find this file: %v\n", err)
		return 1
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "install   : cannot create %s: %v\n", dir, err)
		return 1
	}
	target := filepath.Join(dir, installedExeName)
	if err := installBinary(self, target); err != nil {
		fmt.Fprintf(os.Stderr, "install   : %v\n", err)
		return 1
	}
	fmt.Printf("installed : %s (%s)\n", target, appVersion)

	if len(args) == 0 {
		return 0
	}
	cmd := exec.Command(target, args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	// §28.117: do not tie the new copy to the console window that started the
	// old one, so closing that window does not stop it.
	detachFromConsole(cmd)
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(os.Stderr, "install   : installed, but the new copy did not start: %v\n", err)
		return 1
	}
	fmt.Printf("restarted : %s\n", target)
	return 0
}

// installBinary copies self beside target and renames it over target. The
// rename is retried while the old companion is still closing and holding the
// installed file; Windows will not replace a running executable until it exits.
func installBinary(self, target string) error {
	if strings.EqualFold(filepath.Clean(self), filepath.Clean(target)) {
		return nil // already the installed copy
	}
	staged := target + ".new"
	src, err := os.Open(self)
	if err != nil {
		return fmt.Errorf("cannot read this file: %v", err)
	}
	defer src.Close()
	dst, err := os.Create(staged)
	if err != nil {
		return fmt.Errorf("cannot write %s: %v", staged, err)
	}
	_, copyErr := io.Copy(dst, src)
	closeErr := dst.Close()
	if copyErr != nil {
		os.Remove(staged)
		return fmt.Errorf("cannot copy to %s: %v", staged, copyErr)
	}
	if closeErr != nil {
		os.Remove(staged)
		return fmt.Errorf("cannot write %s: %v", staged, closeErr)
	}

	deadline := time.Now().Add(replaceWait)
	for {
		err = os.Rename(staged, target)
		if err == nil {
			return nil
		}
		if time.Now().After(deadline) {
			os.Remove(staged)
			return fmt.Errorf("cannot replace %s: %v", target, err)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

type updateRequest struct {
	Tag string `json:"tag"`
}

// updateCodeRunning tells the lobby that the install was refused because
// another copy of the installed companion is still running (§28.108).
const updateCodeRunning = "companion-running"

type updateAnswer struct {
	OK    bool   `json:"ok"`
	Code  string `json:"code,omitempty"`
	Error string `json:"error,omitempty"`
}

func writeUpdateJSON(w http.ResponseWriter, status int, answer updateAnswer) {
	body, _ := json.Marshal(answer)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func writeUpdateError(w http.ResponseWriter, status int, message string) {
	writeUpdateJSON(w, status, updateAnswer{Error: message})
}

// handleUpdate is POST /s/<token>/update: the lobby's "Update now" button. It
// verifies the token, checks the tag is the one /health offered, downloads the
// new build, verifies its SHA-256, starts it with -install and exits. A failed
// download or a wrong checksum answers with the reason and changes nothing.
func (c *companion) handleUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		c.preflight(w, r)
		return
	}
	if !c.cors(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	var req updateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeUpdateError(w, http.StatusBadRequest, "unreadable request")
		return
	}
	info := c.update.get()
	if info.tag == "" {
		writeUpdateError(w, http.StatusConflict, "no update is available")
		return
	}
	if req.Tag != info.tag {
		writeUpdateError(w, http.StatusConflict, "this companion offered a different update")
		return
	}
	if !c.update.beginInstall(info.tag) {
		writeUpdateError(w, http.StatusConflict, "an update is already installing")
		return
	}

	// Refuse before ending the room if the install cannot replace the file:
	// Windows will not replace an executable that another process still runs.
	installDir, err := installDirFrom(os.Getenv("LOCALAPPDATA"))
	if err != nil {
		c.update.endInstall()
		writeUpdateError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if otherInstances(filepath.Join(installDir, installedExeName)) > 0 {
		c.update.endInstall()
		writeUpdateJSON(w, http.StatusConflict, updateAnswer{
			Code:  updateCodeRunning,
			Error: "another copy of the companion is still running",
		})
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), downloadTimeout)
	defer cancel()
	dir, err := os.MkdirTemp("", "cineden-update-")
	if err != nil {
		c.update.endInstall()
		writeUpdateError(w, http.StatusInternalServerError, "cannot create a temp folder: "+err.Error())
		return
	}
	installer, err := downloadVerified(ctx, http.DefaultClient, info, dir)
	if err != nil {
		os.RemoveAll(dir)
		c.update.endInstall()
		fmt.Printf("update    : install stopped: %v\n", err)
		writeUpdateError(w, http.StatusBadGateway, err.Error())
		return
	}

	fmt.Printf("update    : downloaded %s, SHA-256 matches %s; installing %s\n", info.assetName, sumsAssetName, info.tag)
	writeUpdateJSON(w, http.StatusOK, updateAnswer{OK: true})
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
	go func() {
		time.Sleep(launchWait)
		if err := launchInstaller(installer, os.Args[1:]); err != nil {
			c.update.endInstall()
			fmt.Printf("update    : cannot start the installer: %v\n", err)
			return
		}
		removeTrayIcon()
		os.Exit(0)
	}()
}
