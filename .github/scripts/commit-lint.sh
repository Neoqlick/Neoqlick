#!/bin/sh
# Conventional Commits check for a pull request: every non-merge commit in BASE..HEAD must have a
# subject of the form  type(scope)!: description  with a known type.
#   BASE=<sha> HEAD=<sha> sh .github/scripts/commit-lint.sh
set -eu

BASE="${BASE:?set BASE}"
HEAD="${HEAD:?set HEAD}"

types='feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert'
pattern="^($types)(\\([a-z0-9._/,-]+\\))?!?: [^[:space:]].*"

failed=0
count=0
for sha in $(git rev-list --no-merges "$BASE..$HEAD"); do
  count=$((count + 1))
  subject="$(git log -1 --format=%s "$sha")"
  if ! printf '%s\n' "$subject" | grep -Eq "$pattern"; then
    echo "::error::$sha: \"$subject\" is not a Conventional Commit (type(scope): description; types: $types)"
    failed=1
  fi
done

if [ "$failed" = 1 ]; then
  echo "Reword these commits (git commit --amend for the last one, an interactive rebase for older ones) and push again."
  exit 1
fi
echo "$count commit(s) follow Conventional Commits."
