//go:build windows

// PLAN §21.2.2 / §6.1: a tray notification when the launch check finds a newer
// release. The companion has no window of its own; this uses one hidden window
// that owns a tray icon and its notification balloon, kept until the app
// exits. Go's standard syscall package only (RULES D12).
package main

import (
	"fmt"
	"runtime"
	"sync"
	"syscall"
	"unsafe"
)

const (
	nimAdd    = 0x0
	nimModify = 0x1

	nifIcon = 0x2
	nifTip  = 0x4
	nifInfo = 0x10

	iconApplication = 32512
	balloonTimeout  = 15000 // ms; the union field is uTimeout before NIM_SETVERSION
)

var (
	trayUser32  = syscall.NewLazyDLL("user32.dll")
	trayShell32 = syscall.NewLazyDLL("shell32.dll")

	procCreateWindowExW  = trayUser32.NewProc("CreateWindowExW")
	procLoadIconW        = trayUser32.NewProc("LoadIconW")
	procGetMessageW      = trayUser32.NewProc("GetMessageW")
	procTranslateMessage = trayUser32.NewProc("TranslateMessage")
	procDispatchMessageW = trayUser32.NewProc("DispatchMessageW")
	procShellNotifyIconW = trayShell32.NewProc("Shell_NotifyIconW")

	trayOnce      sync.Once
	trayHWND      uintptr
	trayWindowErr error
)

// notifyIconData is NOTIFYICONDATAW (Vista and later). Go's own field
// alignment matches the C struct on 32-bit and 64-bit Windows.
type notifyIconData struct {
	Size           uint32
	Window         uintptr
	ID             uint32
	Flags          uint32
	CallbackMsg    uint32
	Icon           uintptr
	Tip            [128]uint16
	State          uint32
	StateMask      uint32
	Info           [256]uint16
	TimeoutVersion uint32
	InfoTitle      [64]uint16
	InfoFlags      uint32
	Guid           [16]byte
	BalloonIcon    uintptr
}

// winMsg is MSG for the tray window's message pump.
type winMsg struct {
	Window  uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	X, Y    int32
}

// trayWindow creates the hidden window that owns the tray icon once, and pumps
// its messages so the shell never waits on it. A Win32 window belongs to the
// thread that created it, so creation and the pump run on one goroutine locked
// to its OS thread. The thread stays locked until the app exits.
func trayWindow() (uintptr, error) {
	trayOnce.Do(func() {
		ready := make(chan struct {
			hwnd uintptr
			err  error
		}, 1)
		go func() {
			runtime.LockOSThread()
			hwnd, err := createTrayWindow()
			ready <- struct {
				hwnd uintptr
				err  error
			}{hwnd, err}
			if err != nil {
				return
			}
			trayPump()
		}()
		r := <-ready
		trayHWND, trayWindowErr = r.hwnd, r.err
	})
	return trayHWND, trayWindowErr
}

func createTrayWindow() (uintptr, error) {
	className, _ := syscall.UTF16PtrFromString("STATIC")
	title, _ := syscall.UTF16PtrFromString("CineDen companion")
	hwnd, _, callErr := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(title)),
		0, 0, 0, 0, 0,
		0, 0, 0, 0,
	)
	if hwnd == 0 {
		return 0, fmt.Errorf("hidden window refused (%v)", callErr)
	}
	return hwnd, nil
}

func trayPump() {
	var msg winMsg
	for {
		got, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(got) <= 0 {
			return
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}
}

// putUTF16 copies s into a fixed-size UTF-16 buffer, always null-terminated.
func putUTF16(dst []uint16, s string) {
	if len(dst) == 0 {
		return
	}
	u, _ := syscall.UTF16FromString(s)
	if len(u) > len(dst) {
		u = u[:len(dst)]
	}
	copy(dst, u)
	dst[len(dst)-1] = 0
}

// notifyUpdate shows the tray icon with its tooltip and the notification
// balloon for tag. A refusal is logged and changes nothing else: the console
// line and the lobby line still tell the same thing.
func notifyUpdate(tag string) {
	hwnd, err := trayWindow()
	if err != nil {
		fmt.Printf("tray      : no notification shown: %v\n", err)
		return
	}

	tip, title, info := updateTrayText(tag)
	var data notifyIconData
	data.Size = uint32(unsafe.Sizeof(data))
	data.Window = hwnd
	data.ID = 1
	data.Icon, _, _ = procLoadIconW.Call(0, iconApplication)
	data.TimeoutVersion = balloonTimeout
	data.InfoFlags = 0x1 // NIIF_INFO
	putUTF16(data.Tip[:], tip)
	putUTF16(data.InfoTitle[:], title)
	putUTF16(data.Info[:], info)

	data.Flags = nifIcon | nifTip
	added, _, addErr := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&data)))
	if added == 0 {
		fmt.Printf("tray      : no notification shown: tray icon refused (%v)\n", addErr)
		return
	}
	data.Flags = nifInfo
	shown, _, showErr := procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&data)))
	if shown == 0 {
		fmt.Printf("tray      : tray icon shown, notification refused (%v)\n", showErr)
		return
	}
	fmt.Printf("tray      : notification shown for %s\n", tag)
}
