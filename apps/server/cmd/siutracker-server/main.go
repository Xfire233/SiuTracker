package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"siutracker/server/internal/server"
	"siutracker/server/webassets"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	cfg, err := server.ParseConfig(os.Args[1:], os.Getenv, os.Stderr)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(2)
	}

	distFS, err := fs.Sub(webassets.FS, "static")
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: failed to load embedded assets: %v\n", err)
		os.Exit(1)
	}

	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: failed to listen on %s: %v\n", cfg.Listen, err)
		os.Exit(1)
	}

	srv := &http.Server{
		Handler:           server.NewHandler(cfg, distFS, nil, logger),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	logger.Info("server_started",
		"listen", ln.Addr().String(),
		"proxy_enabled", cfg.ProxyEnabled,
		"proxy_prefix", cfg.ProxyPrefix,
		"proxy_allow_count", len(cfg.ProxyAllow),
		"proxy_token_configured", cfg.ProxyToken != "",
		"proxy_cors_configured", cfg.ProxyCORSOrigin != "",
	)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
		}
		close(errCh)
	}()

	select {
	case serveErr := <-errCh:
		if serveErr != nil {
			fmt.Fprintf(os.Stderr, "error: server exited: %v\n", serveErr)
			os.Exit(1)
		}
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		logger.Info("server_stopped")
	}
}
