// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {byteLimit, callAsync, closeStream, readText, runCommand} from './io.js';
import {byName, checkedOutput, validPackageName} from './pacman.js';

const AUR = 'https://aur.archlinux.org';
const RPC = `${AUR}/rpc/v5/info`;
const MAX_RESPONSE = 4 * 1024 * 1024;
const argument = name => `arg%5B%5D=${encodeURIComponent(name)}`;
const validVersion = version => typeof version === 'string' && /^[!-~]{1,256}$/.test(version) &&
    !version.startsWith('-');

function* batches(names) {
    let batch = [], length = RPC.length;
    for (const name of names) {
        const size = argument(name).length + 1;
        if (batch.length === 100 || length + size > 4000) {
            yield batch;
            batch = [];
            length = RPC.length;
        }
        batch.push(name);
        length += size;
    }
    if (batch.length)
        yield batch;
}

async function getJson(session, url, cancellable) {
    const message = Soup.Message.new('GET', url);
    message.set_flags(Soup.MessageFlags.NO_REDIRECT | Soup.MessageFlags.DO_NOT_USE_AUTH_CACHE);
    message.request_headers.append('Accept', 'application/json');
    const stream = await callAsync(session, 'send', message, GLib.PRIORITY_DEFAULT, cancellable);
    try {
        if (message.status_code !== 200)
            throw new Error(`AUR returned HTTP ${message.status_code}.`);
        const headers = message.response_headers;
        if (headers.get_content_type()?.[0] !== 'application/json')
            throw new Error('AUR returned a non-JSON response.');
        const tooLarge = 'AUR response exceeded 4 MiB.';
        if (headers.get_content_length() > MAX_RESPONSE)
            throw new Error(tooLarge);
        return JSON.parse(await readText(stream, cancellable, byteLimit(MAX_RESPONSE, tooLarge)));
    } catch (error) {
        session.abort();
        throw error;
    } finally {
        await closeStream(stream);
    }
}

export class Aur {
    // A null version means the installed package is absent from the AUR.
    _versions = new Map();

    constructor(command = runCommand, request = getJson) {
        this._command = command;
        this._request = request;
    }

    async _lookup(installed, cancellable) {
        const versions = new Map([...installed.keys()].map(name => [name, null]));
        if (!installed.size)
            return versions;
        const session = new Soup.Session({user_agent: 'PackageUpdates (GNOME Shell extension)', timeout: 30});
        try {
            for (const batch of batches(installed.keys())) {
                cancellable.set_error_if_cancelled();
                const url = `${RPC}?${batch.map(argument).join('&')}`;
                const data = await this._request(session, url, cancellable);
                if (data?.version !== 5 || data.type !== 'multiinfo' || !Array.isArray(data.results) ||
                    data.resultcount !== data.results.length || data.results.length > batch.length)
                    throw new Error('AUR returned an invalid package response.');
                for (const item of data.results) {
                    if (!item || !batch.includes(item.Name) || versions.get(item.Name) !== null ||
                        !validVersion(item.Version))
                        throw new Error('AUR returned invalid or duplicate package data.');
                    versions.set(item.Name, item.Version);
                }
            }
            return versions;
        } finally {
            session.abort();
        }
    }

    async getUpdates({local = false, cancellable = null} = {}) {
        // One deadline covers the full scan, not just individual commands or requests.
        const scan = new Gio.Cancellable();
        let timedOut = false;
        let timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 120, () => {
            timer = 0;
            timedOut = true;
            scan.cancel();
            return GLib.SOURCE_REMOVE;
        });
        const removeTimer = () => {
            if (timer)
                GLib.Source.remove(timer);
            timer = 0;
        };
        const cancelId = cancellable?.connect(() => {
            removeTimer();
            scan.cancel();
        });
        try {
            const result = await this._command(['pacman', '-Qm'], {cancellable: scan});
            const stdout = checkedOutput('pacman -Qm', result, 1);
            const installed = new Map();
            for (const line of stdout ? stdout.split('\n') : []) {
                const match = /^(\S+) (\S+)$/.exec(line);
                if (!match || !validPackageName(match[1]) || !validVersion(match[2]) || installed.has(match[1]))
                    throw new Error('pacman -Qm returned unrecognized or duplicate package data.');
                installed.set(match[1], match[2]);
            }
            const versions = local ? this._versions : await this._lookup(installed, scan);
            const packages = [];
            for (const [name, current] of installed) {
                const version = versions.get(name);
                if (version === undefined)
                    throw new Error('AUR metadata is not cached for all installed packages; refresh now.');
                if (version === null || current === version)
                    continue;
                const comparison = checkedOutput('vercmp', await this._command(
                    ['vercmp', current, version], {cancellable: scan}));
                if (!/^-?\d+$/.test(comparison))
                    throw new Error('vercmp returned an invalid comparison.');
                if (Number(comparison) < 0) {
                    packages.push({name, detail: `${name} ${current} → ${version}`,
                        url: `${AUR}/packages/${encodeURIComponent(name)}`});
                }
            }
            scan.set_error_if_cancelled();
            if (!local)
                this._versions = versions;
            return packages.sort(byName);
        } catch (error) {
            if (timedOut)
                throw new Error('AUR check timed out.');
            throw error;
        } finally {
            removeTimer();
            if (cancelId)
                cancellable.disconnect(cancelId);
        }
    }
}
