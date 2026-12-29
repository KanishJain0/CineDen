// CineDen companion app — M0 slice of PLAN §6.
//
// It does exactly what §6.3 lists and nothing more: report its health, report the
// chosen file's metadata, and serve byte-exact ranges of that one file to the
// site. It binds loopback only, takes the path from its own state and never from
// the request, and prints no per-request log (PLAN §6.4, RULES D1–D3). Started
// with -install it serves nothing: it installs itself into the per-user folder
// (§21.2.3, §28.108).
//
// The file is chosen by path: an argument, a file dropped onto the executable, or
// a file dragged into this window, which Windows pastes in as text. There is no
// native dialog (PLAN §6.2, §28.17).
package main

import (
	"bufio"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// appVersion is a var, not a const, so a test build can set a different
// version with -ldflags without editing source (PLAN §21.2, §28.107).
var appVersion = "0.0.0-m2"

const (
	protocol     = 1
	oneMiB       = int64(1 << 20)
	chunkBuffer  = 64 << 10
	defaultLocal = "http://localhost:5173"
)

type originList []string

func (o *originList) String() string { return strings.Join(*o, ",") }

func (o *originList) Set(value string) error {
	*o = append(*o, strings.TrimRight(strings.TrimSpace(value), "/"))
	return nil
}

type companion struct {
	file    *os.File
	size    int64
	name    string
	mime    string
	token   string
	allowed map[string]bool
	// update is the newer release tag /health reports; empty until the launch
	// check finds one, and always empty when the check is off (§21.2.6).
	update updateState
}

func main() {
	var sites originList
	flag.Var(&sites, "site", "site origin to print a pairing link for (repeatable, e.g. https://cineden.preview.example)")
	noUpdateCheck := flag.Bool("no-update-check", false, "skip the launch check for a newer companion release")
	install := flag.Bool("install", false, "copy this build to the per-user folder and exit; relaunch the args after --")
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, "usage: cineden-companion [-site URL] [file]\n"+
			"       cineden-companion -install [-- args…]\n\n"+
			"With no file, drag the movie into this window (or type its path) and press Enter.\n"+
			"Flags go before the path.\n\n")
		flag.PrintDefaults()
	}
	flag.Parse()

	// §21.2.3: the downloaded release runs in install mode, not as a server.
	if *install {
		os.Exit(runInstall(flag.Args()))
	}

	if flag.NArg() > 1 {
		flag.Usage()
		os.Exit(2)
	}

	// §28.117: a copy relaunched by the installer has no console; give it its
	// own window so its lines and new pairing links stay visible.
	ownConsoleIfDetached()

	path := chosenPath(flag.Arg(0))
	if path == "" {
		fail("no file chosen: drag a movie into this window, or pass its path as an argument")
	}

	file, err := os.Open(path)
	if err != nil {
		fail("cannot open that file: %v", err)
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		fail("cannot stat that file: %v", err)
	}
	if info.IsDir() {
		fail("that path is a directory, not a file")
	}

	tokenBytes := make([]byte, 16)
	if _, err := rand.Read(tokenBytes); err != nil {
		fail("cannot create a session token: %v", err)
	}

	origins := sites
	if len(origins) == 0 {
		origins = originList{defaultLocal}
	}

	allowed := map[string]bool{}
	for _, origin := range origins {
		allowed[origin] = true
	}

	c := &companion{
		file:    file,
		size:    info.Size(),
		name:    filepath.Base(info.Name()),
		mime:    mimeFor(info.Name()),
		token:   hex.EncodeToString(tokenBytes),
		allowed: allowed,
	}

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fail("cannot listen on loopback: %v", err)
	}
	port := listener.Addr().(*net.TCPAddr).Port

	mux := http.NewServeMux()
	mux.HandleFunc("/health", c.handleHealth)
	mux.HandleFunc("/s/", c.handleSecure)

	fmt.Printf("CineDen companion %s\n", appVersion)
	fmt.Printf("listening : http://127.0.0.1:%d (loopback only)\n", port)
	fmt.Printf("file      : %s (%s, %s)\n", c.name, humanBytes(c.size), c.mime)
	fmt.Printf("origins   : %s (any other origin, including null, is refused)\n", strings.Join(origins, ", "))

	fragment, ranges := c.pairFragment(port)
	if len(ranges) > 0 {
		fmt.Printf("ranges    : %s\n", ranges)
	}
	// PLAN §6.4: the product page reads the same `#pair=` fragment the spikes
	// do, and it is the page a host actually needs. Printing only the spike
	// links left a person assembling this URL by hand from the spike one, which
	// reads as "the companion isn't running" when the fragment is missing
	// (§28.42).
	for _, site := range origins {
		fmt.Printf("open      : %s/#%s\n", site, fragment)
		fmt.Printf("spike 1   : %s/spike1.html#%s\n", site, fragment)
		fmt.Printf("spike 2   : %s/spike2.html?role=host#%s\n", site, fragment)
	}
	fmt.Printf("viewer    : %s/spike2.html?role=viewer\n", origins[len(origins)-1])

	// §21.2.6: the check runs once, on launch only, never during a session.
	if *noUpdateCheck {
		fmt.Printf("update    : check disabled\n")
	} else {
		go c.checkUpdate()
	}

	if err := http.Serve(listener, mux); err != nil {
		fail("server stopped: %v", err)
	}
}

