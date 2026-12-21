#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# No inherited app configuration or external API keys.
exec env -i PATH="$PATH" NODE_ENV=test DATABASE_URL=sqlite::memory: node scripts/mail-oauth.cjs "$@"
