#!/bin/sh
# Node can print module paths before it evaluates the first line of JavaScript.
unset NODE_DEBUG NODE_DEBUG_NATIVE NODE_OPTIONS
dir=${0%/*}
[ "$dir" != "$0" ] || dir=.
exec node "$dir/ai-wrapped.mjs" --caller host-agent "$@"
