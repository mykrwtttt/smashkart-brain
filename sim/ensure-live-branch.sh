#!/usr/bin/env bash
# Ensure the orphan `live-data` branch exists. Each shard publishes only
# its own live/shard-N.json there via the Contents API (sole writer per
# file, so 20 runners never collide). Dashboard reads raw files from it.
set -euo pipefail
if gh api "repos/${GITHUB_REPOSITORY}/branches/live-data" >/dev/null 2>&1; then
  echo "live-data branch exists"
  exit 0
fi
echo "creating orphan live-data branch"
BLOB=$(gh api "repos/${GITHUB_REPOSITORY}/git/blobs" -f content="live pod data" -f encoding=utf-8 --jq .sha)
TREE=$(gh api "repos/${GITHUB_REPOSITORY}/git/trees" \
  -f "tree[][path]=live/.gitkeep" -f "tree[][mode]=100644" \
  -f "tree[][type]=blob" -f "tree[][sha]=${BLOB}" --jq .sha)
COMMIT=$(gh api "repos/${GITHUB_REPOSITORY}/git/commits" \
  -f message="live-data branch for pod dashboard" -f "tree=${TREE}" --jq .sha)
gh api "repos/${GITHUB_REPOSITORY}/git/refs" \
  -f ref="refs/heads/live-data" -f "sha=${COMMIT}" >/dev/null
echo "live-data branch created"
