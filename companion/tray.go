// PLAN §21.2.2 / §6.1: the wording of the tray notification for a newer
// release. The Win32 calls live in tray_windows.go.
package main

// updateTrayText is the tooltip, title and body of the tray notification for a
// newer release.
func updateTrayText(tag string) (tip, title, info string) {
	return "CineDen companion " + appVersion + " - update " + tag + " available",
		"CineDen update available",
		tag + " is available. Choose Update now in the lobby, or get it from the releases page."
}
