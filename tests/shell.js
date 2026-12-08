// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {assert, equal, waitFor} from './helpers.js';

const UUID = 'package-updates@v9eq.github.io';

export async function run() {
    const indicator = () => Main.panel.statusArea[UUID];
    const count = () => indicator()?._count.text;
    const menuLabels = () => indicator().menu._getMenuItems().map(item => item.label?.text);
    await waitFor(() => ['0', '!'].includes(count()), 'initial native count');
    const extension = Main.extensionManager.lookup(UUID).stateObj;
    const settings = extension.getSettings();
    const native = count() === '0';
    const initial = indicator();
    const icon = initial._count.get_parent().get_first_child().gicon.get_file();
    assert(icon.get_basename() === 'updates-symbolic.svg' && icon.query_exists(null), 'Missing bundled icon');
    assert(!settings.get_boolean('show-flatpak') && !settings.get_boolean('show-aur'),
        'Optional sources must default to off');
    assert(menuLabels().includes('Open preferences'), 'Missing preferences action');
    if (native)
        await testPendingRecount(extension);
    else
        assert(menuLabels().includes('Unsupported system'), 'Missing unsupported status');

    settings.set_boolean('show-flatpak', true);
    await waitFor(() => count() === '1', 'Flatpak contributes to the top bar');
    assert(indicator() !== initial, 'Adding a source should recreate the menu');
    assert(menuLabels().includes('Flatpak updates: 1'), 'Missing Flatpak summary');
    const flatpak = indicator()._sections.at(-1).preview;
    assert(flatpak.visible, 'Flatpak preview should be visible');
    equal(flatpak.menu._getMenuItems()[0].label.text, 'org.example.App · app · x86_64/stable · user · flathub');

    const beforeMove = indicator();
    settings.set_string('panel-position', 'left');
    await waitFor(() => indicator() !== beforeMove, 'move the panel button');
    assert(Main.panel._leftBox.contains(indicator().container), 'Button not in the left panel');
    equal(count(), '1');

    const failure = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'flatpak-fails']);
    GLib.file_set_contents(failure, 'unavailable');
    indicator()._refreshItem.activate(null);
    await waitFor(() => count() === '1*', 'failed refresh retains the last good count');
    assert(menuLabels().includes('Sync failed · cached data'), 'Cached data must be marked stale');
    GLib.unlink(failure);
    indicator()._refreshItem.activate(null);
    await waitFor(() => count() === '1', 'successful refresh clears the stale marker');

    // A result in flight must not revive a section after changing its setting.
    const source = extension._states.flatpak.backend;
    const getUpdates = source.getUpdates;
    let finish;
    source.getUpdates = () => new Promise(resolve => { finish = resolve; });
    const oldRefresh = extension._refreshSource('flatpak');
    await waitFor(() => finish, 'pending Flatpak check');
    settings.set_boolean('show-flatpak', false);
    await waitFor(() => !menuLabels().some(label => label?.startsWith('Flatpak updates:')), 'hide Flatpak');
    finish([{name: 'late', detail: 'late'}]);
    await oldRefresh;
    source.getUpdates = getUpdates;
    equal(count(), native ? '0' : '!');

    assert(Main.extensionManager.disableExtension(UUID), 'Could not disable extension');
    await waitFor(() => !indicator(), 'remove panel button');
    assert(Main.extensionManager.enableExtension(UUID), 'Could not re-enable extension');
    await waitFor(() => count() === (native ? '0' : '!'), 'restore panel button');
    assert(Main.panel._leftBox.contains(indicator().container), 'Panel setting did not survive re-enable');
    assert(!menuLabels().some(label => label?.startsWith('Flatpak updates:')), 'Flatpak should stay hidden');
    print('Package Updates panel smoke check passed');
}

async function testPendingRecount(extension) {
    const state = extension._states.updates;
    const {backend} = state;
    const getUpdates = backend.getUpdates;
    const calls = [];
    let finish;
    backend.getUpdates = ({local}) => {
        calls.push(local);
        return local ? Promise.resolve([]) : new Promise(resolve => { finish = resolve; });
    };
    try {
        const running = extension._refreshSource('updates');
        await extension._refreshSource('updates');
        await extension._refreshSource('updates', true);
        await extension._refreshSource('updates', true);
        equal(calls, [false]);
        finish([]);
        await running;
        await waitFor(() => !state.busy, 'queued local recount');
        equal(calls, [false, true]);
    } finally {
        backend.getUpdates = getUpdates;
    }
}
