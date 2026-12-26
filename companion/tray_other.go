//go:build !windows

package main

// notifyUpdate is the non-Windows stand-in: the companion and its tray are a
// Windows build (§26.3).
func notifyUpdate(string) {}
