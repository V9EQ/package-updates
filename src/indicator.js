// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const PREVIEW_LIMIT = 15;

function countLabel(states) {
    const failed = states.some(state => state.error);
    if (states.some(state => state.items === null))
        return failed ? '!' : '…';
    const count = states.reduce((sum, state) => sum + state.items.length, 0);
    return `${count}${failed ? '*' : ''}`;
}

export const UpdatesIndicator = GObject.registerClass({GTypeName: 'V9eqPackageUpdatesIndicator'},
class UpdatesIndicator extends PanelMenu.Button {
    _init(extension, refresh, states) {
        super._init(0.5, extension.metadata.name);
        this._name = extension.metadata.name;
        this._uriCancellable = new Gio.Cancellable();
        this.connect('destroy', () => this._uriCancellable.cancel());

        const box = new St.BoxLayout({orientation: Clutter.Orientation.HORIZONTAL});
        box.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(`${extension.path}/icons/updates-symbolic.svg`),
            style_class: 'system-status-icon',
        }));
        this._count = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._count);
        this.add_child(box);

        this.menu.addMenuItem(new PopupMenu.PopupMenuItem(this._name, {reactive: false}));
        this._sections = states.map(state => this._addSection(state));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._refreshItem = this.menu.addAction('Refresh now', refresh, 'view-refresh-symbolic');
        this.menu.addAction('Open preferences', () => extension.openPreferences(),
            'preferences-system-symbolic');
    }

    _addSection(state) {
        const summary = new PopupMenu.PopupMenuItem(state.title, {reactive: false});
        const status = new PopupMenu.PopupMenuItem('Not checked yet', {reactive: false});
        const preview = new PopupMenu.PopupSubMenuMenuItem('Package details');
        this.menu.addMenuItem(summary);
        this.menu.addMenuItem(status);
        this.menu.addMenuItem(preview);
        return {state, summary, status, preview};
    }

    _openUri(uri) {
        // Only locally constructed AUR package links may reach an external handler.
        if (!/^https:\/\/aur\.archlinux\.org\/packages\/(?:[a-zA-Z0-9_.-]|%40|%2B)+$/.test(uri))
            return;
        const cancellable = this._uriCancellable;
        if (cancellable.is_cancelled())
            return;
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1),
            cancellable, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (error) {
                    if (!cancellable.is_cancelled())
                        console.error(`${this._name}: could not open link: ${error.message.slice(0, 512)}`);
                }
            });
    }

    _renderSection(section, refreshing) {
        const {state, summary, status, preview} = section;
        summary.label.text = `${state.title}: ${state.items?.length ?? '—'}`;
        status.label.opacity = state.error ? 255 : 140;
        if (!state.backend) {
            status.label.text = 'Unsupported system';
        } else if (state.error) {
            status.label.text = state.items ? 'Sync failed · cached data' : 'Sync failed';
        } else if (state.updated) {
            status.label.text = `Last checked: ${state.updated.toLocaleTimeString('en-GB', {
                hour: '2-digit', minute: '2-digit',
            })}`;
        } else {
            status.label.text = refreshing ? 'Checking packages…' : 'Not checked yet';
        }
        if (section.items === state.items)
            return;
        section.items = state.items;
        preview.menu.removeAll();
        const items = state.items ?? [];
        preview.visible = items.length > 0;
        for (const item of items.slice(0, PREVIEW_LIMIT)) {
            const row = new PopupMenu.PopupMenuItem(item.detail, {reactive: Boolean(item.url)});
            // Long package versions must not stretch the entire menu.
            row.set_style('max-width: 40em');
            row.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            if (item.url)
                row.connect('activate', () => this._openUri(item.url));
            preview.menu.addMenuItem(row);
        }
        if (items.length > PREVIEW_LIMIT) {
            preview.menu.addMenuItem(new PopupMenu.PopupMenuItem(
                `${items.length - PREVIEW_LIMIT} more packages`, {reactive: false}));
        }
    }

    render() {
        const states = this._sections.map(section => section.state);
        const supported = states.filter(state => state.backend);
        const refreshing = supported.some(state => state.busy);
        this._count.text = countLabel(supported.length > 0 ? supported : states);
        for (const section of this._sections)
            this._renderSection(section, refreshing);
        this._refreshItem.setSensitive(supported.length > 0 && !refreshing);
        this._refreshItem.label.text = refreshing ? 'Checking packages…' : 'Refresh now';
        const summaries = this._sections.map(section => section.summary.label.text);
        this.accessible_name = `${this._name}: ${summaries.join('; ')}`;
    }
});
