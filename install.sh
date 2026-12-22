#!/bin/sh
# Served at https://groupchat.sh/install
# Takes a package file instead, to try out a version that is not released.
# In braces, so that nothing runs if the download is cut short.
{
set -e
if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 4) ? 0 : 1)' 2>/dev/null; then
  echo "groupchat needs Node 22.4 or newer: https://nodejs.org" >&2
  exit 1
fi

# npm's own folder often needs admin rights. Then use the one in the home folder.
can_write() {
  dir=$1
  while [ ! -e "$dir" ]; do dir=$(dirname "$dir"); done
  [ -w "$dir" ]
}
prefix=$(npm prefix -g)
if ! can_write "$prefix/lib/node_modules" || ! can_write "$prefix/bin"; then prefix="$HOME/.local"; fi
npm install -g --prefix "$prefix" "${1:-groupchat.sh@latest}" --no-audit --no-fund

start() {
  printf '\n✓ groupchat is installed. To start it, %s:\n\n    groupchat\n\n' "$1"
}

case ":$PATH:" in
  *":$prefix/bin:"*) start "go to a project folder and type"; exit ;;
esac
case "${SHELL##*/}-$(uname -s)" in
  zsh-*) profile="${ZDOTDIR:-$HOME}/.zshrc" ;;
  bash-Darwin)
    # Bash only reads the first of these, so a new one would hide the others.
    profile="$HOME/.bash_profile"
    for file in .profile .bash_login .bash_profile; do
      if [ -e "$HOME/$file" ]; then profile="$HOME/$file"; fi
    done ;;
  bash-*) profile="$HOME/.bashrc" ;;
  fish-*) profile="${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish" ;;
  *) profile="$HOME/.profile" ;;
esac
line="export PATH=\"$prefix/bin:\$PATH\""
mkdir -p "$(dirname "$profile")"
grep -qsF "$line" "$profile" || printf '\n%s\n' "$line" >> "$profile"
echo "Added groupchat to your PATH in $profile."
start "open a new terminal window, go to a project folder and type"
}
