package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"strings"
	"time"
)

// NewHandler wires /healthz, the optional WebDAV CORS proxy (unmounted when disabled), and static PWA assets with SPA fallback.
func NewHandler(cfg Config, staticFS fs.FS, upstream *http.Client, logger *slog.Logger) http.Handler {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}

	var proxyHandler http.Handler
	if cfg.ProxyEnabled {
		proxyHandler = newWebDavProxy(cfg, upstream, logger)
	}

	staticHandler := newStaticHandler(staticFS, logger)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")

		if r.URL.Path == "/healthz" {
			handleHealthz(w, r, cfg.ProxyEnabled)
			return
		}
		if proxyHandler != nil && (r.URL.Path == cfg.ProxyPrefix || strings.HasPrefix(r.URL.Path, cfg.ProxyPrefix+"/")) {
			proxyHandler.ServeHTTP(w, r)
			return
		}
		staticHandler.ServeHTTP(w, r)
	})
}

func handleHealthz(w http.ResponseWriter, r *http.Request, proxyEnabled bool) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_ = json.NewEncoder(w).Encode(struct {
		OK           bool `json:"ok"`
		ProxyEnabled bool `json:"proxyEnabled"`
	}{
		OK:           true,
		ProxyEnabled: proxyEnabled,
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func newStaticHandler(staticFS fs.FS, logger *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			logger.Info("http_request",
				"route", "static",
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"duration_ms", time.Since(start).Milliseconds(),
			)
		}()

		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			rec.Header().Set("Allow", "GET, HEAD")
			http.Error(rec, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		cleaned := path.Clean("/" + r.URL.Path)
		rel := strings.TrimPrefix(cleaned, "/")
		if rel != "" && serveEmbeddedFile(rec, r, staticFS, rel) {
			return
		}

		// Missing requests with a file extension (e.g. .js, .css, .png) return 404 instead of index.html.
		if rel != "" && strings.Contains(path.Base(cleaned), ".") {
			http.NotFound(rec, r)
			return
		}

		if !serveEmbeddedFile(rec, r, staticFS, "index.html") {
			http.Error(rec, "embedded web assets not built (run scripts/build-server.mjs)", http.StatusServiceUnavailable)
		}
	})
}

func serveEmbeddedFile(w http.ResponseWriter, r *http.Request, fsys fs.FS, rel string) bool {
	f, err := fsys.Open(rel)
	if err != nil {
		return false
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}

	w.Header().Set("Cache-Control", cacheControlFor(rel))
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, info.Name(), info.ModTime(), rs)
		return true
	}
	data, err := io.ReadAll(f)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			http.Error(w, "failed to read embedded asset", http.StatusInternalServerError)
			return true
		}
		return false
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), bytes.NewReader(data))
	return true
}

func cacheControlFor(rel string) string {
	if strings.HasPrefix(rel, "assets/") {
		return "public, max-age=31536000, immutable"
	}
	if rel == "index.html" || rel == "sw.js" || rel == "manifest.webmanifest" || (strings.HasPrefix(rel, "workbox-") && strings.HasSuffix(rel, ".js")) {
		return "no-cache"
	}
	return "public, max-age=3600"
}
