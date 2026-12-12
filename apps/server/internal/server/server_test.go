package server

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
)

func sampleStaticFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":           {Data: []byte("<!doctype html><title>SiuTracker</title>")},
		"sw.js":                {Data: []byte("// sw")},
		"workbox-abc123.js":    {Data: []byte("// wb")},
		"manifest.webmanifest": {Data: []byte(`{"name":"SiuTracker"}`)},
		"assets/app-12345.js":  {Data: []byte("console.log('ok')")},
	}
}

func proxyPathFor(prefix, rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		panic(err)
	}
	return prefix + "/" + u.Scheme + "/" + u.Host + u.RequestURI()
}

func TestStaticHostAndProxyDisabledByDefault(t *testing.T) {
	cfg, err := ParseConfig(nil, func(string) string { return "" }, io.Discard)
	if err != nil {
		t.Fatalf("default ParseConfig failed: %v", err)
	}
	if cfg.ProxyEnabled {
		t.Fatal("expected ProxyEnabled to default to false")
	}

	h := NewHandler(cfg, sampleStaticFS(), nil, nil)

	t.Run("healthz", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"proxyEnabled":false`) {
			t.Fatalf("unexpected healthz: %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("hashed asset immutable cache", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app-12345.js", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
			t.Fatalf("unexpected cache-control: %q", got)
		}
	})

	t.Run("sw and spa fallback use no-cache while missing extension returns 404", func(t *testing.T) {
		for _, p := range []string{"/sw.js", "/workbox-abc123.js", "/manifest.webmanifest", "/inbox"} {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-cache" {
				t.Fatalf("path %s: expected 200 no-cache, got %d %q", p, rec.Code, rec.Header().Get("Cache-Control"))
			}
		}
		req := httptest.NewRequest(http.MethodGet, "/assets/missing.js", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for missing asset, got %d", rec.Code)
		}
	})

	t.Run("webdav method rejected when proxy disabled", func(t *testing.T) {
		req := httptest.NewRequest("PROPFIND", "/_webdav/https/dav.example.com/dav", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("expected 405, got %d", rec.Code)
		}
	})
}

func TestParseConfigFailClosedInvariants(t *testing.T) {
	cases := []struct {
		name string
		args []string
	}{
		{"proxy without allowlist", []string{"--proxy-enabled"}},
		{"non-loopback proxy without auth", []string{"--listen=0.0.0.0:8080", "--proxy-enabled", "--proxy-allow=https://dav.example.com/dav"}},
		{"wildcard cors rejected", []string{"--proxy-enabled", "--proxy-allow=https://dav.example.com", "--proxy-cors-origin=*"}},
		{"embedded userinfo rejected", []string{"--proxy-enabled", "--proxy-allow=https://user:pass@dav.example.com/dav"}},
		{"traversal allowlist rejected", []string{"--proxy-enabled", "--proxy-allow=https://dav.example.com/a/../b"}},
		{"non-http scheme rejected", []string{"--proxy-enabled", "--proxy-allow=file:///etc"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ParseConfig(tc.args, func(string) string { return "" }, io.Discard); err == nil {
				t.Fatalf("expected error for case %q, got nil", tc.name)
			}
		})
	}

	// Non-loopback with token succeeds.
	if _, err := ParseConfig([]string{
		"--listen=0.0.0.0:8080",
		"--proxy-enabled",
		"--proxy-allow=https://dav.example.com/dav",
		"--proxy-token=secret-token",
	}, func(string) string { return "" }, io.Discard); err != nil {
		t.Fatalf("expected valid config with proxy token, got %v", err)
	}

	// Non-loopback with explicit external auth trust flag succeeds.
	if _, err := ParseConfig([]string{
		"--listen=:8080",
		"--proxy-enabled",
		"--proxy-allow=https://dav.example.com/dav",
		"--proxy-trust-external-auth",
	}, func(string) string { return "" }, io.Discard); err != nil {
		t.Fatalf("expected valid config with external auth trust flag, got %v", err)
	}
}

func TestWebDavProxyForwardingAllowlistAuthAndLogRedaction(t *testing.T) {
	var seenMethod, seenDepth, seenAuth, seenIfMatch, seenProxyToken, seenCookie string
	var seenBody string

	disallowedUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("should-never-reach"))
	}))
	defer disallowedUpstream.Close()

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethod = r.Method
		seenDepth = r.Header.Get("Depth")
		seenAuth = r.Header.Get("Authorization")
		seenIfMatch = r.Header.Get("If-Match")
		seenProxyToken = r.Header.Get(proxyTokenHeader)
		seenCookie = r.Header.Get("Cookie")
		raw, _ := io.ReadAll(r.Body)
		seenBody = string(raw)

		switch {
		case r.Method == "PROPFIND" && r.URL.Path == "/dav/vault":
			w.Header().Set("Content-Type", "application/xml; charset=utf-8")
			w.Header().Set("DAV", "1, 2")
			w.Header().Set("ETag", `"dir-v1"`)
			w.WriteHeader(http.StatusMultiStatus)
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/vault/</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response><d:response><d:href>/dav/vault/vault.json</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:getetag>"v-1"</d:getetag></d:prop></d:propstat></d:response></d:multistatus>`))
		case r.Method == http.MethodPut && r.URL.Path == "/dav/vault/conflict":
			w.Header().Set("ETag", `"etag-new"`)
			w.WriteHeader(http.StatusPreconditionFailed)
		case r.Method == http.MethodGet && r.URL.Path == "/dav/vault/redirect-out":
			http.Redirect(w, r, disallowedUpstream.URL+"/secret", http.StatusFound)
		case r.Method == http.MethodGet && r.URL.Path == "/dav/vault/rate":
			w.Header().Set("Retry-After", "12")
			w.WriteHeader(http.StatusTooManyRequests)
		default:
			w.Header().Set("ETag", `"etag-ok"`)
			w.WriteHeader(http.StatusCreated)
		}
	}))
	defer upstream.Close()

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	cfg, err := ParseConfig([]string{
		"--listen=127.0.0.1:0",
		"--proxy-enabled",
		"--proxy-allow=" + upstream.URL + "/dav",
		"--proxy-token=top-secret-proxy-tok",
		"--proxy-max-body-bytes=128",
	}, func(string) string { return "" }, io.Discard)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	h := NewHandler(cfg, sampleStaticFS(), upstream.Client(), logger)

	// Missing proxy token -> 401.
	unauthReq := httptest.NewRequest(http.MethodGet, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/vault.json"), nil)
	unauthRec := httptest.NewRecorder()
	h.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauthRec.Code)
	}

	// Default CORS header omitted.
	if got := unauthRec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("expected empty ACAO by default, got %q", got)
	}

	// PROPFIND with Depth: 1, Authorization forwarded, proxy token + cookie stripped, 207 <href> rewritten.
	pfReq := httptest.NewRequest("PROPFIND", proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault?secretQuery=DO_NOT_LOG_Q"), strings.NewReader("<propfind>DO_NOT_LOG_BODY</propfind>"))
	pfReq.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
	pfReq.Header.Set("Authorization", "Basic DO_NOT_LOG_AUTH")
	pfReq.Header.Set("Cookie", "session=DO_NOT_LOG_COOKIE")
	pfReq.Header.Set("Depth", "1")
	pfRec := httptest.NewRecorder()
	h.ServeHTTP(pfRec, pfReq)
	if pfRec.Code != http.StatusMultiStatus {
		t.Fatalf("expected 207, got %d: %s", pfRec.Code, pfRec.Body.String())
	}
	if seenMethod != "PROPFIND" || seenDepth != "1" || seenAuth != "Basic DO_NOT_LOG_AUTH" {
		t.Fatalf("upstream headers mismatch: method=%q depth=%q auth=%q", seenMethod, seenDepth, seenAuth)
	}
	if seenProxyToken != "" || seenCookie != "" {
		t.Fatalf("proxy token or cookie leaked upstream: token=%q cookie=%q", seenProxyToken, seenCookie)
	}
	if !strings.Contains(seenBody, "DO_NOT_LOG_BODY") {
		t.Fatalf("expected request body forwarded")
	}
	if expose := pfRec.Header().Get("Access-Control-Expose-Headers"); !strings.Contains(expose, "ETag") {
		t.Fatalf("expected ETag in Access-Control-Expose-Headers, got %q", expose)
	}
	u, _ := url.Parse(upstream.URL)
	wantHref := "/_webdav/" + u.Scheme + "/" + u.Host + "/dav/vault/"
	if !strings.Contains(pfRec.Body.String(), "<d:href>"+wantHref+"</d:href>") {
		t.Fatalf("expected rewritten 207 href %q, body=%s", wantHref, pfRec.Body.String())
	}

	// PUT preserves If-Match, 412 status, and ETag.
	putReq := httptest.NewRequest(http.MethodPut, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/conflict"), strings.NewReader("{}"))
	putReq.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
	putReq.Header.Set("If-Match", `"etag-old"`)
	putRec := httptest.NewRecorder()
	h.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusPreconditionFailed || seenIfMatch != `"etag-old"` || putRec.Header().Get("ETag") != `"etag-new"` {
		t.Fatalf("expected 412 with ETag/If-Match passthrough, got code=%d ifMatch=%q etag=%q", putRec.Code, seenIfMatch, putRec.Header().Get("ETag"))
	}

	// MKCOL and DELETE pass through.
	for _, method := range []string{"MKCOL", http.MethodDelete} {
		req := httptest.NewRequest(method, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/devices"), nil)
		req.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated || seenMethod != method {
			t.Fatalf("method %s failed: code=%d seen=%q", method, rec.Code, seenMethod)
		}
	}

	// Retry-After + 429 pass through.
	rateReq := httptest.NewRequest(http.MethodGet, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/rate"), nil)
	rateReq.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
	rateRec := httptest.NewRecorder()
	h.ServeHTTP(rateRec, rateReq)
	if rateRec.Code != http.StatusTooManyRequests || rateRec.Header().Get("Retry-After") != "12" {
		t.Fatalf("expected 429 Retry-After 12, got %d %q", rateRec.Code, rateRec.Header().Get("Retry-After"))
	}

	// Disallowed sibling path prefix, disallowed host, traversal, and disallowed method.
	blocked := []struct {
		method string
		path   string
		want   int
	}{
		{http.MethodGet, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav-evil/secret"), http.StatusForbidden},
		{http.MethodGet, proxyPathFor(cfg.ProxyPrefix, disallowedUpstream.URL+"/dav/secret"), http.StatusForbidden},
		{http.MethodGet, "/_webdav/" + u.Scheme + "/" + u.Host + "/dav/%2e%2e/secret", http.StatusBadRequest},
		{http.MethodGet, "/_webdav/" + u.Scheme + "/" + u.Host + "/dav/..%5csecret", http.StatusBadRequest},
		{http.MethodGet, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/redirect-out"), http.StatusForbidden},
		{http.MethodPost, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault"), http.StatusMethodNotAllowed},
	}
	for _, tc := range blocked {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s: expected %d, got %d", tc.method, tc.path, tc.want, rec.Code)
		}
	}

	// Oversized request body -> 413.
	bigReq := httptest.NewRequest(http.MethodPut, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/dav/vault/big"), strings.NewReader(strings.Repeat("x", 256)))
	bigReq.Header.Set(proxyTokenHeader, "top-secret-proxy-tok")
	bigRec := httptest.NewRecorder()
	h.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", bigRec.Code)
	}

	// Logs must never include secrets, auth headers, query strings, or request bodies.
	logs := logBuf.String()
	for _, forbidden := range []string{"top-secret-proxy-tok", "DO_NOT_LOG_AUTH", "DO_NOT_LOG_COOKIE", "DO_NOT_LOG_Q", "DO_NOT_LOG_BODY"} {
		if strings.Contains(logs, forbidden) {
			t.Fatalf("sensitive material %q leaked into logs: %s", forbidden, logs)
		}
	}
}

func TestWebDavProxyExplicitCORSAndPreflight(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	cfg, err := ParseConfig([]string{
		"--proxy-enabled",
		"--proxy-allow=" + upstream.URL,
		"--proxy-token=tok",
		"--proxy-cors-origin=https://app.example.com",
	}, func(string) string { return "" }, io.Discard)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	h := NewHandler(cfg, sampleStaticFS(), upstream.Client(), nil)

	pre := httptest.NewRequest(http.MethodOptions, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/vault.json"), nil)
	pre.Header.Set("Origin", "https://app.example.com")
	pre.Header.Set("Access-Control-Request-Method", "PROPFIND")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, pre)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 preflight, got %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://app.example.com" {
		t.Fatalf("unexpected ACAO: %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}
	if !strings.Contains(rec.Header().Get("Access-Control-Allow-Methods"), "PROPFIND") || !strings.Contains(rec.Header().Get("Access-Control-Expose-Headers"), "ETag") {
		t.Fatalf("missing WebDAV CORS headers: methods=%q expose=%q", rec.Header().Get("Access-Control-Allow-Methods"), rec.Header().Get("Access-Control-Expose-Headers"))
	}

	evil := httptest.NewRequest(http.MethodOptions, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/vault.json"), nil)
	evil.Header.Set("Origin", "https://evil.example.com")
	evil.Header.Set("Access-Control-Request-Method", "PROPFIND")
	evilRec := httptest.NewRecorder()
	h.ServeHTTP(evilRec, evil)
	if evilRec.Code != http.StatusForbidden || evilRec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("expected 403 and no ACAO for evil origin, got %d %q", evilRec.Code, evilRec.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestWebDavProxyCrossHostRedirectStripsAuth(t *testing.T) {
	var destAuth string
	dest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		destAuth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusOK)
	}))
	defer dest.Close()

	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, dest.URL+"/file.json", http.StatusFound)
	}))
	defer src.Close()

	cfg, err := ParseConfig([]string{
		"--proxy-enabled",
		"--proxy-allow=" + src.URL + "," + dest.URL,
	}, func(string) string { return "" }, io.Discard)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	h := NewHandler(cfg, sampleStaticFS(), src.Client(), nil)

	req := httptest.NewRequest(http.MethodGet, proxyPathFor(cfg.ProxyPrefix, src.URL+"/start"), nil)
	req.Header.Set("Authorization", "Basic SECRET_CREDS")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 across allowlisted redirect, got %d", rec.Code)
	}
	if destAuth != "" {
		t.Fatalf("expected Authorization stripped across redirect hosts, got %q", destAuth)
	}
}

