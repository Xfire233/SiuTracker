package server

import (
	"bytes"
	"crypto/subtle"
	"encoding/xml"
	"errors"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	proxyTokenHeader        = "X-SiuTracker-Proxy-Token"
	exposedProxyHeaders     = "ETag, DAV, Content-Length, Content-Type, Last-Modified, Retry-After"
	allowedProxyMethodsList = "OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND"
	allowedProxyReqHeaders  = "Authorization, Content-Type, Depth, If-Match, If-None-Match, If-Modified-Since, If-Unmodified-Since, Overwrite, Timeout, X-SiuTracker-Proxy-Token"
	maxProxyRedirects       = 3
	maxPropfindRewriteBytes = 16 << 20 // 16 MiB
)

var (
	allowedProxyMethods = map[string]struct{}{
		http.MethodOptions: {},
		http.MethodGet:     {},
		http.MethodHead:    {},
		http.MethodPut:     {},
		http.MethodDelete:  {},
		"MKCOL":            {},
		"PROPFIND":         {},
	}

	forwardedRequestHeaders = []string{
		"Authorization",
		"Content-Type",
		"Accept",
		"Accept-Encoding",
		"Depth",
		"If-Match",
		"If-None-Match",
		"If-Modified-Since",
		"If-Unmodified-Since",
		"Overwrite",
		"Timeout",
		"User-Agent",
	}

	forwardedResponseHeaders = []string{
		"Content-Type",
		"Content-Length",
		"Content-Encoding",
		"ETag",
		"Last-Modified",
		"DAV",
		"Allow",
		"Retry-After",
		"Vary",
		"WWW-Authenticate",
	}

	hrefTagRe          = regexp.MustCompile(`(?is)(<(?:[A-Za-z_][\w.-]*:)?href(?:\s[^>]*)?>)(.*?)(</(?:[A-Za-z_][\w.-]*:)?href\s*>)`)
	errRedirectBlocked = errors.New("redirect target blocked by proxy allowlist")
	errTooManyHops     = errors.New("upstream exceeded redirect limit")
)

