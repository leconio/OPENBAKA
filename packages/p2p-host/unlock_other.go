//go:build !windows

package main

import "errors"

func localUnlockStorageAvailable() bool { return false }
func protectCredential(plain, entropy []byte) ([]byte, error) {
	return nil, errors.New("当前主机尚未提供安全凭据库")
}
func openCredential(cipher, entropy []byte) ([]byte, error) {
	return nil, errors.New("当前主机尚未提供安全凭据库")
}
