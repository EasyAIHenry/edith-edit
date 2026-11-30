#!/usr/bin/env bash
# Edith edit installer for Mac.
#   curl -fsSL https://raw.githubusercontent.com/EasyAIHenry/edith-edit/main/install.sh | bash
# What it does, in order (read it before you run it; that is good practice for any one-line installer):
#   1. checks for Homebrew (asks before installing it if it is missing)
#   2. installs ffmpeg, whisper-cpp and node with Homebrew if you don't have them
#   3. downloads Edith edit into ~/.edith-edit (no sudo, nothing outside your home folder except the brew packages)
#   4. downloads the speech model from the official whisper.cpp page and checks its fingerprint
#   5. adds the "edith-edit" command and opens the app in your browser
# Nothing here uploads anything. The app runs on this Mac only.
set -euo pipefail

REPO="EasyAIHenry/edith-edit"
BRANCH="${EDITH_BRANCH:-main}"
HOME_DIR="${EDITH_HOME:-$HOME/.edith-edit}"
# The model the app was built and tested with (1.6 GB). EDITH_SMALL=1 takes a smaller English-only one (490 MB)
# that is quicker to download and spells names less well.
if [[ -n "${EDITH_SMALL:-}" ]]; then
  MODEL="ggml-small.en.bin";        MODEL_SHA="c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d"; MODEL_SIZE="490 MB"
else
  MODEL="ggml-large-v3-turbo.bin";  MODEL_SHA="1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69"; MODEL_SIZE="1.6 GB"
fi
MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$MODEL"

say()  { printf "\033[1;36m›\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m!\033[0m %s\n" "$*"; }
die()  { printf "\033[1;31m✗\033[0m %s\n" "$*" >&2; exit 1; }
ask()  { local a; read -r -p "$1 [y/N] " a </dev/tty || true; [[ "$a" =~ ^[Yy] ]]; }

[[ "$(uname -s)" == "Darwin" ]] || die "Edith edit runs on Mac only for now."

echo
echo "  Edith edit: drop your raw takes in, watch them get edited, change anything after. Runs on your Mac."
echo

# 1. Homebrew
if ! command -v brew >/dev/null 2>&1; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [[ -x "$b" ]] && eval "$("$b" shellenv)"; done
fi
if ! command -v brew >/dev/null 2>&1; then
  warn "Homebrew (the Mac package manager from brew.sh) is not installed. Edith edit uses it to get ffmpeg and whisper."
  ask "Install Homebrew now? It will ask for your Mac password." || die "Install Homebrew from https://brew.sh, then run this again."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" </dev/tty
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [[ -x "$b" ]] && eval "$("$b" shellenv)"; done
  command -v brew >/dev/null 2>&1 || die "Homebrew did not install. Try again from https://brew.sh."
fi

# 2. the three tools
need=()
command -v ffmpeg >/dev/null 2>&1 || need+=(ffmpeg)
command -v whisper-cli >/dev/null 2>&1 || need+=(whisper-cpp)
if command -v node >/dev/null 2>&1; then
  v="$(node -p 'process.versions.node.split(".")[0]')"; (( v >= 22 )) || need+=(node)
else need+=(node); fi
if (( ${#need[@]} )); then
  say "Installing ${need[*]} with Homebrew (a few minutes the first time)…"
  brew install "${need[@]}"
else
  say "ffmpeg, whisper and node are already here."
fi

# 3. the app
[[ -n "$HOME_DIR" && "$HOME_DIR" != "/" && "$HOME_DIR" != "$HOME" ]] || die "Odd install folder: $HOME_DIR"
say "Downloading Edith edit into $HOME_DIR"
mkdir -p "$HOME_DIR/models"; chmod 700 "$HOME_DIR"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
if [[ -n "${EDITH_SOURCE:-}" ]]; then mkdir "$tmp/src"; cp -R "$EDITH_SOURCE"/. "$tmp/src"
else curl -fsSL "https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz" -o "$tmp/app.tgz"; mkdir "$tmp/src"; tar -xzf "$tmp/app.tgz" -C "$tmp/src" --strip-components 1; fi
[[ -f "$tmp/src/server/index.mjs" ]] || die "The download is not Edith edit. Nothing was changed."
rm -rf "$HOME_DIR/app"; mv "$tmp/src" "$HOME_DIR/app"

# 4. the speech model, checked against the fingerprint published on huggingface.co
check() { [[ -f "$1" ]] && [[ "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$MODEL_SHA" ]]; }
if check "$HOME_DIR/models/$MODEL"; then say "Speech model already downloaded."
else
  say "Downloading the speech model ($MODEL_SIZE, one time)…"
  curl -fL --progress-bar "$MODEL_URL" -o "$HOME_DIR/models/$MODEL.part"
  check "$HOME_DIR/models/$MODEL.part" || { rm -f "$HOME_DIR/models/$MODEL.part"; die "The model download did not match its fingerprint. Run the installer again."; }
  mv "$HOME_DIR/models/$MODEL.part" "$HOME_DIR/models/$MODEL"
fi

# 5. the command
mkdir -p "$HOME_DIR/bin"
cat > "$HOME_DIR/bin/edith-edit" <<LAUNCH
#!/usr/bin/env bash
# Opens Edith edit. If it is already running, this only brings its page up.
export EDITH_WHISPER_MODEL="\${EDITH_WHISPER_MODEL:-$HOME_DIR/models/$MODEL}"
port="\${EDITH_PORT:-4317}"
if curl -fs -m 2 -o /dev/null "http://127.0.0.1:\$port/"; then open "http://127.0.0.1:\$port/"; exit 0; fi
cd "$HOME_DIR/app" && EDITH_OPEN=1 exec node server/index.mjs "\$@"
LAUNCH
chmod +x "$HOME_DIR/bin/edith-edit"
link="$(brew --prefix)/bin/edith-edit"
if [[ -z "${EDITH_NO_LINK:-}" ]]; then ln -sf "$HOME_DIR/bin/edith-edit" "$link"; fi

have_browser=""
for a in "Google Chrome" "Microsoft Edge" "Brave Browser" "Chromium"; do [[ -d "/Applications/$a.app" ]] && have_browser=1; done
[[ -n "$have_browser" ]] || warn "No Chrome, Edge or Brave was found. Edith edit still works, but captions come as a separate .srt file instead of being burned into the video."

echo
say "Done. To open Edith edit any time, type:  edith-edit"
say "Leave that Terminal window open while you edit. Close it (or press Control-C) to stop the app."
say "Your projects are saved in ~/Movies/Edith edit. To remove the app: rm -rf \"$HOME_DIR\" \"$link\""
echo
[[ -n "${EDITH_NO_START:-}" ]] || exec "$HOME_DIR/bin/edith-edit"
