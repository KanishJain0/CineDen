//go:build windows

package main

import (
	"strings"
	"testing"
)

func TestPutUTF16(t *testing.T) {
	full := "CineDen update available"
	short := strings.Repeat("x", 70)
	var buf [64]uint16
	putUTF16(buf[:], full)
	if got := utf16Text(buf[:]); got != full {
		t.Errorf("plain = %q; want %q", got, full)
	}
	putUTF16(buf[:], short)
	if buf[len(buf)-1] != 0 {
		t.Errorf("truncated text is not null-terminated")
	}
	if got := utf16Text(buf[:]); got != short[:len(buf)-1] {
		t.Errorf("truncated = %q; want %q", got, short[:len(buf)-1])
	}
}

func utf16Text(u []uint16) string {
	var b strings.Builder
	for _, c := range u {
		if c == 0 {
			break
		}
		b.WriteRune(rune(c))
	}
	return b.String()
}