// chosenPath returns the file to serve, or "" if none was chosen: the argument
// when there is one, otherwise the path the user dropped into (or typed into)
// this window, which is read from stdin.
//
// A file dragged into a Windows console window arrives as pasted text, quoted when
// the path has spaces, so the picker is one read from stdin — no native dialog
// (PLAN §6.2, §28.17). Scanning rather than reading a line keeps a stray paste of
// a non-path bounded to bufio's 64 KiB token.
func chosenPath(argument string) string {
	if argument == "" {
		fmt.Fprintln(os.Stderr, "Drag the movie file into this window and press Enter, or type its path:")
		fmt.Fprint(os.Stderr, "> ")

		input := bufio.NewScanner(os.Stdin)
		if !input.Scan() {
			return ""
		}
		argument = input.Text()
	}

	argument = strings.TrimSpace(argument)
	if len(argument) >= 2 && argument[0] == '"' && argument[len(argument)-1] == '"' {
		argument = strings.TrimSpace(argument[1 : len(argument)-1])
	}
	return argument
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func humanBytes(size int64) string {
	switch {
	case size >= 1<<30:
		return fmt.Sprintf("%.2f GB", float64(size)/(1<<30))
	case size >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(size)/(1<<20))
	default:
		return fmt.Sprintf("%d bytes", size)
	}
}

func mimeFor(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mkv":
		return "video/x-matroska"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	}
	if guess := mime.TypeByExtension(filepath.Ext(name)); guess != "" {
		return guess
	}
	return "application/octet-stream"
}

// pairFragment builds `pair=PORT.TOKEN&r=…&h=…&d=…&s=…` for the URL fragment.
// The ranges carry the SHA-256 of those exact bytes read straight off disk, so
// the page can prove the loopback hop was byte-exact (RULES D8).
func (c *companion) pairFragment(port int) (string, string) {
	parts := []string{fmt.Sprintf("pair=%d.%s", port, c.token)}
	ranges, hashes := c.witnessRanges()
	if len(ranges) > 0 {
		parts = append(parts, "r="+strings.Join(ranges, ","))
		parts = append(parts, "h="+strings.Join(hashes, ","))
	}
	parts = append(parts, fmt.Sprintf("s=%d", c.size))
	return strings.Join(parts, "&"), strings.Join(ranges, ", ")
}

func (c *companion) witnessRanges() ([]string, []string) {
	specs := make([][2]int64, 0, 3)
	if c.size <= 0 {
		return nil, nil
	}
	add := func(start, length int64) {
		if start < 0 || length <= 0 || start >= c.size {
			return
		}
		end := start + length - 1
		if end >= c.size {
			end = c.size - 1
		}
		specs = append(specs, [2]int64{start, end})
	}

	add(0, oneMiB)
	if c.size >= 3*oneMiB {
		add(c.size/2, oneMiB)
		add(c.size-oneMiB, oneMiB)
	}

	ranges := make([]string, 0, len(specs))
	hashes := make([]string, 0, len(specs))
	for _, spec := range specs {
		digest, err := hashRange(c.file, spec[0], spec[1]-spec[0]+1)
		if err != nil {
			continue
		}
		ranges = append(ranges, fmt.Sprintf("%d-%d", spec[0], spec[1]))
		hashes = append(hashes, digest)
	}
	return ranges, hashes
}

