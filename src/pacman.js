// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {byteLimit, callAsync, closeStream, readText, runCommand} from './io.js';

const PACKAGE_NAME = /^[a-zA-Z0-9@_+][a-zA-Z0-9@_.+-]{0,254}$/;
export const validPackageName = name => PACKAGE_NAME.test(name);
export const byName = (a, b) => a.name.localeCompare(b.name);

export function isArch(getInfo = GLib.get_os_info) {
    return getInfo('ID') === 'arch' || (getInfo('ID_LIKE') ?? '').split(/\s+/).includes('arch');
}

export function checkedOutput(command, {stdout, stderr, status}, emptyStatus) {
    if (status === emptyStatus && !stdout.trim() && !stderr.trim())
        return '';
    if (status !== 0 || stderr.trim())
        throw new Error(stderr.trim() || `${command} failed (exit ${status}).`);
    return stdout.trim();
}

export class Pacman {
    constructor(command = runCommand, cacheDir = GLib.get_user_cache_dir()) {
        this._command = command;
        this._database = GLib.build_filenamev([cacheDir, 'package-updates', 'checkupdates']);
    }

    async getUpdates({local = false, cancellable = null} = {}) {
        let stdout;
        if (local) {
            // Read the existing checkupdates cache without synchronizing repositories.
            for (const dir of ['local', 'sync']) {
                if (!GLib.file_test(`${this._database}/${dir}`, GLib.FileTest.IS_DIR))
                    throw new Error('checkupdates database is not cached; refresh now.');
            }
            const result = await this._command(
                ['pacman', '--color', 'never', '-Qu', '--dbpath', this._database], {cancellable});
            stdout = checkedOutput('pacman -Qu', result, 1);
        } else {
            const result = await this._command(['checkupdates', '--nocolor'], {
                cancellable, env: {CHECKUPDATES_DB: this._database},
            });
            stdout = checkedOutput('checkupdates', result, 2);
        }
        const packages = [];
        const seen = new Set();
        for (const line of stdout ? stdout.split('\n') : []) {
            const match = /^(\S+) [!-~]{1,256} -> [!-~]{1,256}( \[ignored\])?$/.exec(line);
            if (!match || !validPackageName(match[1]) || seen.has(match[1]))
                throw new Error('Pacman returned unrecognized or duplicate update data.');
            seen.add(match[1]);
            if (!match[2])
                packages.push({name: match[1], detail: line});
        }
        return packages.sort(byName);
    }

    async watchUpgrades(onUpgrade, cancellable) {
        const path = async key => {
            const result = await this._command(['pacman-conf', key], {cancellable});
            const value = checkedOutput(`pacman-conf ${key}`, result);
            if (value.includes('\n') || !GLib.path_is_absolute(value))
                throw new Error(`Could not determine pacman ${key}.`);
            return value;
        };
        const [db, log] = await Promise.all([path('DBPath'), path('LogFile')]);
        cancellable?.set_error_if_cancelled();
        return new PacmanMonitor(db, log, onUpgrade);
    }
}

const LOG_ATTRIBUTES = 'standard::type,standard::size,id::file';
const LOG_LIMIT = 1024 * 1024;
const UPGRADE = /^\[[^\]\r\n]+\] \[ALPM\] upgraded \S+ \(\S+ -> \S+\)$/m;
const notFound = error => error.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND);

export class PacmanMonitor {
    _cancellable = new Gio.Cancellable();
    _monitors = [];
    _offset = 0;

    constructor(database, log, onUpgrade) {
        this._log = Gio.File.new_for_path(log);
        this._lock = Gio.File.new_for_path(`${database}/db.lck`);
        this._onUpgrade = onUpgrade;
        try {
            // Ignore upgrades logged before startup.
            try {
                this._rememberEnd(this._log.query_info(LOG_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null));
            } catch (error) {
                if (!notFound(error))
                    throw error;
            }
            this._watch(this._log, () => {
                this._pending = true;
                this._schedule();
            });
            this._watch(this._lock, () => this._schedule());
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    _watch(file, onChange) {
        const monitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
        this._monitors.push([monitor, monitor.connect('changed', onChange)]);
    }

    _rememberEnd(info) {
        if (info.get_file_type() !== Gio.FileType.REGULAR)
            throw new Error('Pacman LogFile is not a regular file.');
        this._logId = info.get_attribute_string('id::file');
        this._offset = info.get_size();
    }

    async _readUpgrades() {
        const stream = await callAsync(this._log, 'read', GLib.PRIORITY_DEFAULT, this._cancellable);
        try {
            const previousId = this._logId;
            const previousOffset = this._offset;
            this._rememberEnd(stream.query_info(LOG_ATTRIBUTES, this._cancellable));
            // A replaced or truncated file starts a new log.
            const start = this._logId === previousId && this._offset >= previousOffset ? previousOffset : 0;
            if (start === this._offset)
                return false;
            const message = 'Pacman log changes exceeded 1 MiB.';
            if (this._offset - start > LOG_LIMIT)
                throw new Error(message);
            stream.seek(start, GLib.SeekType.SET, this._cancellable);
            const text = await readText(stream, this._cancellable, byteLimit(LOG_LIMIT, message));
            const end = text.lastIndexOf('\n') + 1;
            // Keep a partial last line for the next notification.
            this._offset = stream.tell() - new TextEncoder().encode(text.slice(end)).length;
            return UPGRADE.test(text.slice(0, end));
        } finally {
            await closeStream(stream);
        }
    }

    _schedule() {
        if (!this._pending || this._reading || this._timer || this._cancellable.is_cancelled())
            return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 750, () => {
            this._timer = 0;
            if (!this._lock.query_exists(null))
                this._checkLog();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _checkLog() {
        this._pending = false;
        this._reading = true;
        try {
            const upgraded = await this._readUpgrades();
            this._upgraded ||= upgraded;
            this._logError = null;
        } catch (error) {
            if (!notFound(error) && !this._cancellable.is_cancelled() && this._logError !== error.message) {
                this._logError = error.message;
                console.warn(`Package Updates: could not read pacman log: ${error.message}`);
            }
        } finally {
            this._reading = false;
        }
        if (this._cancellable.is_cancelled())
            return;
        if (this._lock.query_exists(null)) {
            this._pending = true;
        } else if (this._pending) {
            this._schedule();
        } else if (this._upgraded) {
            this._upgraded = false;
            this._onUpgrade();
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = 0;
        for (const [monitor, signal] of this._monitors) {
            monitor.disconnect(signal);
            monitor.cancel();
        }
        this._monitors = [];
    }
}
