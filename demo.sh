#!/bin/sh
# Start the demo, or continue it after a stop. See START.md.
exec sh "$(dirname "$0")/scripts/demo.sh" start "$@"
