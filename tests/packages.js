// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AptBackend} from '../src/backends/apt.js';
import {ArchBackend} from '../src/backends/arch.js';
import {AurService} from '../src/backends/aur.js';
import {DnfBackend} from '../src/backends/dnf.js';
import {FlatpakService} from '../src/backends/flatpak.js';
import {PacmanMonitor} from '../src/backends/pacman-monitor.js';
import {CommandRunner} from '../src/command.js';
import {Monitor} from '../src/monitor.js';
import {detectSystem} from '../src/platform.js';
import {QueryService} from '../src/query.js';
import {assert, equal, rejects, sleep, waitFor} from './helpers.js';

const tmp = GLib.dir_make_tmp('package-updates-test-XXXXXX');
const path = (...parts) => GLib.build_filenamev([tmp, ...parts]);
const result = (stdout = '', status = 0, stderr = '') => ({stdout, stderr, status});
const names = items => items.map(item => item.name);

function testDetection() {
    const detect = (info, ostree = false) => detectSystem(key => info[key], ostree);
    equal(detect({ID: 'ubuntu', ID_LIKE: 'arch debian'}).backendId, 'apt');
    equal(detect({ID: 'debian'}).backendId, 'apt');
    equal(detect({ID: 'derivative', ID_LIKE: ' unknown  fedora arch '}).backendId, 'dnf');
    equal(detect({ID: 'derivative', ID_LIKE: 'arch fedora'}).backendId, 'arch');
    equal(detect({ID: 'fedora', VARIANT_ID: 'kinoite'}).backendId, null);
    equal(detect({ID: 'fedora'}, true).backendId, null);
    equal(detect({ID: 'constructor', NAME: 'Other'}), {
        backendId: null, reason: 'Unsupported distribution: Other',
    });
}

async function testApt() {
    const index = path('apt-index');
    GLib.file_set_contents(index, 'fixture');
    let output = 'Inst zlib1g [1:1.0] (1:1.1 Debian:stable [amd64])\n' +
        'Inst new-dependency (2 Debian:stable [amd64])\n' +
        '1 upgraded, 1 newly installed, 0 to remove and 1 not upgraded.\n';
    let indexes = index;
    const backend = new AptBackend({run: async argv => {
        if (argv[1] === 'indextargets')
            return result(`${indexes}\n`);
        assert(argv.includes('--simulate') && argv.at(-1) === 'upgrade', 'APT must simulate an upgrade');
        return result(output);
    }});
    equal(await backend.getUpdates(), [{name: 'zlib1g', detail: 'zlib1g 1:1.0 → 1:1.1'}]);
    output = output.replace('1 upgraded', '2 upgraded');
    await rejects(() => backend.getUpdates(), /summary/);
    indexes = path('missing');
    await rejects(() => backend.getUpdates(), /indexes are unavailable/);
}

async function testArch() {
    let response = result('zeta 1 -> 2\nalpha 3 -> 4\nignored 1 -> 2 [ignored]\n');
    const backend = new ArchBackend({run: async (argv, env) => {
        if (argv[0] === 'checkupdates') {
            equal(argv, ['checkupdates', '--nocolor']);
            equal(env.CHECKUPDATES_DB, path('cache', 'package-updates', 'checkupdates'));
        } else {
            equal(argv, ['pacman', '--color', 'never', '-Qu', '--dbpath',
                path('cache', 'package-updates', 'checkupdates')]);
        }
        return response;
    }}, path('cache'));
    equal(names(await backend.getUpdates()), ['alpha', 'zeta']);
    response = result('', 2);
    equal(await backend.getUpdates(), []);
    response = result('', 2, 'mirror unavailable');
    await rejects(() => backend.getUpdates(), /mirror unavailable/);
    response = result('foo 1 -> 2\nfoo 1 -> 3\n');
    await rejects(() => backend.getUpdates(), /duplicate/);
    await rejects(() => backend.getUpdates({local: true}), /not cached/);
    for (const directory of ['local', 'sync'])
        GLib.mkdir_with_parents(path('cache', 'package-updates', 'checkupdates', directory), 0o700);
    response = result('', 1);
    equal(await backend.getUpdates({local: true}), []);
}

async function testDnf() {
    const row = {name: 'example', arch: 'x86_64', evr: '1:2.0-1', repository: 'updates'};
    let response = result(JSON.stringify({Upgrades: [row], Obsoletes: [row]}), 100);
    let cacheOnly = false;
    const backend = new DnfBackend({run: async argv => {
        equal(argv.includes('--cacheonly'), cacheOnly);
        assert(argv.includes('--setopt=*.skip_if_unavailable=False'), 'DNF must not skip failing repos');
        equal(argv.slice(-2), ['check-upgrade', '--json']);
        return response;
    }});
    equal(names(await backend.getUpdates()), ['example.x86_64']);
    cacheOnly = true;
    equal(names(await backend.getUpdates({local: true})), ['example.x86_64']);
    cacheOnly = false;
    response = result('{}', 100);
    await rejects(() => backend.getUpdates(), /no packages/);
    response = result('{"Upgrades":[{"name":"invalid"}]}');
    await rejects(() => backend.getUpdates(), /invalid.*record/i);
    response = result('{}');
    equal(await backend.getUpdates(), []);
}

