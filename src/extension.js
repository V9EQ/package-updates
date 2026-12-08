// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Aur} from './aur.js';
import {UpdatesIndicator} from './indicator.js';
import {isArch, Pacman} from './pacman.js';

const errorDetail = error => String(error?.message || error).slice(0, 512)
    .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');

function source(title, backend) {
    return {title, backend, cancellable: backend ? new Gio.Cancellable() : null,
        items: null, error: backend ? null : 'Unsupported system'};
}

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
        const pacman = isArch() ? new Pacman() : null;
        this._aur = pacman ? new Aur() : null;
        this._states = {pacman: source('Pacman updates', pacman), aur: null};
        this._signals = [];
        for (const [key, callback] of [
            ['panel-position', () => this._placeIndicator()],
            ['refresh-interval', () => this._startTimer()],
            ['show-aur', () => this._toggleAur()],
        ])
            this._signals.push(this._settings.connect(`changed::${key}`, callback));
        if (this._aur && this._settings.get_boolean('show-aur'))
            this._states.aur = source('AUR updates', this._aur);
        this._placeIndicator();
        this._startTimer();
        if (pacman)
            this._watchUpgrades(this._states.pacman);
        this._refresh();
    }

    _toggleAur() {
        if (!this._aur || Boolean(this._states.aur) === this._settings.get_boolean('show-aur'))
            return;
        const previous = this._states.aur;
        this._states.aur = previous ? null : source('AUR updates', this._aur);
        previous?.cancellable.cancel();
        this._placeIndicator();
        this._refreshSource('aur');
    }

    async _watchUpgrades(state) {
        const {backend, cancellable} = state;
        try {
            const monitor = await backend.watchUpgrades(() => this._refresh(true), cancellable);
            if (cancellable.is_cancelled())
                monitor.destroy();
            else
                this._monitor = monitor;
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`${this.metadata.name}: database monitoring unavailable: ${errorDetail(error)}`);
        }
    }

    _placeIndicator() {
        this._indicator?.destroy();
        this._indicator = new UpdatesIndicator(this, () => this._refresh(), Object.values(this._states).filter(Boolean));
        const position = this._settings.get_string('panel-position');
        Main.panel.addToStatusArea(this.uuid, this._indicator, position === 'right' ? 0 : -1, position);
        this._indicator.render();
    }

    _startTimer() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = 0;
        if (this._states.pacman.backend) {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                this._settings.get_int('refresh-interval') * 60, () => {
                    this._refresh();
                    return GLib.SOURCE_CONTINUE;
                });
        }
    }

    _refresh(local = false) {
        this._refreshSource('pacman', local);
        this._refreshSource('aur', local);
    }

    async _refreshSource(key, local = false) {
        const state = this._states?.[key];
        if (!state?.backend)
            return;
        if (state.busy) {
            // Coalesce intervening database changes into one more cached check.
            state.pending ||= local;
            return;
        }
        const {cancellable} = state;
        state.busy = true;
        this._indicator.render();
        try {
            const items = await state.backend.getUpdates({local, cancellable});
            if (!cancellable.is_cancelled()) {
                state.items = items;
                state.error = null;
                state.updated = new Date();
            }
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                const detail = errorDetail(error);
                if (state.error !== detail)
                    console.warn(`${this.metadata.name}: ${key} sync failed: ${detail}`);
                state.error = detail;
            }
        } finally {
            if (!cancellable.is_cancelled()) {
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
        this._monitor?.destroy();
        this._monitor = null;
        for (const state of Object.values(this._states ?? {}))
            state?.cancellable?.cancel();
        this._states = null;
        this._aur = null;
        for (const id of this._signals ?? [])
            this._settings.disconnect(id);
        this._signals = null;
        this._settings = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
