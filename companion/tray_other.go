//go:build !windows

package main

// notifyUpdate and removeTrayIcon are the non-Windows stand-ins: the companion
// and its tray are a Windows build (§26.3).
func notifyUpdate(string) {}

func removeTrayIcon() {}
