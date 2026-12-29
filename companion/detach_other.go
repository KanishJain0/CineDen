//go:build !windows

package main

import "os/exec"

// detachFromConsole and ownConsoleIfDetached are non-Windows stand-ins: the
// console-window close that ends the relaunched copy is a Windows behavior
// (§28.116, §28.117).
func detachFromConsole(*exec.Cmd) {}

func ownConsoleIfDetached() {}
