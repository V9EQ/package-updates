# Package Updates

A GNOME Shell **48–51** extension that shows Arch Linux package updates in the top bar, with optional AUR checks.

## Installation

```sh
sudo pacman -S --needed pacman-contrib libsoup3 make nodejs
make install
```

Log out and back in, then enable the extension:

```sh
gnome-extensions enable package-updates@v9eq.github.io
```

## Usage

Open the indicator to preview updates or select **Refresh now**. If a check fails, the last successful count is marked with `*`; `!` means a count is unavailable.

[`checkupdates`](https://man.archlinux.org/man/checkupdates.8.en) uses a separate database without installing packages or changing the system database. After a Pacman upgrade the extension recounts using cached metadata. Arch derivatives are detected through `ID_LIKE` and supported on a best-effort basis.

## Settings

Choose **Open preferences** in the indicator menu.

| Setting | Effect |
| --- | --- |
| **Top bar position** | Left, center, or right (default). |
| **Check interval (minutes)** | 1–1440 minutes; 30 by default. |
| **AUR updates** | Off by default. Checks installed foreign package names against the [AUR RPC API](https://wiki.archlinux.org/title/Aurweb_RPC_interface) without an AUR helper. |

## Tests

Run `make test` for package queries, subprocesses, and log monitoring. Run `make test-shell` for an isolated Shell smoke test (requires `gnome-shell-test-tool` and `dbus-run-session`). Neither test contacts package repositories.

## Removal

```sh
gnome-extensions disable package-updates@v9eq.github.io
gnome-extensions uninstall package-updates@v9eq.github.io
```

[GPL-2.0-or-later](LICENSE)
