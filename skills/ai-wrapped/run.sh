#!/bin/sh
# Clear diagnostics before Node loads the Skill or its imports.
unset NODE_DEBUG NODE_DEBUG_NATIVE NODE_OPTIONS
dir=${0%/*}
[ "$dir" != "$0" ] || dir=.
exec node "$dir/run.mjs" "$@"
