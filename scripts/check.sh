#!/usr/bin/env bash
# The checks CI runs. Once, before the first time: npm ci --prefix tests
# They cover tracked files, so `git add` new ones first.
set -uo pipefail
cd "$(dirname "$0")/.."
failed=0

# Compared with an empty tree, so every file is checked, not only the diff.
git diff --check "$(git hash-object -t tree /dev/null)" || failed=1

while IFS= read -r -d '' file; do
  node --input-type=module --check < "$file" || { echo "Bad syntax: $file"; failed=1; }
done < <(git ls-files -z '*.js' '*.mjs')

while IFS= read -r -d '' file; do
  node -e 'JSON.parse(require("fs").readFileSync(0, "utf8"))' < "$file" ||
    { echo "Bad JSON: $file"; failed=1; }
done < <(git ls-files -z '*.json')

node --test tests/*.test.js || failed=1

[ "$failed" = 0 ] && echo "All checks passed."
exit "$failed"
