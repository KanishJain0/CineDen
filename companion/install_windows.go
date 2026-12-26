//go:build windows

// PLAN §28.108: the one-click install must not end the room when it cannot
// replace the installed file. Windows will not replace an executable while any
// process runs it, so the companion counts the other processes running the
// installed copy before it answers the lobby.
package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const processQueryLimitedInformation = 0x1000

var (
	modKernel32               = syscall.NewLazyDLL("kernel32.dll")
	procQueryFullProcessImage = modKernel32.NewProc("QueryFullProcessImageNameW")
)

// otherInstances counts the running processes, other than this one, whose
// executable is the file at target. A failed lookup returns 0: the installer
// still retries the replace and reports its own error.
func otherInstances(target string) int {
	target = filepath.Clean(target)
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0
	}
	defer syscall.CloseHandle(snapshot)

	self := os.Getpid()
	count := 0
	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		pid := int(entry.ProcessID)
		if pid == 0 || pid == self {
			continue
		}
		path := processImagePath(uint32(pid))
		if path != "" && strings.EqualFold(filepath.Clean(path), target) {
			count++
		}
	}
	return count
}

// processImagePath is the full path of a running process, or "" when the
// process cannot be queried (it ended, or it belongs to another user).
func processImagePath(pid uint32) string {
	handle, err := syscall.OpenProcess(processQueryLimitedInformation, false, pid)
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(handle)

	buffer := make([]uint16, 1024)
	size := uint32(len(buffer))
	ok, _, _ := procQueryFullProcessImage.Call(
		uintptr(handle),
		0,
		uintptr(unsafe.Pointer(&buffer[0])),
		uintptr(unsafe.Pointer(&size)),
	)
	path := ""
	if ok != 0 && size > 0 && int(size) <= len(buffer) {
		path = syscall.UTF16ToString(buffer[:size])
	}
	return path
}
