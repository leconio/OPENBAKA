package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

func readNetworkSettings(ctx context.Context) map[string]string {
	result := map[string]string{"firewall": "unavailable", "ipv4": "unavailable"}
	if runtime.GOOS != "windows" {
		return result
	}
	var firewall struct{ Ready *bool }
	if readNetworkScript(ctx, "firewall.ps1", &firewall, "-Check") && firewall.Ready != nil {
		result["firewall"] = "incomplete"
		if *firewall.Ready {
			result["firewall"] = "ready"
		}
	}
	return result
}

func readNetworkScript(ctx context.Context, script string, result any, args ...string) bool {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	path, err := filepath.Abs(filepath.Join("scripts", "p2p", script))
	if err != nil {
		return false
	}
	powershell := []string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", path}
	cmd := exec.CommandContext(ctx, "powershell.exe", append(powershell, args...)...)
	hideProcess(cmd)
	data, err := cmd.Output()
	return err == nil && json.Unmarshal(data, result) == nil
}
