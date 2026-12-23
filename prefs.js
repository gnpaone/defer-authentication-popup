import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { URGENCY_OPTIONS } from './shared/constants.js';

function bindComboRow(row, settings, key, options) {
    const model = new Gtk.StringList();
    for (const opt of options)
        model.append(_(opt.title));
    row.model = model;

    let syncing = false;
    const syncFromSettings = () => {
        const current = settings.get_string(key);
        const idx = Math.max(0, options.findIndex(o => o.id === current));
        syncing = true;
        try {
            if (row.selected !== idx)
                row.selected = idx;
            row.subtitle = _(options[idx].subtitle);
        } finally {
            syncing = false;
        }
    };

    syncFromSettings();

    row.connect('notify::selected', () => {
        if (syncing)
            return;
        const opt = options[row.selected];
        if (!opt)
            return;
        row.subtitle = _(opt.subtitle);
        if (settings.get_string(key) !== opt.id)
            settings.set_string(key, opt.id);
    });

    const sigId = settings.connect(`changed::${key}`, syncFromSettings);
    return () => settings.disconnect(sigId);
}

export default class DeferAuthPopupPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const cleanupFns = [];

        const page = new Adw.PreferencesPage({
            title: _('Defer Authentication Popup'),
            icon_name: 'dialog-password-symbolic',
        });
        window.add(page);

        const notifGroup = new Adw.PreferencesGroup({
            title: _('Notification Behavior'),
            description: _(
                'Notifications share a single source so multiple requests stack cleanly in the notification list.'
            ),
        });
        page.add(notifGroup);

        const urgencyRow = new Adw.ComboRow({
            title: _('Notification Urgency'),
        });
        cleanupFns.push(bindComboRow(urgencyRow, settings, 'notification-urgency', URGENCY_OPTIONS));
        notifGroup.add(urgencyRow);

        const buttonsRow = new Adw.SwitchRow({
            title: _('Show Action Buttons'),
            subtitle: _('Show Authenticate / Unlock and Dismiss buttons on each notification'),
        });
        settings.bind('show-action-buttons', buttonsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(buttonsRow);

        const detailsRow = new Adw.SwitchRow({
            title: _('Show Extra Command and Action Details'),
            subtitle: _('Append command line, Polkit action ID, or target user details when available'),
        });
        settings.bind('show-command-details', detailsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(detailsRow);

        const bypassGroup = new Adw.PreferencesGroup({
            title: _('Immediate Popups (Bypass Rules)'),
            description: _(
                'Add comma-separated app names, executables, prompt types (polkit, keyring, mount), or Polkit action IDs that should open immediately.'
            ),
        });
        page.add(bypassGroup);

        const bypassEntry = new Adw.EntryRow({
            title: _('Bypass patterns'),
            show_apply_button: true,
        });

        const syncBypass = () => {
            const text = settings.get_strv('bypass-rules').join(', ');
            if (bypassEntry.text !== text)
                bypassEntry.text = text;
        };
        syncBypass();

        bypassEntry.connect('apply', () => {
            const rules = bypassEntry.text
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
            settings.set_strv('bypass-rules', rules);
        });

        const bypassSig = settings.connect('changed::bypass-rules', syncBypass);
        cleanupFns.push(() => settings.disconnect(bypassSig));
        bypassGroup.add(bypassEntry);

        window.connect('close-request', () => {
            for (const fn of cleanupFns)
                fn();
            cleanupFns.length = 0;
        });
    }
}
