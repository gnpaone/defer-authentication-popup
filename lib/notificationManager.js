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
        this._entries = new Set();
        this._pendingOpenIdleIds = new Set();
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
        const icon = gicon ?? new Gio.ThemedIcon({ name: 'dialog-password-symbolic' });

        const notification = new MessageTray.Notification({
            source,
            title,
            body,
            gicon: icon,
            urgency: this._getUrgency(),
            resident: false,
            isTransient: false,
        });

        const entry = {
            notification,
            handled: false,
            destroyed: false,
        };
        this._entries.add(entry);

        const triggerOpen = () => {
            if (entry.handled)
                return;
            entry.handled = true;
            this._entries.delete(entry);

            Main.panel?.closeCalendar?.();
            Main.overview?.hide?.();

            const idleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
                this._pendingOpenIdleIds.delete(idleId);
                onOpen?.();
            });
            this._pendingOpenIdleIds.add(idleId);
        };

        const triggerDismiss = () => {
            if (entry.handled)
                return;
            entry.handled = true;
            this._entries.delete(entry);
            onDismiss?.();
        };

        notification.connect('activated', triggerOpen);

        if (this._settings.get_boolean('show-action-buttons')) {
            notification.addAction(actionLabel || _('Authenticate'), triggerOpen);
            notification.addAction(_('Dismiss'), triggerDismiss);
        }

        notification.connect('destroy', () => {
            entry.destroyed = true;
            this._entries.delete(entry);
            if (!entry.handled) {
                entry.handled = true;
                onDismiss?.();
            }
        });

        source.addNotification(notification);

        return {
            dismissSilently: () => {
                if (!entry.handled) {
                    entry.handled = true;
                    this._entries.delete(entry);
                }
                if (!entry.destroyed) {
                    entry.destroyed = true;
                    try {
                        notification.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
                    } catch {
                    }
                }
            },
        };
    }

    destroy() {
        for (const idleId of this._pendingOpenIdleIds)
            GLib.Source.remove(idleId);
        this._pendingOpenIdleIds.clear();

        for (const entry of Array.from(this._entries)) {
            entry.handled = true;
            if (!entry.destroyed) {
                entry.destroyed = true;
                try {
                    entry.notification.destroy(
                        MessageTray.NotificationDestroyedReason.SOURCE_CLOSED
                    );
                } catch {
                }
            }
        }
        this._entries.clear();

        if (this._source) {
            try {
                this._source.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
            } catch {
            }
            this._source = null;
        }
    }
}
