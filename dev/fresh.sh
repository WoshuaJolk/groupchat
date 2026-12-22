#!/bin/sh
# Try groupchat as on a new computer: `npm run fresh`. Installs this version into
# an empty home folder with no agents and no logins, and deletes it at the end.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
fresh=$(mktemp -d /tmp/groupchat-fresh.XXXXXX)
trap 'chmod -R u+w "$fresh"; rm -rf "$fresh"' EXIT
trap '' INT # ctrl-c is for what runs inside

# Only Node and npm, with npm's folder locked as after the nodejs.org installer.
mkdir -p "$fresh/bin" "$fresh/npm" "$fresh/home/my-project"
ln -s "$(command -v node)" "$fresh/bin/node"
ln -s "$(node -p 'require("fs").realpathSync(process.argv[1])' "$(command -v npm)")" "$fresh/bin/npm"
echo "prefix=$fresh/npm" > "$fresh/home/.npmrc"
chmod 555 "$fresh/npm"
(cd "$root" && npm pack --silent --pack-destination "$fresh" >/dev/null)

clean() {
  env -i HOME="$fresh/home" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh LANG="${LANG:-en_US.UTF-8}" \
    TERM="$TERM" COLORTERM="$COLORTERM" TERM_PROGRAM="$TERM_PROGRAM" PATH="$fresh/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$@"
}
# Its own Keychain, since that is where some agents keep their login.
if [ "$(uname)" = Darwin ]; then
  keychain="$fresh/home/Library/Keychains/login.keychain-db"
  mkdir -p "$fresh/home/Library/Keychains" "$fresh/home/Library/Preferences"
  clean security create-keychain -p "" "$keychain"
  clean security set-keychain-settings "$keychain" # never lock
fi
clean sh "$root/install.sh" "$fresh"/*.tgz
cd "$fresh/home/my-project"
clean /bin/zsh -ic groupchat || true
echo "Still on the new computer. Try groupchat --resume, or exit to delete it."
clean /bin/zsh -i || true
