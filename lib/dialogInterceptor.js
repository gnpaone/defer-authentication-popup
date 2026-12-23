import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import { gettext as _, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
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
        this._injectionManager = new InjectionManager();
        this._pending = new Map();
        this._signalConnected = false;
    }

    start() {
        if (this._signalConnected)
            return;
        this._signalConnected = true;

        Main.layoutManager.modalDialogGroup.connectObject(
            'child-added',
            (_group, actor) => this._onModalDialogAdded(actor),
            this
        );
    }

    stop() {
        if (!this._signalConnected)
            return;
        this._signalConnected = false;

        Main.layoutManager.modalDialogGroup.disconnectObject(this);

        for (const [dialog, state] of Array.from(this._pending.entries())) {
            this._cleanupState(dialog, state);
            if (state.notificationHandle)
                state.notificationHandle.dismissSilently();

            if (!state.revealed) {
                if (Main.sessionMode.isLocked)
                    state.cancel();
                else
                    state.revealNow();
            }
        }
        this._pending.clear();
        this._injectionManager.clear();
    }

    _onModalDialogAdded(actor) {
        if (this._pending.has(actor))
            return;

        if (
            this._settings.get_boolean('intercept-keyring') &&
            actor.prompt instanceof Shell.KeyringPrompt
        ) {
            this._hookKeyringDialog(actor);
        } else if (
            this._settings.get_boolean('intercept-mount') &&
            actor.constructor.name === 'ShellMountPasswordDialog'
        ) {
            this._hookMountDialog(actor);
        }
    }

    _cleanupState(dialog, state) {
        if (state.idleId) {
            GLib.Source.remove(state.idleId);
            state.idleId = 0;
        }
        if (dialog.prompt)
            dialog.prompt.disconnectObject(this);
        dialog.disconnectObject(this);
        this._injectionManager.restoreMethod(dialog, state.methodName);
    }

    _hookKeyringDialog(dialog) {
        let origEnsureOpen = null;
        const state = {
            methodName: '_ensureOpen',
            revealed: false,
            notified: false,
            idleId: 0,
            notificationHandle: null,
            revealNow: () => {
                state.revealed = true;
                if (!origEnsureOpen.call(dialog))
                    return;

                if (dialog.prompt.password_visible && dialog._passwordEntry)
                    dialog._passwordEntry.grab_key_focus();
                else if (dialog.prompt.confirm_visible && dialog._confirmEntry)
                    dialog._confirmEntry.grab_key_focus();
                else if (dialog._continueButton)
                    dialog._continueButton.grab_key_focus();
            },
            cancel: () => dialog.prompt.cancel(),
        };

        this._pending.set(dialog, state);

        const release = () => {
            if (!this._pending.delete(dialog))
                return;
            this._cleanupState(dialog, state);
            if (state.notificationHandle)
                state.notificationHandle.dismissSilently();
        };

        dialog.prompt.connectObject('prompt-close', release, this);
        dialog.connectObject('destroy', release, this);

        this._injectionManager.overrideMethod(dialog, '_ensureOpen', orig => {
            origEnsureOpen = orig;
            return () => {
                if (state.revealed)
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
        });
    }

    _hookMountDialog(dialog) {
        let origOpen = null;
        const state = {
            methodName: 'open',
            revealed: false,
            notified: false,
            idleId: 0,
            notificationHandle: null,
            revealNow: () => {
                state.revealed = true;
                origOpen.call(dialog);
            },
            cancel: () => dialog._onCancelButton(),
        };

        this._pending.set(dialog, state);

        dialog.connectObject('destroy', () => {
            if (!this._pending.delete(dialog))
                return;
            this._cleanupState(dialog, state);
            if (state.notificationHandle)
                state.notificationHandle.dismissSilently();
        }, this);

        this._injectionManager.overrideMethod(dialog, 'open', orig => {
            origOpen = orig;
            return (...args) => {
                if (state.revealed)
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

                    // Defer one idle turn so ShellMountPasswordDialog finishes adding content
                    if (state.idleId) {
                        GLib.Source.remove(state.idleId);
                        state.idleId = 0;
                    }
                    state.idleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
                        state.idleId = 0;
                        if (state.revealed || !this._pending.has(dialog))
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
        });
    }
}
