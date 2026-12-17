UUID := defer-authentication-popup@gnpaone.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: all build install uninstall clean pot lint check

all: build

build:
	rm -f $(BUNDLE)
	gnome-extensions pack . \
		--force \
		--podir=po \
		--gettext-domain=$(UUID) \
		--extra-source=lib \
		--extra-source=shared \
		--extra-source=icons \
		--extra-source=LICENSE

install: build
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

pot:
	bash ./scripts/update-pot.sh

lint:
	npx eslint .

check:
	python3 -c "import json; json.load(open('metadata.json'))"
	glib-compile-schemas --strict --dry-run schemas/
	@for f in extension.js prefs.js lib/*.js shared/*.js; do node --check "$$f"; done
	@echo "All syntax and schema checks passed."

clean:
	rm -rf $(BUNDLE) locale/ schemas/gschemas.compiled
