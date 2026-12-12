package server

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultListen            = "127.0.0.1:8080"
	DefaultProxyPrefix       = "/_webdav"
	DefaultProxyMaxBodyBytes = 32 << 20 // 32 MiB
	DefaultProxyTimeout      = 30 * time.Second
)

// AllowedOriginPrefix represents a normalized upstream WebDAV URL prefix permitted by the proxy.
type AllowedOriginPrefix struct {
	Scheme string
	Host   string
	Path   string // "" or starts with "/", never has a trailing slash
}

// Config configures the single-binary static PWA host and optional WebDAV CORS proxy.
type Config struct {
	Listen                 string
	ProxyEnabled           bool
	ProxyPrefix            string
	ProxyAllow             []AllowedOriginPrefix
	ProxyToken             string
	ProxyTrustExternalAuth bool
	ProxyCORSOrigin        string
	ProxyMaxBodyBytes      int64
	ProxyTimeout           time.Duration
}

// ParseConfig resolves CLI flags overlaid on SIUTRACKER_* environment defaults and validates invariants.
func ParseConfig(args []string, getenv func(string) string, stderr io.Writer) (Config, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	cfg := Config{
		Listen:            envOrDefault(getenv, "SIUTRACKER_LISTEN", DefaultListen),
		ProxyPrefix:       envOrDefault(getenv, "SIUTRACKER_PROXY_PREFIX", DefaultProxyPrefix),
		ProxyMaxBodyBytes: DefaultProxyMaxBodyBytes,
		ProxyTimeout:      DefaultProxyTimeout,
	}

	var err error
	if cfg.ProxyEnabled, err = envBool(getenv, "SIUTRACKER_PROXY_ENABLED", false); err != nil {
		return Config{}, err
	}
	if cfg.ProxyTrustExternalAuth, err = envBool(getenv, "SIUTRACKER_PROXY_TRUST_EXTERNAL_AUTH", false); err != nil {
		return Config{}, err
	}
	if rawMax := strings.TrimSpace(getenv("SIUTRACKER_PROXY_MAX_BODY_BYTES")); rawMax != "" {
		n, parseErr := strconv.ParseInt(rawMax, 10, 64)
		if parseErr != nil {
			return Config{}, fmt.Errorf("invalid SIUTRACKER_PROXY_MAX_BODY_BYTES: %w", parseErr)
		}
		cfg.ProxyMaxBodyBytes = n
	}
	if rawTimeout := strings.TrimSpace(getenv("SIUTRACKER_PROXY_TIMEOUT")); rawTimeout != "" {
		d, parseErr := time.ParseDuration(rawTimeout)
		if parseErr != nil {
			return Config{}, fmt.Errorf("invalid SIUTRACKER_PROXY_TIMEOUT: %w", parseErr)
		}
		cfg.ProxyTimeout = d
	}

	// flag prints non-empty defaults on --help and parse failures. Resolve
	// sensitive environment defaults only after the command line was parsed.
	var rawAllow string

	fs := flag.NewFlagSet("siutracker-server", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&cfg.Listen, "listen", cfg.Listen, "TCP listen address (env: SIUTRACKER_LISTEN)")
	fs.BoolVar(&cfg.ProxyEnabled, "proxy-enabled", cfg.ProxyEnabled, "Enable optional WebDAV CORS reverse proxy (default false; env: SIUTRACKER_PROXY_ENABLED)")
	fs.StringVar(&cfg.ProxyPrefix, "proxy-prefix", cfg.ProxyPrefix, "Mount path prefix for WebDAV proxy (env: SIUTRACKER_PROXY_PREFIX)")
	fs.StringVar(&rawAllow, "proxy-allow", rawAllow, "Comma-separated allowed upstream WebDAV URL prefixes (env: SIUTRACKER_PROXY_ALLOW)")
	fs.StringVar(&cfg.ProxyToken, "proxy-token", cfg.ProxyToken, "Shared secret required in X-SiuTracker-Proxy-Token (env: SIUTRACKER_PROXY_TOKEN)")
	fs.BoolVar(&cfg.ProxyTrustExternalAuth, "proxy-trust-external-auth", cfg.ProxyTrustExternalAuth, "Acknowledge access auth is enforced by an external gateway for non-loopback proxy binds (env: SIUTRACKER_PROXY_TRUST_EXTERNAL_AUTH)")
	fs.StringVar(&cfg.ProxyCORSOrigin, "proxy-cors-origin", cfg.ProxyCORSOrigin, "Optional single allowed CORS Origin (never '*'; omit for same-origin only; env: SIUTRACKER_PROXY_CORS_ORIGIN)")
	fs.Int64Var(&cfg.ProxyMaxBodyBytes, "proxy-max-body-bytes", cfg.ProxyMaxBodyBytes, "Maximum proxy request body bytes (env: SIUTRACKER_PROXY_MAX_BODY_BYTES)")
	fs.DurationVar(&cfg.ProxyTimeout, "proxy-timeout", cfg.ProxyTimeout, "Upstream request timeout (env: SIUTRACKER_PROXY_TIMEOUT)")

	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	if fs.NArg() > 0 {
		return Config{}, errors.New("unexpected positional arguments")
	}

	supplied := make(map[string]bool)
	fs.Visit(func(f *flag.Flag) { supplied[f.Name] = true })
	if !supplied["proxy-token"] {
		cfg.ProxyToken = getenv("SIUTRACKER_PROXY_TOKEN")
	}
	if !supplied["proxy-allow"] {
		rawAllow = strings.TrimSpace(getenv("SIUTRACKER_PROXY_ALLOW"))
	}
	if !supplied["proxy-cors-origin"] {
		cfg.ProxyCORSOrigin = getenv("SIUTRACKER_PROXY_CORS_ORIGIN")
	}
	cfg.Listen = strings.TrimSpace(cfg.Listen)
	cfg.ProxyToken = strings.TrimSpace(cfg.ProxyToken)
	cfg.ProxyCORSOrigin = strings.TrimSpace(cfg.ProxyCORSOrigin)
	if rawAllow != "" {
		parsed, parseErr := ParseAllowlist(rawAllow)
		if parseErr != nil {
			return Config{}, parseErr
		}
		cfg.ProxyAllow = parsed
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate enforces fail-closed security invariants before binding a socket.
func (c *Config) Validate() error {
	host, _, err := net.SplitHostPort(c.Listen)
	if err != nil {
		return fmt.Errorf("invalid --listen address %q: %w", c.Listen, err)
	}

	if !c.ProxyEnabled {
		return nil
	}

	prefix := strings.TrimRight(strings.TrimSpace(c.ProxyPrefix), "/")
	if prefix == "" || !strings.HasPrefix(prefix, "/") || strings.ContainsAny(prefix, " \t\r\n?#\\") || strings.Contains(prefix, "..") {
		return fmt.Errorf("invalid --proxy-prefix %q: must be a clean non-root path starting with '/'", c.ProxyPrefix)
	}
	if prefix == "/healthz" {
		return errors.New("--proxy-prefix cannot collide with /healthz")
	}
	c.ProxyPrefix = prefix

	if len(c.ProxyAllow) == 0 {
		return errors.New("--proxy-enabled requires at least one upstream URL prefix in --proxy-allow (SIUTRACKER_PROXY_ALLOW)")
	}
	if !isLoopbackHost(host) && c.ProxyToken == "" && !c.ProxyTrustExternalAuth {
		return errors.New("refusing to expose WebDAV proxy on non-loopback address without --proxy-token (or explicit --proxy-trust-external-auth)")
	}
	if c.ProxyCORSOrigin != "" {
		if c.ProxyCORSOrigin == "*" {
			return errors.New("--proxy-cors-origin cannot be '*'")
		}
		originURL, parseErr := url.Parse(c.ProxyCORSOrigin)
		if parseErr != nil || (originURL.Scheme != "http" && originURL.Scheme != "https") || originURL.Host == "" || originURL.User != nil || originURL.Path != "" && originURL.Path != "/" || originURL.RawQuery != "" || originURL.Fragment != "" {
			return errors.New("invalid --proxy-cors-origin: must be a bare http(s) origin")
		}
		c.ProxyCORSOrigin = originURL.Scheme + "://" + originURL.Host
	}
	if c.ProxyMaxBodyBytes <= 0 {
		return errors.New("--proxy-max-body-bytes must be positive")
	}
	if c.ProxyTimeout <= 0 {
		return errors.New("--proxy-timeout must be positive")
	}
	return nil
}

// ParseAllowlist parses comma-separated http(s) URL prefixes with no credentials, query, fragment, or traversal segments.
func ParseAllowlist(raw string) ([]AllowedOriginPrefix, error) {
	parts := strings.Split(raw, ",")
	out := make([]AllowedOriginPrefix, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		u, err := url.Parse(item)
		if err != nil {
			return nil, errors.New("invalid --proxy-allow URL")
		}
		scheme := strings.ToLower(u.Scheme)
		if scheme != "http" && scheme != "https" {
			return nil, errors.New("invalid --proxy-allow entry: only http and https are allowed")
		}
		if u.Host == "" {
			return nil, errors.New("invalid --proxy-allow entry: host is required")
		}
		if u.User != nil {
			return nil, errors.New("invalid --proxy-allow entry: embedded credentials are forbidden")
		}
		if u.RawQuery != "" || u.Fragment != "" {
			return nil, errors.New("invalid --proxy-allow entry: query and fragment are forbidden")
		}
		if hasUnsafePathSegment(u.EscapedPath()) {
			return nil, errors.New("invalid --proxy-allow entry: unsafe path segment")
		}
		cleanPath := strings.TrimRight(u.Path, "/")
		out = append(out, AllowedOriginPrefix{
			Scheme: scheme,
			Host:   strings.ToLower(u.Host),
			Path:   cleanPath,
		})
	}
	return out, nil
}

// Matches reports whether candidate falls strictly inside this normalized URL prefix on a path segment boundary.
func (p AllowedOriginPrefix) Matches(candidate *url.URL) bool {
	if candidate == nil || candidate.User != nil {
		return false
	}
	if strings.ToLower(candidate.Scheme) != p.Scheme {
		return false
	}
	if strings.ToLower(candidate.Host) != p.Host {
		return false
	}
	if p.Path == "" {
		return true
	}
	cPath := candidate.Path
	if cPath == p.Path {
		return true
	}
	return strings.HasPrefix(cPath, p.Path+"/")
}

func isLoopbackHost(host string) bool {
	trimmed := strings.Trim(strings.ToLower(strings.TrimSpace(host)), "[]")
	if trimmed == "localhost" {
		return true
	}
	ip := net.ParseIP(trimmed)
	return ip != nil && ip.IsLoopback()
}

func envOrDefault(getenv func(string) string, key, fallback string) string {
	if v := strings.TrimSpace(getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envBool(getenv func(string) string, key string, fallback bool) (bool, error) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return fallback, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("invalid %s value %q: %w", key, v, err)
	}
	return b, nil
}
