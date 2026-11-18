package main

import "syscall"

// Reuse applies only to the TCP mapping sockets, not the owner API or media listener.
func mappingSocketControl(_, _ string, connection syscall.RawConn) error {
	var optionError error
	if err := connection.Control(func(fd uintptr) {
		optionError = syscall.SetsockoptInt(syscall.Handle(fd), syscall.SOL_SOCKET, syscall.SO_REUSEADDR, 1)
	}); err != nil {
		return err
	}
	return optionError
}
