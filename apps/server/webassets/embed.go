package webassets

import "embed"

// FS holds the build-time copy of apps/web/dist (populated by scripts/build-server.mjs).
//
//go:embed all:static
var FS embed.FS
