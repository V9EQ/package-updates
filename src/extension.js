// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UpdatesIndicator} from './indicator.js';
import {PackageSources} from './packages.js';

const OPTIONAL_SOURCES = {aur: 'AUR updates', flatpak: 'Flatpak updates'};
const errorDetail = error => String(error?.message || error).slice(0, 512)
    .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');
const sourceState = (backend, title, error = null) =>
    ({backend, title, error, items: null, updated: null, busy: false, pending: false});

export default class PackageUpdatesExtension extends Extension {
    enable() {
        try {
            this._enable();
        } catch (error) {
            this.disable();
            throw error;
        }
    }

    _enable() {
        this._settings = this.getSettings();
        this._packages = new PackageSources();
        const {native, reason} = this._packages;
        this._states = {updates: sourceState(native, native?.updatesTitle ?? 'Package updates', reason)};
        if (reason)
            console.warn(`${this.metadata.name}: ${reason}`);
        this._settingsSignals = [];
        const connect = (key, callback) =>
            this._settingsSignals.push(this._settings.connect(`changed::${key}`, callback));
        connect('panel-position', () => this._placeIndicator());
        connect('refresh-interval', () => this._startTimer());
        for (const key of Object.keys(OPTIONAL_SOURCES)) {
            connect(`show-${key}`, () => this._onSourceChanged(key));
            this._states[key] = this._optionalSource(key);
        }
        this._placeIndicator();
        this._startTimer();
        this._watchPackageChanges();
        this._refresh();
    }

    _optionalSource(key) {
        const backend = this._packages[key];
        return backend && this._settings.get_boolean(`show-${key}`)
            ? sourceState(backend, OPTIONAL_SOURCES[key]) : null;
    }

    _onSourceChanged(key) {
        const next = this._optionalSource(key);
        if (Boolean(next) === Boolean(this._states[key]))
            return;
        this._states[key]?.backend.cancel();
        this._states[key] = next;
        this._placeIndicator();
        this._refreshSource(key);
    }

    async _watchPackageChanges() {
        const packages = this._packages;
        if (!packages.native)
            return;
        try {
            const monitor = await packages.native.watchChanges(() => {
                if (this._packages === packages) {
                    this._refreshSource('updates', true);
                    this._refreshSource('aur', true);
                }
            });
            if (this._packages === packages)
                this._monitor = monitor;
            else
                monitor.destroy();
        } catch (error) {
            if (this._packages === packages)
                console.warn(`${this.metadata.name}: database monitoring unavailable: ${errorDetail(error)}`);
        }
    }

    _placeIndicator() {
        this._indicator?.destroy();
        this._indicator = new UpdatesIndicator(this, () => this._refresh(),
            Object.values(this._states).filter(Boolean));
        const position = this._settings.get_string('panel-position');
        Main.panel.addToStatusArea(this.uuid, this._indicator, position === 'right' ? 0 : -1, position);
        this._indicator.render();
    }

    _startTimer() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_int('refresh-interval') * 60, () => {
                this._refresh();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _refresh() {
        for (const key of Object.keys(this._states ?? {}))
            this._refreshSource(key);
    }

    async _refreshSource(key, local = false) {
        const state = this._states?.[key];
        if (!state?.backend)
            return;
        if (state.busy) {
            // Read again after a database change instead of dropping the event.
            state.pending ||= local;
            return;
        }
        const isCurrent = () => this._states?.[key] === state;
        state.busy = true;
        this._indicator.render();
        try {
            const items = await state.backend.getUpdates({local});
            if (isCurrent()) {
                state.items = items;
                state.error = null;
                state.updated = new Date();
            }
        } catch (error) {
            if (!isCurrent())
                return;
            // Keep the last good count visible and log each distinct error once.
            const detail = errorDetail(error);
            if (state.error !== detail)
                console.warn(`${this.metadata.name}: ${key} sync failed: ${detail}`);
            state.error = detail;
        } finally {
            if (isCurrent()) {
                state.busy = false;
                this._indicator.render();
                if (state.pending) {
                    state.pending = false;
                    this._refreshSource(key, true);
                }
            }
        }
    }

    disable() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = 0;
        for (const id of this._settingsSignals ?? [])
            this._settings.disconnect(id);
        this._settingsSignals = null;
        this._states = null;
        this._monitor?.destroy();
        this._monitor = null;
        this._packages?.destroy();
        this._packages = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
