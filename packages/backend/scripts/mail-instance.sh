#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Drop inherited configuration before loading Node, ts-node or Vite.
exec env -i PATH="$PATH" NODE_ENV=test DATABASE_URL=sqlite::memory: node scripts/mail-instance.cjs "$@"
