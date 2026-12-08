UUID := package-updates@v9eq.github.io
STAGE := $(CURDIR)/.build/extension
BUNDLE := dist/$(UUID).shell-extension.zip
EXTRA_JS := $(filter-out extension.js prefs.js,$(notdir $(wildcard src/*.js)))

.PHONY: all check test test-shell pack install clean

all: pack

check:
	@set -e; for file in src/*.js src/backends/*.js tests/*.js; do node --input-type=module --check < "$$file"; done
	node -e 'if (require("./src/metadata.json").uuid !== "$(UUID)") process.exit(1)'
	glib-compile-schemas --strict --dry-run schemas

test: check
	GIO_USE_VFS=local timeout -k 3s 30s gjs -m tests/packages.js

test-shell: pack
	sh tests/shell.sh "$(abspath $(BUNDLE))" "$(CURDIR)/tests/shell.js"

pack: check
	rm -rf "$(STAGE)"
	mkdir -p "$(STAGE)" dist
	cp -R src/. icons schemas LICENSE "$(STAGE)/"
	gnome-extensions pack --force --out-dir=dist \
		$(addprefix --extra-source=,$(EXTRA_JS)) \
		--extra-source=backends --extra-source=icons --extra-source=LICENSE "$(STAGE)"

install: pack
	gnome-extensions install --force "$(BUNDLE)"
	@echo 'Log out and back in, then run: gnome-extensions enable $(UUID)'

clean:
	rm -rf dist .build
