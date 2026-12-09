// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {callAsync} from './io.js';

const PREVIEW_LIMIT = 15;
const PREVIEW_STYLE = 'max-width: 40em;';

function textRow(text, style = '') {
    const row = new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false});
    // These rows are information, not disabled actions.
    row.set_style(`color: inherit; ${style}`);
    return row;
}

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

        this._sections = states.map((state, index) => {
            if (index > 0)
                this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            return this._addSection(state);
        });
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._refreshItem = this.menu.addAction('Refresh now', refresh, 'view-refresh-symbolic');
        this.menu.addAction('Open preferences', () => extension.openPreferences(),
            'preferences-system-symbolic');
    }

    _addSection(state) {
        const summary = textRow(state.title);
        const status = textRow('Not checked yet');
        const preview = new PopupMenu.PopupSubMenuMenuItem('Package details');
        this.menu.addMenuItem(summary);
        this.menu.addMenuItem(status);
        this.menu.addMenuItem(preview);
        return {state, summary, status, preview};
    }

    async _openUri(uri) {
        // Only locally constructed AUR package links may reach an external handler.
        const cancellable = this._uriCancellable;
        if (cancellable.is_cancelled() || !/^https:\/\/aur\.archlinux\.org\/packages\/(?:[a-zA-Z0-9_.-]|%40|%2B)+$/.test(uri))
            return;
        try {
            await callAsync(Gio.AppInfo, 'launch_default_for_uri', uri,
                global.create_app_launch_context(0, -1), cancellable);
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.error(`${this._name}: could not open link: ${error.message.slice(0, 512)}`);
        }
    }

    _renderSection(section) {
        const {state, summary, status, preview} = section;
        summary.label.text = `${state.title}: ${state.items?.length ?? '—'}`;
        if (!state.backend) {
            status.label.text = 'Unsupported system';
        } else if (state.error) {
            status.label.text = state.items ? 'Sync failed · cached data' : 'Sync failed';
        } else if (state.updated) {
            status.label.text = `Last checked: ${state.updated.toLocaleTimeString('en-GB', {
                hour: '2-digit', minute: '2-digit',
            })}`;
        } else {
            status.label.text = state.busy ? 'Checking packages…' : 'Not checked yet';
        }
        if (section.items === state.items)
            return;
        section.items = state.items;
        preview.menu.removeAll();
        const items = state.items ?? [];
        preview.visible = items.length > 0;
        for (const item of items.slice(0, PREVIEW_LIMIT)) {
            const row = item.url ? new PopupMenu.PopupMenuItem(item.detail) : textRow(item.detail, PREVIEW_STYLE);
            if (item.url) {
                row.set_style(PREVIEW_STYLE);
                row.connect('activate', () => this._openUri(item.url));
            }
            row.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            preview.menu.addMenuItem(row);
        }
        if (items.length > PREVIEW_LIMIT)
            preview.menu.addMenuItem(textRow(`${items.length - PREVIEW_LIMIT} more packages`));
    }

    render() {
        const states = this._sections.map(section => section.state);
        const refreshing = states.some(state => state.busy);
        this._count.text = countLabel(states);
        for (const section of this._sections)
            this._renderSection(section);
        this._refreshItem.setSensitive(Boolean(states[0].backend) && !refreshing);
        this._refreshItem.label.text = refreshing ? 'Checking packages…' : 'Refresh now';
        const summaries = this._sections.map(section => section.summary.label.text);
        this.accessible_name = `${this._name}: ${summaries.join('; ')}`;
    }
});
