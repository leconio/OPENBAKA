package main

import (
	_ "embed"
	"net/http"
)

//go:embed owner.html
var ownerHTML []byte

//go:embed owner.css
var ownerCSS []byte

//go:embed owner.js
var ownerJS []byte

//go:embed owner-i18n.js
var ownerI18n []byte

func serveOwnerUI(w http.ResponseWriter, r *http.Request) bool {
	var body []byte
	var contentType string
	switch r.URL.Path {
	case "/", "/settings":
		body, contentType = ownerHTML, "text/html; charset=utf-8"
	case "/owner.css":
		body, contentType = ownerCSS, "text/css; charset=utf-8"
	case "/owner.js":
		body, contentType = ownerJS, "text/javascript; charset=utf-8"
	case "/owner-i18n.js":
		body, contentType = ownerI18n, "text/javascript; charset=utf-8"
	default:
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
	} else if r.Method == http.MethodGet {
		_, _ = w.Write(body)
	}
	return true
}
