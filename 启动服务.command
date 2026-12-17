#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec fnm exec --using="$(cat .node-version)" npm start
