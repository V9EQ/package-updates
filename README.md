# Package Updates

A GNOME Shell **48–51** extension that shows available package updates in the top bar on Arch Linux, Ubuntu, Debian, and Fedora Workstation.

## Installation

From a checkout, run `make install`. This requires GNU Make, Node.js, GNU coreutils, GJS, the GLib schema tools, `gnome-extensions`, and libsoup 3 with its introspection data. Install the package tools for your system:

| System | Package tools |
| --- | --- |
| Arch Linux | `pacman` and [`pacman-contrib`](https://man.archlinux.org/man/checkupdates.8.en) |
| Ubuntu / Debian | [`apt`](https://manpages.debian.org/trixie/apt/apt-get.8.en.html) |
| Fedora Workstation | `rpm` and [DNF5 with `check-upgrade --json`](https://dnf5.readthedocs.io/en/latest/commands/check-upgrade.8.html) |

Log out and back in, then enable the extension:

```sh
gnome-extensions enable package-updates@v9eq.github.io
```

## Usage

Open the indicator to preview updates or select **Refresh now**. If a check fails, the last successful count is marked with `*`; `!` means a count is unavailable.

The extension checks for updates but never installs them. Arch refreshes a separate package database and reuses it for recounts after upgrades. DNF5 follows its cache policy. APT simulates an upgrade using existing indexes; changing the check interval does not refresh them. Snap and image-based system updates are not supported.

## Settings

Choose **Open preferences** in the indicator menu.

| Setting | Effect |
| --- | --- |
| **Top bar position** | Left, center, or right (default). |
| **Check interval (minutes)** | 1–1440 minutes; 30 by default. |
| **Flatpak updates** | Include [Flatpak](https://docs.flatpak.org/en/latest/flatpak-command-reference.html) apps and runtimes when installed, even without a native package backend. Off by default. |
| **AUR updates** | On Arch-based systems, check published AUR versions without a helper. Off by default; sends installed foreign package names to the [AUR RPC API](https://wiki.archlinux.org/title/Aurweb_RPC_interface). |

## Tests

Run `make test` for backend, subprocess, and database monitor checks, or `make test-shell` for an isolated Shell smoke test (requires `gnome-shell-test-tool` and `dbus-run-session`). The tests use fixtures and do not contact package repositories.

## Removal

```sh
gnome-extensions disable package-updates@v9eq.github.io
gnome-extensions uninstall package-updates@v9eq.github.io
```

[GPL-2.0-or-later](LICENSE)
