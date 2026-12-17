#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
POT_FILE="$ROOT_DIR/po/messages.pot"

mkdir -p "$ROOT_DIR/po"

cd "$ROOT_DIR"

xgettext \
    --from-code=UTF-8 \
    --language=JavaScript \
    --keyword=_ \
    --keyword=N_ \
    --keyword=C_:1c,2 \
    --keyword=NC_:1c,2 \
    --keyword=ngettext:1,2 \
    --keyword=gettext \
    --keyword=pgettext:1c,2 \
    --package-name="defer-authentication-popup" \
    --output="$POT_FILE" \
    extension.js prefs.js lib/*.js shared/*.js

xgettext \
    --join-existing \
    --from-code=UTF-8 \
    --output="$POT_FILE" \
    schemas/*.gschema.xml

msgfmt -o /dev/null "$POT_FILE"

shopt -s nullglob
for po_file in po/*.po; do
    echo "Updating $po_file..."
    msgmerge --backup=off -U "$po_file" "$POT_FILE"
    if grep -q "#, fuzzy" "$po_file"; then
        echo "WARNING: $po_file has fuzzy translations"
    fi
done

echo "Generated $POT_FILE"
