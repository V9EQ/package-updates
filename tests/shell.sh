#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

runtime=$(mktemp -d)
trap 'rm -rf "$runtime"' EXIT
export XDG_RUNTIME_DIR="$runtime" GIO_USE_VFS=local NO_AT_BRIDGE=1 LC_ALL=C.UTF-8
export XDG_DATA_HOME="$runtime/data" XDG_CACHE_HOME="$runtime/cache" XDG_CONFIG_HOME="$runtime/config"
unset WAYLAND_DISPLAY DISPLAY WAYLAND_SOCKET DBUS_SESSION_BUS_ADDRESS
ulimit -c 0

# Do not query the host's package managers or contact repositories.
mkdir -p "$runtime/bin" "$runtime/db/local"
touch "$runtime/pacman.log" "$runtime/apt-index"
cat > "$runtime/bin/package-tool" <<'EOF'
#!/bin/sh
case ${0##*/} in
    checkupdates) exit 2 ;;
    pacman) exit 1 ;;
    pacman-conf)
        case $1 in
            DBPath) echo "$XDG_RUNTIME_DIR/db" ;;
            LogFile) echo "$XDG_RUNTIME_DIR/pacman.log" ;;
        esac ;;
    apt-get)
        case $1 in
            indextargets) echo "$XDG_RUNTIME_DIR/apt-index" ;;
            --simulate) echo '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.' ;;
            *) exit 1 ;;
        esac ;;
    dnf5) echo '{}' ;;
    rpm) echo "$XDG_RUNTIME_DIR/db" ;;
    flatpak)
        if [ -f "$XDG_RUNTIME_DIR/flatpak-fails" ]; then
            echo 'fixture unavailable' >&2
            exit 1
        fi
        case $1 in
            list) echo user ;;
            --user) printf 'app/org.example.App/x86_64/stable\tflathub\n' ;;
            *) exit 1 ;;
        esac ;;
    *) exit 1 ;;
esac
EOF
chmod +x "$runtime/bin/package-tool"
for tool in checkupdates pacman pacman-conf apt-get dnf5 rpm flatpak; do
    ln -s package-tool "$runtime/bin/$tool"
done
export PATH="$runtime/bin:$PATH"

# Keep both bus types off the desktop session and disallow service activation.
cat > "$runtime/bus.conf" <<'EOF'
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <policy context="default">
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF

timeout -k 3s 30s dbus-run-session --config-file "$runtime/bus.conf" -- sh -c '
    export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
    exec gnome-shell-test-tool --headless --disable-animations --extension "$1" "$2"
' sh "$1" "$2"
