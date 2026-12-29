//go:build windows

// PLAN §28.117: the copy that the installer starts after an update must not
// stay attached to the console window that started the old copy. Windows ends
// every process attached to a console when that window closes, so the
// relaunched companion stopped serving (§28.116). DETACHED_PROCESS starts it
// without a console, so closing the old window cannot end it; ownConsole then
// gives it a fresh console window for its lines and the new pairing links.
package main

import (
	"os"
	"os/exec"
	"syscall"
)

const detachedProcess = 0x00000008

var (
	detachKernel32       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleWindow = detachKernel32.NewProc("GetConsoleWindow")
	procAllocConsole     = detachKernel32.NewProc("AllocConsole")
)

func detachFromConsole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: detachedProcess}
}

// ownConsoleIfDetached opens a new console window when this process has none,
// and points its standard streams at it. A companion started the normal way
// already has the window it was started in and keeps it.
func ownConsoleIfDetached() {
	hwnd, _, _ := procGetConsoleWindow.Call()
	if hwnd != 0 {
		return
	}
	if ok, _, _ := procAllocConsole.Call(); ok == 0 {
		return
	}
	if out, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
		os.Stdout, os.Stderr = out, out
	}
	if in, err := os.OpenFile("CONIN$", os.O_RDWR, 0); err == nil {
		os.Stdin = in
	}
}
