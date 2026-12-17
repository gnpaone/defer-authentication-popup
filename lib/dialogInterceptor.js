import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    matchesBypassRules,
    resolveKeyringRequestInfo,
    resolveMountRequestInfo,
} from './appResolver.js';

export class DialogInterceptor {
    constructor(settings, notificationManager) {
        this._settings = settings;
        this._notificationManager = notificationManager;
        this._active = false;
        this._trackedDialogs = new Set();
    }

    start() {
        if (this._active)
            return;
        this._active = true;

        Main.layoutManager.modalDialogGroup.connectObject(
            'child-added',
            (_group, actor) => this._onModalDialogAdded(actor),
            this
        );
    }

    stop() {
        if (!this._active)
            return;
        this._active = false;

        Main.layoutManager.modalDialogGroup.disconnectObject(this);

        for (const tracked of Array.from(this._trackedDialogs)) {
            tracked.cleanup?.();
            tracked.notificationHandle?.dismissSilently();

            if (!tracked.revealed && !tracked.closed) {
                if (Main.sessionMode.isLocked)
                    tracked.cancel?.();
                else
                    tracked.revealNow?.();
            }
        }
        this._trackedDialogs.clear();
    }

    _onModalDialogAdded(actor) {
        if (!this._active || !actor)
            return;

        if (
            this._settings.get_boolean('intercept-keyring') &&
            actor.prompt instanceof Shell.KeyringPrompt &&
            typeof actor._ensureOpen === 'function'
        ) {
            this._hookKeyringDialog(actor);
            return;
        }

        if (
            this._settings.get_boolean('intercept-mount') &&
            actor.constructor?.name === 'ShellMountPasswordDialog' &&
            typeof actor.open === 'function'
        ) {
            this._hookMountDialog(actor);
        }
    }

    _hookKeyringDialog(dialog) {
        if (dialog._deferredAuthHooked)
            return;
        dialog._deferredAuthHooked = true;

        const origEnsureOpen = dialog._ensureOpen;
        const hadOwnEnsureOpen = Object.prototype.hasOwnProperty.call(dialog, '_ensureOpen');

        const state = {
            revealed: false,
            notified: false,
            closed: false,
            notificationHandle: null,
            revealNow: () => {
                if (state.closed)
                    return;
                state.revealed = true;
                const opened = origEnsureOpen.call(dialog);
                if (opened) {
                    if (dialog.prompt?.password_visible && dialog._passwordEntry)
                        dialog._passwordEntry.grab_key_focus();
                    else if (dialog.prompt?.confirm_visible && dialog._confirmEntry)
                        dialog._confirmEntry.grab_key_focus();
                    else
                        dialog._continueButton?.grab_key_focus?.();
                }
            },
            cancel: () => {
                if (state.closed)
                    return;
                state.closed = true;
                try {
                    dialog.prompt?.cancel();
                } catch {
                }
            },
            cleanup: () => {
                dialog.prompt?.disconnectObject(this);
                dialog.disconnectObject(this);
                if (hadOwnEnsureOpen)
                    dialog._ensureOpen = origEnsureOpen;
                else
                    delete dialog._ensureOpen;
                delete dialog._deferredAuthHooked;
            },
        };

        this._trackedDialogs.add(state);

        dialog.prompt.connectObject('prompt-close', () => {
            state.closed = true;
            state.notificationHandle?.dismissSilently();
            this._trackedDialogs.delete(state);
        }, this);

        dialog.connectObject('destroy', () => {
            state.closed = true;
            state.notificationHandle?.dismissSilently();
            this._trackedDialogs.delete(state);
        }, this);

        dialog._ensureOpen = () => {
            if (state.revealed || state.closed || !this._active)
                return origEnsureOpen.call(dialog);

            if (!state.notified) {
                state.notified = true;
                const info = resolveKeyringRequestInfo(dialog.prompt);
                const bypass = matchesBypassRules(this._settings.get_strv('bypass-rules'), {
                    sourceType: 'keyring',
                    appName: info.appName,
                    commandLine: info.reason,
                });

                if (bypass) {
                    state.revealed = true;
                    return origEnsureOpen.call(dialog);
                }

                const title = info.appName === info.promptHeading
                    ? info.appName
                    : `${info.appName} — ${info.promptHeading}`;

                state.notificationHandle = this._notificationManager.enqueue({
                    title,
                    body: info.reason,
                    gicon: info.gicon,
                    actionLabel: _('Unlock'),
                    onOpen: () => state.revealNow(),
                    onDismiss: () => state.cancel(),
                });
            }

            return true;
        };
    }

    _hookMountDialog(dialog) {
        if (dialog._deferredAuthHooked)
            return;
        dialog._deferredAuthHooked = true;

        const origOpen = dialog.open;
        const hadOwnOpen = Object.prototype.hasOwnProperty.call(dialog, 'open');

        const state = {
            revealed: false,
            notified: false,
            closed: false,
            pendingNotifyIdleId: 0,
            notificationHandle: null,
            revealNow: () => {
                if (state.closed)
                    return;
                state.revealed = true;
                origOpen.call(dialog);
            },
            cancel: () => {
                if (state.closed)
                    return;
                state.closed = true;
                try {
                    if (typeof dialog._onCancelButton === 'function')
                        dialog._onCancelButton();
                    else
                        dialog.emit('response', -1, '', false, false, false, 0);
                } catch {
                }
            },
            cleanup: () => {
                if (state.pendingNotifyIdleId) {
                    GLib.Source.remove(state.pendingNotifyIdleId);
                    state.pendingNotifyIdleId = 0;
                }
                dialog.disconnectObject(this);
                if (hadOwnOpen)
                    dialog.open = origOpen;
                else
                    delete dialog.open;
                delete dialog._deferredAuthHooked;
            },
        };

        this._trackedDialogs.add(state);

        dialog.connectObject('destroy', () => {
            state.closed = true;
            state.notificationHandle?.dismissSilently();
            this._trackedDialogs.delete(state);
        }, this);

        dialog.open = (...args) => {
            if (state.revealed || state.closed || !this._active)
                return origOpen.apply(dialog, args);

            if (!state.notified) {
                state.notified = true;
                const info = resolveMountRequestInfo(dialog);
                const bypass = matchesBypassRules(this._settings.get_strv('bypass-rules'), {
                    sourceType: 'mount',
                    appName: info.appName,
                    commandLine: info.reason,
                });

                if (bypass) {
                    state.revealed = true;
                    return origOpen.apply(dialog, args);
                }

                state.pendingNotifyIdleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
                    state.pendingNotifyIdleId = 0;
                    if (state.closed || state.revealed || !this._active)
                        return;

                    const freshInfo = resolveMountRequestInfo(dialog);
                    state.notificationHandle = this._notificationManager.enqueue({
                        title: `${freshInfo.appName} — ${freshInfo.promptHeading}`,
                        body: freshInfo.reason,
                        gicon: freshInfo.gicon,
                        actionLabel: _('Unlock'),
                        onOpen: () => state.revealNow(),
                        onDismiss: () => state.cancel(),
                    });
                });
            }

            return true;
        };
    }
}
