//go:build !windows

package main

import (
	"syscall"

	"golang.org/x/sys/unix"
)

func mappingSocketControl(_, _ string, connection syscall.RawConn) error {
	var optionError error
	if err := connection.Control(func(fd uintptr) {
		if optionError = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEADDR, 1); optionError == nil {
			optionError = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEPORT, 1)
		}
	}); err != nil {
		return err
	}
	return optionError
}