func newWebDavProxy(cfg Config, baseClient *http.Client, logger *slog.Logger) http.Handler {
	client := cloneClientWithRedirectGuard(cfg, baseClient)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		status := http.StatusInternalServerError
		targetHost := ""
		outcome := "ok"
		defer func() {
			logger.Info("http_request",
				"route", "proxy",
				"method", r.Method,
				"target_host", targetHost,
				"status", status,
				"outcome", outcome,
				"duration_ms", time.Since(start).Milliseconds(),
			)
		}()

		w.Header().Set("Cache-Control", "no-store")
		corsMatched := applyProxyCORSHeaders(w, r, cfg.ProxyCORSOrigin)

		if _, ok := allowedProxyMethods[r.Method]; !ok {
			w.Header().Set("Allow", allowedProxyMethodsList)
			status = http.StatusMethodNotAllowed
			outcome = "method_not_allowed"
			http.Error(w, "method not allowed", status)
			return
		}

		// Answer matched CORS preflight directly without dialing upstream or leaking token errors.
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			if cfg.ProxyCORSOrigin == "" || !corsMatched {
				status = http.StatusForbidden
				outcome = "cors_forbidden"
				http.Error(w, "cross-origin request forbidden", status)
				return
			}
			w.Header().Set("Access-Control-Allow-Methods", allowedProxyMethodsList)
			w.Header().Set("Access-Control-Allow-Headers", allowedProxyReqHeaders)
			w.Header().Set("Access-Control-Max-Age", "600")
			status = http.StatusNoContent
			outcome = "preflight"
			w.WriteHeader(status)
			return
		}

		if cfg.ProxyToken != "" {
			provided := r.Header.Get(proxyTokenHeader)
			if subtle.ConstantTimeCompare([]byte(provided), []byte(cfg.ProxyToken)) != 1 {
				status = http.StatusUnauthorized
				outcome = "unauthorized"
				http.Error(w, "proxy authentication required", status)
				return
			}
		}

		if r.ContentLength > cfg.ProxyMaxBodyBytes {
			status = http.StatusRequestEntityTooLarge
			outcome = "payload_too_large"
			http.Error(w, "request body exceeds proxy limit", status)
			return
		}

		target, err := resolveProxyTarget(r.URL, cfg.ProxyPrefix)
		if err != nil {
			status = http.StatusBadRequest
			outcome = "invalid_target"
			http.Error(w, err.Error(), status)
			return
		}
		targetHost = target.Host

		if !isTargetAllowed(target, cfg.ProxyAllow) {
			status = http.StatusForbidden
			outcome = "target_not_allowed"
			http.Error(w, "upstream target is not in allowlist", status)
			return
		}

		var body io.Reader
		if r.Body != nil && r.Method != http.MethodGet && r.Method != http.MethodHead {
			body = http.MaxBytesReader(w, r.Body, cfg.ProxyMaxBodyBytes)
		}

		upReq, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), body)
		if err != nil {
			status = http.StatusBadRequest
			outcome = "invalid_request"
			http.Error(w, "failed to construct upstream request", status)
			return
		}
		if r.ContentLength >= 0 && body != nil {
			upReq.ContentLength = r.ContentLength
		}

		copyAllowedHeaders(upReq.Header, r.Header, forwardedRequestHeaders)
		// Keep PROPFIND XML uncompressed so 207 <href> rewriting stays deterministic.
		if r.Method == "PROPFIND" {
			upReq.Header.Set("Accept-Encoding", "identity")
		}

		resp, err := client.Do(upReq)
		if err != nil {
			var maxErr *http.MaxBytesError
			switch {
			case errors.As(err, &maxErr):
				status = http.StatusRequestEntityTooLarge
				outcome = "payload_too_large"
				http.Error(w, "request body exceeds proxy limit", status)
			case errors.Is(err, errRedirectBlocked):
				status = http.StatusForbidden
				outcome = "redirect_blocked"
				http.Error(w, "upstream redirect target is not in allowlist", status)
			case errors.Is(err, errTooManyHops):
				status = http.StatusBadGateway
				outcome = "redirect_limit"
				http.Error(w, "upstream exceeded redirect limit", status)
			default:
				status = http.StatusBadGateway
				outcome = "upstream_error"
				http.Error(w, "upstream WebDAV request failed", status)
			}
			return
		}
		defer resp.Body.Close()

		if r.Method == "PROPFIND" && resp.StatusCode == http.StatusMultiStatus {
			encoding := resp.Header.Get("Content-Encoding")
			if !isXMLContentType(resp.Header.Get("Content-Type")) || (encoding != "" && !strings.EqualFold(encoding, "identity")) {
				status = http.StatusBadGateway
				outcome = "invalid_multistatus"
				http.Error(w, "expected uncompressed WebDAV XML", status)
				return
			}
			limited := io.LimitReader(resp.Body, maxPropfindRewriteBytes+1)
			raw, readErr := io.ReadAll(limited)
			if readErr != nil {
				status = http.StatusBadGateway
				outcome = "upstream_read_error"
				http.Error(w, "failed to read upstream response", status)
				return
			}
			if int64(len(raw)) > maxPropfindRewriteBytes {
				status = http.StatusBadGateway
				outcome = "propfind_too_large"
				http.Error(w, "upstream multistatus response exceeds rewrite limit", status)
				return
			}
			rewritten := rewritePropfindHrefs(raw, cfg.ProxyPrefix, target)
			copyProxyResponseHeaders(w.Header(), resp.Header)
			w.Header().Set("Content-Length", strconv.Itoa(len(rewritten)))
			status = resp.StatusCode
			w.WriteHeader(status)
			_, _ = w.Write(rewritten)
			return
		}

		copyProxyResponseHeaders(w.Header(), resp.Header)
		status = resp.StatusCode
		w.WriteHeader(status)
		if r.Method != http.MethodHead {
			if _, err := io.Copy(w, resp.Body); err != nil {
				outcome = "response_interrupted"
				// Headers are committed; do not terminate a partial snapshot as a successful response.
				panic(http.ErrAbortHandler)
			}
		}
	})
}

func cloneClientWithRedirectGuard(cfg Config, base *http.Client) *http.Client {
	var c http.Client
	if base != nil {
		c = *base
	} else {
		c = http.Client{Timeout: cfg.ProxyTimeout}
	}
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > maxProxyRedirects {
			return errTooManyHops
		}
		// A 301/302 can turn a PUT or PROPFIND into a GET. Never report
		// that GET's 200 as confirmation of the original WebDAV operation.
		if req.Method != via[0].Method {
			return errRedirectBlocked
		}
		if hasUnsafePathSegment(req.URL.EscapedPath()) || !isTargetAllowed(req.URL, cfg.ProxyAllow) {
			return errRedirectBlocked
		}
		// The HTTP client can rebuild headers from the initial request on
		// every hop. Credentials may not reappear after crossing an origin.
		for _, previous := range via {
			if !strings.EqualFold(previous.URL.Scheme, req.URL.Scheme) || !strings.EqualFold(previous.URL.Host, req.URL.Host) {
				req.Header.Del("Authorization")
				break
			}
		}
		req.Header.Del("Referer")
		req.Header.Del(proxyTokenHeader)
		req.Header.Del("Cookie")
		return nil
	}
	return &c
}

func applyProxyCORSHeaders(w http.ResponseWriter, r *http.Request, allowedOrigin string) bool {
	w.Header().Set("Access-Control-Expose-Headers", exposedProxyHeaders)
	if allowedOrigin == "" {
		return false
	}
	origin := r.Header.Get("Origin")
	appendVaryOrigin(w.Header())
	if origin != "" && origin == allowedOrigin {
		w.Header().Set("Access-Control-Allow-Origin", allowedOrigin)
		return true
	}
	return false
}

func appendVaryOrigin(h http.Header) {
	for _, v := range h.Values("Vary") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "Origin") {
				return
			}
		}
	}
	h.Add("Vary", "Origin")
}

