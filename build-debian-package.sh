#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  echo "==> Installing npm dependencies..."
  npm install
fi

echo "==> Building .deb with electron-builder..."
npx electron-builder --linux deb

echo
echo "Build complete. Artifacts:"
ls -1 dist/*.deb 2>/dev/null || echo "  (no .deb produced — check electron-builder output above)"
echo
echo "Install with:  sudo apt install ./dist/<file>.deb"
