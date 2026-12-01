#!/usr/bin/env bash
# Publishes dist/ (the game) plus java-port/ (the old CheerpJ experiment) to the gh-pages branch.
# Usage: npm run build && bash scripts/deploy-pages.sh
set -euo pipefail
root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
git -C "$root" fetch -q --depth 1 origin gh-pages
git -C "$root" worktree add -q "$tmp" FETCH_HEAD
git -C "$tmp" switch -q -C gh-pages
find "$tmp" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -R "$root/dist/." "$tmp/"
mkdir -p "$tmp/java-port" && cp -R "$root/java-port/." "$tmp/java-port/"
touch "$tmp/.nojekyll"
git -C "$tmp" add -A
git -C "$tmp" commit -q -m "Deploy $(git -C "$root" rev-parse --short HEAD)" || echo "nothing to deploy"
git -C "$tmp" push -q origin gh-pages
git -C "$root" worktree remove --force "$tmp"
echo "deployed"
