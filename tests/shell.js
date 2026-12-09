// SPDX-License-Identifier: GPL-2.0-or-later
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupSeparatorMenuItem} from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {assert, equal, waitFor} from './helpers.js';

const UUID = 'package-updates@v9eq.github.io';

export async function run() {
    const indicator = () => Main.panel.statusArea[UUID];
    const count = () => indicator()?._count.text;
    const menuItems = () => indicator().menu._getMenuItems();
    const hasLabel = text => menuItems().some(item => item.label?.text === text);
    await waitFor(() => ['0', '!'].includes(count()), 'initial Pacman count');
    const extension = Main.extensionManager.lookup(UUID).stateObj;
    const settings = extension.getSettings();
    const initial = indicator();
    const icon = initial._count.get_parent().get_first_child().gicon.get_file();
    assert(icon.get_basename() === 'updates-symbolic.svg' && icon.query_exists(null), 'Missing bundled icon');
    assert(!settings.get_boolean('show-aur'), 'AUR must default to off');
    assert(hasLabel('Open preferences'), 'Missing preferences action');
    const isSeparator = item => item instanceof PopupSeparatorMenuItem;
    const initialItems = menuItems();
    equal(initialItems.filter(isSeparator).length, 1);
    assert(initialItems[0] === initial._sections[0].summary, 'Menu must start with the Pacman summary');
    assert(!hasLabel('Package Updates'), 'Menu must not repeat the extension name');

    initial.menu.open();
    const themeColor = label => label.get_theme_node().get_foreground_color().to_string();
    const status = initial._sections[0].status.label;
    equal(themeColor(status), themeColor(menuItems().find(item => item.label?.text === 'Open preferences').label));
    equal(status.opacity, 255);
    initial.menu.close();

    if (!extension._states.pacman.backend) {
        assert(count() === '!' && hasLabel('Unsupported system'), 'Missing unsupported status');
        print('Package Updates unsupported-system smoke check passed');
        return;
    }
    await testPendingRecount(extension);

    const aur = extension._aur;
    aur.getUpdates = async () => [{
        name: 'aur-fixture', detail: 'aur-fixture 1 → 2', url: 'https://aur.archlinux.org/packages/aur-fixture',
    }];
    settings.set_boolean('show-aur', true);
    await waitFor(() => count() === '1', 'AUR contributes to the top bar');
    assert(hasLabel('AUR updates: 1'), 'Missing AUR summary');
    const items = menuItems();
    equal(items.filter(isSeparator).length, 2);
    const aurIndex = items.findIndex(item => item.label?.text === 'AUR updates: 1');
    assert(isSeparator(items[aurIndex - 1]), 'Missing separator between Pacman and AUR');
    const preview = indicator()._sections.at(-1).preview;
    const [aurRow] = preview.menu._getMenuItems();
    assert(preview.visible && aurRow.reactive, 'AUR package link should be clickable');
    equal(aurRow.label.text, 'aur-fixture 1 → 2');

    const beforeMove = indicator();
    settings.set_string('panel-position', 'left');
    await waitFor(() => indicator() !== beforeMove, 'move the panel button');
    assert(Main.panel._leftBox.contains(indicator().container), 'Button not in the left panel');
    equal(count(), '1');

    const failure = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'checkupdates-fails']);
    GLib.file_set_contents(failure, 'unavailable');
    indicator()._refreshItem.activate(null);
    await waitFor(() => count() === '1*', 'failed refresh retains the last good count');
    assert(hasLabel('Sync failed · cached data'), 'Cached data must be marked stale');
    GLib.unlink(failure);
    indicator()._refreshItem.activate(null);
    await waitFor(() => count() === '1', 'successful refresh clears the stale marker');

    // Late results cannot revive a source after changing its setting.
    let finish;
    const {cancellable} = extension._states.aur;
    aur.getUpdates = () => new Promise(resolve => { finish = resolve; });
    const oldRefresh = extension._refreshSource('aur');
    settings.set_boolean('show-aur', false);
    await waitFor(() => !hasLabel('AUR updates: 1'), 'hide AUR');
    equal(menuItems().filter(isSeparator).length, 1);
    assert(cancellable.is_cancelled(), 'Turning off AUR did not cancel its scan');
    finish([{name: 'late', detail: 'late'}]);
    await oldRefresh;
    equal(count(), '0');

    assert(Main.extensionManager.disableExtension(UUID), 'Could not disable extension');
    await waitFor(() => !indicator(), 'remove panel button');
    assert(Main.extensionManager.enableExtension(UUID), 'Could not re-enable extension');
    await waitFor(() => count() === '0', 'restore panel button');
    assert(Main.panel._leftBox.contains(indicator().container), 'Panel setting did not survive re-enable');
    equal(indicator()._sections.length, 1);
    print('Package Updates panel smoke check passed');
}

async function testPendingRecount(extension) {
    const state = extension._states.pacman;
    const {backend} = state;
    const getUpdates = backend.getUpdates;
    const calls = [];
    let finish;
    backend.getUpdates = ({local}) => {
        calls.push(local);
        return local ? Promise.resolve([]) : new Promise(resolve => { finish = resolve; });
    };
    try {
        const running = extension._refreshSource('pacman');
        await extension._refreshSource('pacman');
        await extension._refreshSource('pacman', true);
        await extension._refreshSource('pacman', true);
        equal(calls, [false]);
        finish([]);
        await running;
        await waitFor(() => !state.busy, 'queued local recount');
        equal(calls, [false, true]);
    } finally {
        backend.getUpdates = getUpdates;
    }
}
