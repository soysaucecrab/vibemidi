#!/bin/sh
# Downloads the solo violin samples of VSCO 2 Community Edition (CC0, https://github.com/sgossner/VSCO-2-CE)
# into samples/vsco2ce/ (git-ignored). About 136 MB. Needs curl and python3.
set -e
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEST="$ROOT/samples/vsco2ce"
REPO="sgossner/VSCO-2-CE"
FOLDER="${1:-Strings/Solo Violin}"
mkdir -p "$DEST"
curl -sfL "https://api.github.com/repos/$REPO/git/trees/HEAD?recursive=1" \
  | python3 -c "import json,sys; folder=sys.argv[1]; [print(t['path']) for t in json.load(sys.stdin)['tree'] if t['type']=='blob' and t['path'].startswith(folder + '/') and t['path'].lower().endswith('.wav')]" "$FOLDER" \
  > "$DEST/.files"
COUNT=$(wc -l < "$DEST/.files" | tr -d ' ')
echo "fetching $COUNT files of $FOLDER" >&2
while IFS= read -r path; do
  out="$DEST/$path"
  [ -s "$out" ] && continue
  mkdir -p "$(dirname "$out")"
  url="https://raw.githubusercontent.com/$REPO/HEAD/$(python3 -c "import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1]))" "$path")"
  curl -sfL -o "$out" "$url"
done < "$DEST/.files"
echo "done: $DEST/$FOLDER" >&2