func hashRange(file *os.File, start, length int64) (string, error) {
	digest := sha256.New()
	if _, err := io.Copy(digest, io.NewSectionReader(file, start, length)); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func (c *companion) originAllowed(origin string) bool {
	if origin == "" {
		return true // not a browser request
	}
	if c.allowed[origin] {
		return true
	}
	parsed, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if parsed.Scheme != "http" {
		return false
	}
	switch parsed.Hostname() {
	case "localhost", "127.0.0.1", "::1":
		return true // any loopback dev port; everything else, including "null", is refused
	}
	return false
}

func (c *companion) cors(w http.ResponseWriter, r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if !c.originAllowed(origin) {
		w.WriteHeader(http.StatusForbidden)
		return false
	}
	header := w.Header()
	header.Set("Access-Control-Allow-Origin", origin)
	header.Set("Vary", "Origin")
	header.Set("Access-Control-Allow-Headers", "range, content-type")
	header.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	header.Set("Access-Control-Expose-Headers", "content-range, content-length, accept-ranges")
	return true
}

func (c *companion) preflight(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin == "" || !c.originAllowed(origin) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	header := w.Header()
	header.Set("Access-Control-Allow-Origin", origin)
	header.Set("Vary", "Origin")
	header.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	header.Set("Access-Control-Allow-Headers", "range, content-type")
	header.Set("Access-Control-Max-Age", "600")
	if r.Header.Get("Access-Control-Request-Private-Network") == "true" {
		header.Set("Access-Control-Allow-Private-Network", "true")
	}
	w.WriteHeader(http.StatusNoContent)
}

func (c *companion) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		c.preflight(w, r)
		return
	}
	if !c.cors(w, r) {
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if update := c.update.get().tag; update != "" {
		fmt.Fprintf(w, `{"ok":true,"version":%q,"protocol":%d,"platform":%q,"update":%q}`, appVersion, protocol, runtime.GOOS+"/"+runtime.GOARCH, update)
		return
	}
	fmt.Fprintf(w, `{"ok":true,"version":%q,"protocol":%d,"platform":%q}`, appVersion, protocol, runtime.GOOS+"/"+runtime.GOARCH)
}

func (c *companion) handleSecure(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		c.preflight(w, r)
		return
	}
	if !c.cors(w, r) {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	rest := strings.TrimPrefix(r.URL.Path, "/s/")
	parts := strings.Split(rest, "/")
	if len(parts) != 2 {
		http.NotFound(w, r)
		return
	}
	if !hmac.Equal([]byte(parts[0]), []byte(c.token)) {
		w.WriteHeader(http.StatusForbidden)
		return
	}

	if parts[1] == "update" {
		c.handleUpdate(w, r)
		return
	}
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	switch parts[1] {
	case "stat":
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		fmt.Fprintf(w, `{"name":%q,"size":%d,"mime":%q}`, c.name, c.size, c.mime)
	case "file":
		c.handleFile(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (c *companion) handleFile(w http.ResponseWriter, r *http.Request) {
	header := r.Header.Get("Range")
	start, end, partial, satisfiable := parseRange(header, c.size)
	if !satisfiable {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", c.size))
		w.Header().Set("Content-Type", c.mime)
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}

	length := end - start + 1
	h := w.Header()
	h.Set("Content-Type", c.mime)
	h.Set("Accept-Ranges", "bytes")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Length", strconv.FormatInt(length, 10))
	if partial {
		h.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, c.size))
		w.WriteHeader(http.StatusPartialContent)
	} else {
		w.WriteHeader(http.StatusOK)
	}

	section := io.NewSectionReader(c.file, start, length)
	_, _ = io.CopyBuffer(w, section, make([]byte, chunkBuffer))
}

// parseRange understands the single-range forms browsers send: `bytes=a-b`,
// `bytes=a-` and `bytes=-suffix`. Anything else is answered as unsatisfiable.
func parseRange(header string, size int64) (start, end int64, partial bool, satisfiable bool) {
	header = strings.TrimSpace(header)
	if header == "" {
		return 0, size - 1, false, size > 0
	}
	if !strings.HasPrefix(header, "bytes=") {
		return 0, 0, false, false
	}
	spec := strings.TrimPrefix(header, "bytes=")
	if strings.Contains(spec, ",") {
		return 0, 0, false, false
	}
	dash := strings.Index(spec, "-")
	if dash < 0 {
		return 0, 0, false, false
	}

	startText := strings.TrimSpace(spec[:dash])
	endText := strings.TrimSpace(spec[dash+1:])

	if startText == "" {
		suffix, err := strconv.ParseInt(endText, 10, 64)
		if err != nil || suffix <= 0 {
			return 0, 0, false, false
		}
		if suffix > size {
			suffix = size
		}
		return size - suffix, size - 1, true, size > 0
	}

	var err error
	start, err = strconv.ParseInt(startText, 10, 64)
	if err != nil || start < 0 || start >= size {
		return 0, 0, false, false
	}
	if endText == "" {
		return start, size - 1, true, true
	}
	end, err = strconv.ParseInt(endText, 10, 64)
	if err != nil || end < start {
		return 0, 0, false, false
	}
	if end >= size {
		end = size - 1
	}
	return start, end, true, true
}