func TestProxyConfigurationDoesNotEchoSecrets(t *testing.T) {
	getenv := func(name string) string {
		if name == "SIUTRACKER_PROXY_TOKEN" {
			return "private-fixture-token"
		}
		return ""
	}
	var usage bytes.Buffer
	if _, err := ParseConfig([]string{"--help"}, getenv, &usage); err == nil || strings.Contains(usage.String(), getenv("SIUTRACKER_PROXY_TOKEN")) {
		t.Fatal("help must not disclose the configured proxy token")
	}
	_, err := ParseAllowlist("https://user:private-fixture-token@dav.example.com/vault")
	if err == nil || strings.Contains(err.Error(), getenv("SIUTRACKER_PROXY_TOKEN")) {
		t.Fatal("invalid URL diagnostics must not echo embedded credentials")
	}
	cfg, err := ParseConfig([]string{"--proxy-enabled", "--proxy-allow=https://dav.example.com"}, getenv, io.Discard)
	if err != nil || cfg.ProxyToken != getenv("SIUTRACKER_PROXY_TOKEN") {
		t.Fatal("configured authentication must still be enforced")
	}
}

func TestProxyDoesNotReportRedirectedGetAsSuccessfulWrite(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "/landing", http.StatusFound)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=7200")
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	cfg, err := ParseConfig([]string{"--proxy-enabled", "--proxy-allow=" + upstream.URL}, func(string) string { return "" }, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	h := NewHandler(cfg, sampleStaticFS(), upstream.Client(), nil)
	for _, method := range []string{http.MethodPut, http.MethodDelete, "PROPFIND"} {
		req := httptest.NewRequest(method, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/start"), nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s redirect was accepted as a different method: %d", method, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, proxyPathFor(cfg.ProxyPrefix, upstream.URL+"/start"), nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("valid redirected reads must remain private")
	}
}
