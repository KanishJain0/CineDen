//go:build windows

// PLAN §21.2.2 / §6.1: a tray notification when the launch check finds a newer
// release. The companion has no window of its own; this uses one hidden window
// that owns a tray icon and its notification balloon, kept until the app exits.
// Go's standard syscall package only (RULES D12).
package main

import (
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"
)

const (
	nimAdd    = 0x0
	nimDelete = 0x2

	nifIcon = 0x2
	nifTip  = 0x4
	nifInfo = 0x10

	niifInfo = 0x1

	trayIconID      = 1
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

	// trayShown is the window that owns the tray icon, 0 until the shell
	// accepts it; removeTrayIcon reads it from another goroutine.
	trayShown atomic.Uintptr
)

// notifyIconData is NOTIFYICONDATAW (Vista and later). Go's own field
// alignment matches the C struct on 32-bit and 64-bit Windows. Fields that
// this file leaves at zero (CallbackMsg, State, StateMask, Guid, BalloonIcon)
// are part of that layout.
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
		ready := make(chan struct{})
		go func() {
			runtime.LockOSThread()
			trayHWND, trayWindowErr = createTrayWindow()
			close(ready)
			if trayWindowErr == nil {
				trayPump()
			}
		}()
		<-ready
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

// trayPump dispatches the hidden window's messages until WM_QUIT or an error.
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

// putUTF16 copies s into a fixed-size UTF-16 buffer, always null-terminated. A
// cut at the end of the buffer never splits a surrogate pair.
func putUTF16(dst []uint16, s string) {
	if len(dst) == 0 {
		return
	}
	u, err := syscall.UTF16FromString(s)
	if err != nil || len(u) == 0 {
		dst[0] = 0
		return
	}
	n := len(u) - 1 // without its terminating null
	if n > len(dst)-1 {
		n = len(dst) - 1
		if n > 0 && u[n-1] >= 0xd800 && u[n-1] <= 0xdbff {
			n--
		}
	}
	copy(dst[:n], u[:n])
	dst[n] = 0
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
	data.ID = trayIconID
	data.Icon, _, _ = procLoadIconW.Call(0, iconApplication)
	// One NIM_ADD with NIF_INFO both adds the icon and shows the balloon; the
	// shell documentation allows NIM_ADD for the balloon.
	data.Flags = nifIcon | nifTip | nifInfo
	data.TimeoutVersion = balloonTimeout
	data.InfoFlags = niifInfo
	putUTF16(data.Tip[:], tip)
	putUTF16(data.InfoTitle[:], title)
	putUTF16(data.Info[:], info)

	shown, _, _ := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&data)))
	if shown == 0 {
		fmt.Printf("tray      : no notification shown: the shell refused the tray icon\n")
		return
	}
	trayShown.Store(hwnd)
	fmt.Printf("tray      : notification shown for %s\n", tag)
}

// removeTrayIcon removes the icon before a deliberate exit (the update install),
// so the shell does not keep a ghost icon. It does nothing if no icon was shown.
func removeTrayIcon() {
	hwnd := trayShown.Load()
	if hwnd == 0 {
		return
	}
	var data notifyIconData
	data.Size = uint32(unsafe.Sizeof(data))
	data.Window = hwnd
	data.ID = trayIconID
	procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&data)))
}
