//go:build windows

package main

import (
	"errors"
	"golang.org/x/sys/windows"
	"runtime"
	"unsafe"
)

func localUnlockStorageAvailable() bool { return true }
func credentialBlob(b []byte) windows.DataBlob {
	var ptr *byte
	if len(b) > 0 {
		ptr = &b[0]
	}
	return windows.DataBlob{Size: uint32(len(b)), Data: ptr}
}
func protectCredential(plain, entropy []byte) ([]byte, error) {
	in, extra := credentialBlob(plain), credentialBlob(entropy)
	var out windows.DataBlob
	if windows.CryptProtectData(&in, nil, &extra, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out) != nil {
		return nil, errors.New("本机凭据加密失败")
	}
	defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(out.Data))))
	value := append([]byte(nil), unsafe.Slice(out.Data, int(out.Size))...)
	runtime.KeepAlive(plain)
	runtime.KeepAlive(entropy)
	return value, nil
}
func openCredential(cipher, entropy []byte) ([]byte, error) {
	in, extra := credentialBlob(cipher), credentialBlob(entropy)
	var out windows.DataBlob
	if windows.CryptUnprotectData(&in, nil, &extra, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out) != nil {
		return nil, errors.New("当前用户无法读取此手机的加密凭据")
	}
	defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(out.Data))))
	raw := unsafe.Slice(out.Data, int(out.Size))
	defer clear(raw)
	value := append([]byte(nil), raw...)
	runtime.KeepAlive(cipher)
	runtime.KeepAlive(entropy)
	return value, nil
}