func copyProxyResponseHeaders(dst, src http.Header) {
	copyAllowedHeaders(dst, src, forwardedResponseHeaders)
	appendVaryOrigin(dst)
}

func copyAllowedHeaders(dst, src http.Header, names []string) {
	for _, name := range names {
		if vals := src.Values(name); len(vals) > 0 {
			dst.Del(name)
			for _, v := range vals {
				dst.Add(name, v)
			}
		}
	}
}

// resolveProxyTarget parses "<prefix>/<scheme>/<host[:port]>[/<path...>]" strictly without traversal.
func resolveProxyTarget(reqURL *url.URL, prefix string) (*url.URL, error) {
	escaped := reqURL.EscapedPath()
	if !strings.HasPrefix(escaped, prefix+"/") {
		return nil, errors.New("proxy path must follow <prefix>/<scheme>/<host>/<path>")
	}
	if containsControlChar(escaped) || containsControlChar(reqURL.RawQuery) {
		return nil, errors.New("proxy target contains illegal control characters")
	}

	rest := strings.TrimPrefix(escaped, prefix+"/")
	schemeRaw, afterScheme, ok := strings.Cut(rest, "/")
	if !ok {
		return nil, errors.New("proxy path must include scheme and host")
	}
	scheme := strings.ToLower(schemeRaw)
	if scheme != "http" && scheme != "https" {
		return nil, errors.New("proxy scheme must be http or https")
	}

	hostEscaped, rawSubPath, hasSubPath := strings.Cut(afterScheme, "/")
	host, err := url.PathUnescape(hostEscaped)
	if err != nil || host == "" || strings.ContainsAny(host, "/@\\ \t\r\n?#") || containsControlChar(host) {
		return nil, errors.New("proxy upstream host is invalid")
	}

	rawPath := "/"
	if hasSubPath {
		if hasUnsafePathSegment(rawSubPath) {
			return nil, errors.New("proxy upstream path contains forbidden traversal or separator segment")
		}
		rawPath = "/" + rawSubPath
	}

	rawTarget := scheme + "://" + host + rawPath
	if reqURL.RawQuery != "" {
		rawTarget += "?" + reqURL.RawQuery
	}
	parsed, err := url.Parse(rawTarget)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return nil, errors.New("proxy upstream URL is invalid")
	}
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	return parsed, nil
}

func isTargetAllowed(target *url.URL, allowlist []AllowedOriginPrefix) bool {
	for _, entry := range allowlist {
		if entry.Matches(target) {
			return true
		}
	}
	return false
}

func hasUnsafePathSegment(escapedPath string) bool {
	if strings.ContainsRune(escapedPath, '\\') || containsControlChar(escapedPath) {
		return true
	}
	for _, seg := range strings.Split(escapedPath, "/") {
		if seg == "." || seg == ".." {
			return true
		}
		lower := strings.ToLower(seg)
		if strings.Contains(lower, "%2f") || strings.Contains(lower, "%5c") {
			return true
		}
		decoded, err := url.PathUnescape(seg)
		if err != nil {
			return true
		}
		if decoded == "." || decoded == ".." || strings.ContainsAny(decoded, "/\\") || containsControlChar(decoded) {
			return true
		}
	}
	return false
}

func containsControlChar(s string) bool {
	for i := range len(s) {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

func isXMLContentType(ct string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(ct))
	if trimmed == "" {
		return true
	}
	media, _, _ := strings.Cut(trimmed, ";")
	media = strings.TrimSpace(media)
	return media == "application/xml" || media == "text/xml" || strings.HasSuffix(media, "+xml")
}

// rewritePropfindHrefs maps upstream path/origin hrefs onto "<prefix>/<scheme>/<host><path>"
// so RFC 4918 clients match and exclude the requested collection path cleanly.
func rewritePropfindHrefs(body []byte, prefix string, target *url.URL) []byte {
	proxyBase := prefix + "/" + target.Scheme + "/" + target.Host
	return hrefTagRe.ReplaceAllFunc(body, func(match []byte) []byte {
		sub := hrefTagRe.FindSubmatch(match)
		if len(sub) != 4 {
			return match
		}
		unescaped := html.UnescapeString(strings.TrimSpace(string(sub[2])))
		if unescaped == "" {
			return match
		}
		var rewritten string
		switch {
		case strings.HasPrefix(unescaped, proxyBase+"/") || unescaped == proxyBase:
			return match
		case strings.HasPrefix(unescaped, "/"):
			rewritten = proxyBase + unescaped
		default:
			u, err := url.Parse(unescaped)
			if err != nil || !strings.EqualFold(u.Scheme, target.Scheme) || !strings.EqualFold(u.Host, target.Host) {
				return match
			}
			p := u.EscapedPath()
			if p == "" {
				p = "/"
			}
			rewritten = proxyBase + p
			if u.RawQuery != "" {
				rewritten += "?" + u.RawQuery
			}
		}
		var escapedBuf bytes.Buffer
		escapedBuf.Write(sub[1])
		_ = xml.EscapeText(&escapedBuf, []byte(rewritten))
		escapedBuf.Write(sub[3])
		return escapedBuf.Bytes()
	})
}
