#!/bin/sh
# Downloads POP909-CL (MIT, https://github.com/AndyWeasley2004/POP909-CL-Dataset) for `npm run cli -- eval-analysis`.
# The songs are pop compositions: keep the data out of the repository (eval/data is git-ignored).
set -eu
DEST="${1:-eval/data/pop909-cl}"
URL="https://raw.githubusercontent.com/AndyWeasley2004/POP909-CL-Dataset/main/POP909_processed.zip"
mkdir -p "$DEST"
curl -fL --max-time 300 -o "$DEST/POP909_processed.zip" "$URL"
unzip -q -o "$DEST/POP909_processed.zip" -d "$DEST"
find "$DEST" -name "*.mid" | head -1 | xargs dirname