async function testFlatpak() {
    let row = 'app/org.example.App/x86_64/stable\tflathub';
    const query = {checkActive() {}, runner: {run: async (argv, env) => {
        equal(env.FLATPAK_FANCY_OUTPUT, '0');
        if (argv[1] === 'list')
            return result('user\nsystem\nextra\n');
        equal(argv.slice(2), ['remote-ls', '--updates', '--all', '--arch=*', '--columns=ref,origin']);
        assert(['--user', '--system', '--installation=extra'].includes(argv[1]), 'Unknown installation');
        return result(argv[1] === '--system' ? 'runtime/org.example.Platform/x86_64/42\tremote' : row);
    }}};
    const service = new FlatpakService();
    equal(await service._getUpdates(query), [
        {name: 'org.example.App', detail: 'org.example.App · app · x86_64/stable · extra · flathub'},
        {name: 'org.example.App', detail: 'org.example.App · app · x86_64/stable · user · flathub'},
        {name: 'org.example.Platform', detail: 'org.example.Platform · runtime · x86_64/42 · system · remote'},
    ]);
    row += `\n${row}`;
    await rejects(() => service._getUpdates(query), /duplicate/);
    row = 'unparseable';
    await rejects(() => service._getUpdates(query), /unrecognized/);
    service.destroy();
}

async function testAur() {
    let requests = 0;
    let installed = 'aur+tool 1\nlocal-only 1\n';
    const query = {
        checkActive() {},
        runner: {run: async argv => {
            if (argv[0] === 'pacman') {
                equal(argv, ['pacman', '-Qm']);
                return result(installed);
            }
            equal(argv, ['vercmp', '1', '2']);
            return result('-1\n');
        }},
        async getJson(url) {
            requests++;
            equal(url, 'https://aur.archlinux.org/rpc/v5/info?arg%5B%5D=aur%2Btool&arg%5B%5D=local-only');
            return {version: 5, type: 'multiinfo', resultcount: 1, results: [{Name: 'aur+tool', Version: '2'}]};
        },
    };
    const service = new AurService();
    equal(await service._getUpdates(query, {}), [{
        name: 'aur+tool', detail: 'aur+tool 1 → 2', url: 'https://aur.archlinux.org/packages/aur%2Btool',
    }]);
    installed = installed.replace('aur+tool 1', 'aur+tool 2');
    equal(await service._getUpdates(query, {local: true}), []);
    installed += 'new-package 1\n';
    await rejects(() => service._getUpdates(query, {local: true}), /not cached/);
    equal(requests, 1);
    service.destroy();
}

async function testCommands() {
    const runner = new CommandRunner();
    try {
        equal(await runner.run(['sh', '-c', 'printf "%s" "$1"; printf diagnostic >&2; exit 7', 'fixture', 'a; b']),
            result('a; b', 7, 'diagnostic'));
        await rejects(() => runner.run(['head', '-c', '8388609', '/dev/zero']), /output exceeded/);
        const running = runner.run(['sleep', '120']);
        runner.destroy();
        await rejects(() => running, /cancelled/);
        await rejects(() => runner.run(['true']), /stopped/);
    } finally {
        runner.destroy();
    }

    class Fixture extends QueryService {
        _getUpdates(query, options) {
            return query.runner.run(options.argv);
        }
    }
    const source = new Fixture('Fixture');
    try {
        const running = source.getUpdates({argv: ['sleep', '120']});
        await rejects(() => source.getUpdates(), /already checking/);
        source.cancel();
        const next = source.getUpdates({argv: ['printf', 'new']});
        await rejects(() => running, /cancelled/);
        equal(await next, result('new'));
    } finally {
        source.destroy();
    }
    await rejects(() => source.getUpdates(), /stopped/);
}

async function testMonitors() {
    GLib.mkdir_with_parents(path('db', 'local'), 0o700);
    const oldLog = '[2026-01-01T00:00:00+0000] [ALPM] upgraded foo (1 -> 2)\n';
    const installLog = '[2026-01-01T00:01:00+0000] [ALPM] installed bar (1)\n';
    const upgradeLog = '[2026-01-01T00:02:00+0000] [ALPM] upgraded foo (2 -> 3)\n';
    GLib.file_set_contents(path('pacman.log'), oldLog);
    let archChecks = 0;
    let dbChecks = 0;
    const arch = new PacmanMonitor(path('db'), path('pacman.log'), () => archChecks++);
    const db = new Monitor(path('db'), () => dbChecks++, name => name === 'status');
    try {
        const appendLog = text => {
            const log = Gio.File.new_for_path(path('pacman.log')).append_to(Gio.FileCreateFlags.NONE, null);
            log.write_all(new TextEncoder().encode(text), null);
            log.close(null);
        };
        appendLog(installLog);
        GLib.mkdir(path('db', 'local', 'bar-1'), 0o700);
        GLib.file_set_contents(path('db', 'unrelated'), 'ignored');
        await sleep(1650);
        equal([archChecks, dbChecks], [0, 0]);

        GLib.file_set_contents(path('db', 'db.lck'), 'locked');
        appendLog(upgradeLog);
        GLib.mkdir(path('db', 'local', 'foo-3'), 0o700);
        GLib.file_set_contents(path('db', 'status'), 'updated');
        await sleep(1000);
        equal(archChecks, 0);
        GLib.unlink(path('db', 'db.lck'));
        await waitFor(() => archChecks === 1 && dbChecks === 1, 'database notifications');
    } finally {
        arch.destroy();
        db.destroy();
    }
}

try {
    // Register executable placeholders for availability checks; mock all package-manager output.
    const placeholder = GLib.find_program_in_path('true');
    for (const name of ['checkupdates', 'dnf5'])
        Gio.File.new_for_path(path(name)).make_symbolic_link(placeholder, null);
    GLib.setenv('PATH', `${tmp}:${GLib.getenv('PATH')}`, true);
    testDetection();
    await testApt();
    await testArch();
    await testDnf();
    await testFlatpak();
    await testAur();
    await testCommands();
    await testMonitors();
    print('Package backend, command and monitor checks passed');
} finally {
    Gio.Subprocess.new(['rm', '-rf', '--', tmp], Gio.SubprocessFlags.NONE).wait_check(null);
}
