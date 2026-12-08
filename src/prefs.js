// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {isArch} from './pacman.js';

export default class PackageUpdatesPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(480, 360);
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'software-update-available-symbolic'});
        const appearance = new Adw.PreferencesGroup({title: 'Appearance'});
        const updates = new Adw.PreferencesGroup({title: 'Updates'});
        window.add(page);
        page.add(appearance);
        page.add(updates);

        const positions = ['left', 'center', 'right'];
        const position = new Adw.ComboRow({
            title: 'Top bar position',
            model: Gtk.StringList.new(['Left', 'Center', 'Right']),
        });
        appearance.add(position);
        const syncPosition = () => {
            position.selected = positions.indexOf(settings.get_string('panel-position'));
        };
        const settingsId = settings.connect('changed::panel-position', syncPosition);
        syncPosition();
        const rowId = position.connect('notify::selected', () => {
            settings.set_string('panel-position', positions[position.selected]);
        });
        window.connect('close-request', () => {
            settings.disconnect(settingsId);
            position.disconnect(rowId);
            return false;
        });

        const interval = new Adw.SpinRow({
            title: 'Check interval (minutes)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 1440, step_increment: 1, page_increment: 5}),
        });
        updates.add(interval);
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);

        if (isArch()) {
            const aur = new Adw.SwitchRow({title: 'AUR updates'});
            updates.add(aur);
            settings.bind('show-aur', aur, 'active', Gio.SettingsBindFlags.DEFAULT);
        }
    }
}
