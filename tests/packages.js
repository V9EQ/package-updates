// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Aur} from '../src/aur.js';
import {runCommand} from '../src/io.js';
import {isArch, Pacman, PacmanMonitor} from '../src/pacman.js';
import {assert, equal, rejects, sleep, waitFor} from './helpers.js';

const tmp = GLib.dir_make_tmp('package-updates-test-XXXXXX');
const path = (...parts) => GLib.build_filenamev([tmp, ...parts]);
const result = (stdout = '', status = 0, stderr = '') => ({stdout, stderr, status});

function testDetection() {
    const detect = info => isArch(key => info[key]);
    assert(detect({ID: 'arch'}), 'Arch must be supported');
    assert(detect({ID: 'derivative', ID_LIKE: 'linux  arch'}), 'Arch derivative must be supported');
    assert(!detect({ID: 'other', ID_LIKE: 'archlike'}), 'ID_LIKE must match a whole token');
    assert(!detect({ID: 'ubuntu', ID_LIKE: 'debian'}), 'Non-Arch systems must not query pacman');
}

async function testPacman() {
    const cache = path('cache', 'package-updates', 'checkupdates');
    let response = result('zeta 1 -> 2\nalpha 3 -> 4\nignored 1 -> 2 [ignored]\n');
    const pacman = new Pacman(async (argv, options) => {
        if (argv[0] === 'checkupdates') {
            equal(argv, ['checkupdates', '--nocolor']);
            equal(options.env.CHECKUPDATES_DB, cache);
        } else {
            equal(argv, ['pacman', '--color', 'never', '-Qu', '--dbpath', cache]);
        }
        return response;
    }, path('cache'));
    equal((await pacman.getUpdates()).map(item => item.name), ['alpha', 'zeta']);
    response = result('', 2);
    equal(await pacman.getUpdates(), []);
    response = result('', 2, 'mirror unavailable');
    await rejects(() => pacman.getUpdates(), /mirror unavailable/);
    response = result('foo 1 -> 2 [ignored]\nfoo 1 -> 3\n');
    await rejects(() => pacman.getUpdates(), /duplicate/);
    await rejects(() => pacman.getUpdates({local: true}), /not cached/);
    for (const directory of ['local', 'sync'])
        GLib.mkdir_with_parents(`${cache}/${directory}`, 0o700);
    response = result('', 1);
    equal(await pacman.getUpdates({local: true}), []);
}

async function testAur() {
    let requests = 0;
    let installed = 'aur+tool 1\nlocal-only 1\n';
    let packages = [{Name: 'aur+tool', Version: '2'}];
    const aur = new Aur(async (argv, {cancellable}) => {
        cancellable.set_error_if_cancelled();
        if (argv[0] === 'pacman') {
            equal(argv, ['pacman', '-Qm']);
            return result(installed);
        }
        equal(argv, ['vercmp', '1', '2']);
        return result('-1\n');
    }, async (_session, url) => {
        requests++;
        equal(url, 'https://aur.archlinux.org/rpc/v5/info?arg%5B%5D=aur%2Btool&arg%5B%5D=local-only');
        return {version: 5, type: 'multiinfo', resultcount: packages.length, results: packages};
    });
    const expected = [{name: 'aur+tool', detail: 'aur+tool 1 → 2',
        url: 'https://aur.archlinux.org/packages/aur%2Btool'}];
    equal(await aur.getUpdates(), expected);
    packages = [{...packages[0], Version: '3'}, packages[0]];
    await rejects(() => aur.getUpdates(), /duplicate/);
    equal(await aur.getUpdates({local: true}), expected);
    installed = installed.replace('aur+tool 1', 'aur+tool 2');
    equal(await aur.getUpdates({local: true}), []);
    installed += 'new-package 1\n';
    await rejects(() => aur.getUpdates({local: true}), /not cached/);
    equal(requests, 2);

    const cancellable = new Gio.Cancellable();
    cancellable.cancel();
    await rejects(() => aur.getUpdates({cancellable}), /cancel/i);
    equal(requests, 2);
}

async function testCommands() {
    equal(await runCommand(['sh', '-c', 'printf "%s" "$1"; printf diagnostic >&2; exit 7', 'fixture', 'a; b']),
        result('a; b', 7, 'diagnostic'));
    await rejects(() => runCommand(['head', '-c', '8388609', '/dev/zero']), /output exceeded/);

    const cancellable = new Gio.Cancellable();
    const running = runCommand(['sh', '-c', ': > "$1"; exec sleep 120', 'fixture', path('ready')], {cancellable});
    try {
        await waitFor(() => GLib.file_test(path('ready'), GLib.FileTest.EXISTS), 'subprocess startup');
    } finally {
        cancellable.cancel();
        await rejects(() => running, /cancelled/);
    }
    await rejects(() => runCommand(['true'], {cancellable}), /cancel/i);
}

async function testMonitor() {
    const log = path('pacman.log');
    const lock = path('db.lck');
    const line = (minute, action) => `[2026-01-01T00:${minute}:00+0000] [ALPM] ${action}\n`;
    GLib.file_set_contents(log, line('00', 'upgraded foo (1 -> 2)'));
    let checks = 0;
    const monitor = new PacmanMonitor(tmp, log, () => checks++);
    const append = text => {
        const stream = Gio.File.new_for_path(log).append_to(Gio.FileCreateFlags.NONE, null);
        stream.write_all(new TextEncoder().encode(text), null);
        stream.close(null);
    };
    try {
        append(line('01', 'installed bar (1)'));
        await sleep(950);
        equal(checks, 0);

        GLib.file_set_contents(lock, 'locked');
        append(line('02', 'upgraded foo (2 -> 3)').slice(0, -1));
        await sleep(950);
        equal(checks, 0);
        GLib.unlink(lock);
        await sleep(950);
        equal(checks, 0); // An incomplete line is not counted yet.
        append('\n');
        await waitFor(() => checks === 1, 'post-lock upgrade notification');

        GLib.file_set_contents(log, line('03', 'upgraded bar (1 -> 2)'));
        await waitFor(() => checks === 2, 'log replacement notification');
    } finally {
        monitor.destroy();
    }
}

try {
    testDetection();
    await testPacman();
    await testAur();
    await testCommands();
    await testMonitor();
    print('Pacman, AUR, command and monitor checks passed');
} finally {
    Gio.Subprocess.new(['rm', '-rf', '--', tmp], Gio.SubprocessFlags.NONE).wait_check(null);
}
