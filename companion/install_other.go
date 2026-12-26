//go:build !windows

package main

// otherInstances is the non-Windows stand-in: the per-user install and its
// locked-file check are a Windows path (§21.2.3, §28.108).
func otherInstances(string) int {
	return 0
}
