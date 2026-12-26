package main

import (
	"strings"
	"testing"
)

func TestUpdateTrayText(t *testing.T) {
	tip, title, info := updateTrayText("v0.0.0-b0")
	if !strings.Contains(tip, appVersion) || !strings.Contains(tip, "v0.0.0-b0") {
		t.Errorf("tooltip = %q; want the version and the tag", tip)
	}
	if title != "CineDen update available" {
		t.Errorf("title = %q", title)
	}
	if !strings.HasPrefix(info, "v0.0.0-b0 is available. ") || !strings.Contains(info, "Update now in the lobby") {
		t.Errorf("info = %q", info)
	}
	// The tray fields hold 128, 64 and 256 UTF-16 units with a null terminator.
	if len(tip) >= 128 || len(title) >= 64 || len(info) >= 256 {
		t.Errorf("tray text is too long: %d, %d, %d", len(tip), len(title), len(info))
	}
}
