#!/bin/sh
# Builds dist/athena-writer-<version>.zip for the Chrome Web Store / Firefox Add-ons.
set -e
cd "$(dirname "$0")/.."
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
mkdir -p dist
rm -f "dist/athena-writer-$VERSION.zip"
zip -qr "dist/athena-writer-$VERSION.zip" manifest.json icons src dict LICENSE PRIVACY.md -x '*.DS_Store'
echo "dist/athena-writer-$VERSION.zip"
