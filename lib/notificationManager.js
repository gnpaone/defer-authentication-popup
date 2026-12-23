import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const URGENCY_MAP = {
    normal: MessageTray.Urgency.NORMAL,
    high: MessageTray.Urgency.HIGH,
    critical: MessageTray.Urgency.CRITICAL,
};

export class AuthNotificationManager {
    constructor(settings) {
        this._settings = settings;
        this._source = null;
        this._pending = new Set();
        this._idleIds = new Set();
    }

    _ensureSource() {
        if (this._source)
            return this._source;

        this._source = new MessageTray.Source({
            title: _('Authorization Requests'),
            iconName: 'dialog-password-symbolic',
        });

        this._source.connect('destroy', () => {
            this._source = null;
        });

        Main.messageTray.add(this._source);
        return this._source;
    }

    _getUrgency() {
        const key = this._settings.get_string('notification-urgency');
        return URGENCY_MAP[key] ?? MessageTray.Urgency.NORMAL;
    }

    enqueue({ title, body, gicon, actionLabel, onOpen, onDismiss }) {
        const source = this._ensureSource();
        const notification = new MessageTray.Notification({
            source,
            title,
            body,
            gicon: gicon ?? new Gio.ThemedIcon({ name: 'dialog-password-symbolic' }),
            urgency: this._getUrgency(),
            resident: false,
            isTransient: false,
        });

        const entry = { notification, onDismiss };
        this._pending.add(entry);

        const triggerOpen = () => {
            if (!this._pending.delete(entry))
                return;

            // Close the notification popover so ModalDialog.open() can acquire the modal grab
            Main.panel.closeCalendar();
            Main.overview.hide();

            const idleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
                this._idleIds.delete(idleId);
                onOpen();
            });
            this._idleIds.add(idleId);
        };

        const triggerDismiss = () => {
            if (!this._pending.delete(entry))
                return;
            onDismiss();
        };

        notification.connect('activated', triggerOpen);

        if (this._settings.get_boolean('show-action-buttons')) {
            notification.addAction(actionLabel || _('Authenticate'), triggerOpen);
            notification.addAction(_('Dismiss'), triggerDismiss);
        }

        notification.connect('destroy', () => {
            if (this._pending.delete(entry))
                onDismiss();
        });

        source.addNotification(notification);

        return {
            dismissSilently: () => {
                if (this._pending.delete(entry))
                    notification.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
            },
        };
    }

    destroy() {
        for (const idleId of this._idleIds)
            GLib.Source.remove(idleId);
        this._idleIds.clear();

        // Detach pending entries before destroying notifications so onDismiss() does not fire twice
        const remaining = Array.from(this._pending);
        this._pending.clear();

        for (const entry of remaining)
            entry.notification.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);

        if (this._source) {
            this._source.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
            this._source = null;
        }
    }
}
