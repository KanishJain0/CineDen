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

func TestPutUTF16KeepsSurrogatePairs(t *testing.T) {
	// "ab😀" is 2 + 2 UTF-16 units; a 4-unit buffer holds 3 units and must cut
	// before the pair, not between its halves.
	var buf [4]uint16
	putUTF16(buf[:], "ab\U0001F600")
	if got := utf16Text(buf[:]); got != "ab" {
		t.Errorf("cut = %q; want %q", got, "ab")
	}
	if buf[3] != 0 {
		t.Errorf("buffer is not null-terminated")
	}
}

func TestPutUTF16EmptyAndNUL(t *testing.T) {
	var buf [8]uint16
	putUTF16(buf[:], "")
	if buf[0] != 0 {
		t.Errorf("empty string: buf[0] = %#x; want 0", buf[0])
	}
	putUTF16(buf[:], "a\x00b")
	if buf[0] != 0 {
		t.Errorf("string with NUL: buf[0] = %#x; want 0", buf[0])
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
