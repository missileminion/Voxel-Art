#!/bin/bash
# Double-click on a Mac: fetches the latest version, starts the game and opens it in your browser.
cd "$(dirname "$0")" || exit 1
echo "Checking for updates..."
git pull --ff-only --quiet || echo "Could not update (offline, or files were changed here). Starting the version you have."
exec python3 tools/serve.py
