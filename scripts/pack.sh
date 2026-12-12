#!/usr/bin/env bash
# Builds the files a new client install needs, into deployment/:
#   GarageGMS_frontend.zip  - the website (extract into public_html)
#   GarageGMS_backend.zip   - the Node.js app (no node_modules, .env, uploads or backups)
#   GarageGMS_database.sql  - the empty database
#   GarageGMS_source.zip    - full source of the last commit (for rebranding)
# Run from anywhere:  bash scripts/pack.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/deployment"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

echo "1/4 Building the website..."
cd "$ROOT/frontend"
[ -d node_modules ] || npm ci
npx tsc -b
npx vite build --mode production
[ -f dist/.htaccess ] || { echo "dist/.htaccess is missing (frontend/public/.htaccess)"; exit 1; }
rm -f "$OUT/GarageGMS_frontend.zip"
(cd dist && zip -qr "$OUT/GarageGMS_frontend.zip" . )

echo "2/4 Packing the server..."
mkdir -p "$TMP/backend/uploads" "$TMP/backend/backups"
cd "$ROOT/backend"
cp -R src package.json package-lock.json restore_backup.js .env.example "$TMP/backend/"
touch "$TMP/backend/uploads/.keep" "$TMP/backend/backups/.keep"
rm -f "$OUT/GarageGMS_backend.zip"
(cd "$TMP/backend" && zip -qr "$OUT/GarageGMS_backend.zip" . -x '*.env' -x '*/node_modules/*')

echo "3/4 Database..."
cp "$ROOT/database/garage_gms_clean.sql" "$OUT/GarageGMS_database.sql"

echo "4/4 Source (last commit)..."
cd "$ROOT"
rm -f "$OUT/GarageGMS_source.zip"
git archive --format=zip -o "$OUT/GarageGMS_source.zip" HEAD
if [ -n "$(git status --porcelain)" ]; then
  echo "   Note: there are uncommitted changes; the source zip has only the last commit."
fi

# Never ship secrets
for z in GarageGMS_frontend.zip GarageGMS_backend.zip GarageGMS_source.zip; do
  if unzip -Z1 "$OUT/$z" | grep -E '(^|/)\.env$|(^|/)auth_state/|(^|/)private/' >/dev/null; then
    echo "STOP: $z contains a secret file"; exit 1
  fi
done
ls -lh "$OUT"
echo "Done."
