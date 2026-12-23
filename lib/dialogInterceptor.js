import GLib from 'gi://GLib';

import { gettext as _, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import { matchesBypassRules, resolvePromptDialogInfo } from './appResolver.js';

export class DialogInterceptor {
    constructor(settings, notificationManager) {
        this._settings = settings;
        this._notificationManager = notificationManager;
        this._injectionManager = new InjectionManager();
        this._pending = new Map();
    }

    start() {
        Main.layoutManager.modalDialogGroup.connectObject(
            'child-added',
            (_group, actor) => this._onModalDialogAdded(actor),
            this
        );
    }

    stop() {
        Main.layoutManager.modalDialogGroup.disconnectObject(this);

        for (const [dialog, state] of Array.from(this._pending.entries())) {
            this._cleanupState(dialog, state);
            if (state.notificationHandle)
                state.notificationHandle.dismissSilently();

            if (state.notified && !state.revealed) {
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
        if (this._pending.has(actor) || !(actor instanceof ModalDialog.ModalDialog))
            return;

        this._hookModalDialog(actor);
    }

    _cleanupState(dialog, state) {
        if (state.idleId) {
            GLib.Source.remove(state.idleId);
            state.idleId = 0;
        }
        if (dialog.prompt)
            dialog.prompt.disconnectObject(this);
        dialog.disconnectObject(this);
        this._injectionManager.restoreMethod(dialog, 'open');
    }

    _cancelPromptDialog(dialog) {
        if (dialog.prompt) {
            dialog.prompt.cancel();
            return;
        }

        const cancelButton = dialog.buttonLayout.get_first_child();
        if (cancelButton)
            cancelButton.emit('clicked', 1);
        else
            dialog.close();
    }

    _hookModalDialog(dialog) {
        let origOpen = null;
        const state = {
            revealed: false,
            notified: false,
            idleId: 0,
            notificationHandle: null,
            revealNow: () => {
                state.revealed = true;
                if (!origOpen.call(dialog))
                    return;

                if (dialog._passwordEntry && dialog._passwordEntry.visible)
                    dialog._passwordEntry.grab_key_focus();
                else if (dialog._confirmEntry && dialog._confirmEntry.visible)
                    dialog._confirmEntry.grab_key_focus();
            },
            cancel: () => this._cancelPromptDialog(dialog),
        };

        this._pending.set(dialog, state);

        const release = () => {
            if (!this._pending.delete(dialog))
                return;
            this._cleanupState(dialog, state);
            if (state.notificationHandle)
                state.notificationHandle.dismissSilently();
        };

        dialog.connectObject('destroy', release, this);

        this._injectionManager.overrideMethod(dialog, 'open', orig => {
            origOpen = orig;
            return (...args) => {
                const dialogBox = dialog.dialogLayout.get_first_child();
                if (!dialogBox || !dialogBox.has_style_class_name('prompt-dialog')) {
                    if (this._pending.delete(dialog))
                        this._cleanupState(dialog, state);
                    return origOpen.apply(dialog, args);
                }

                if (state.revealed)
                    return origOpen.apply(dialog, args);

                if (!state.notified) {
                    state.notified = true;
                    if (dialog.prompt)
                        dialog.prompt.connectObject('prompt-close', release, this);

                    if (state.idleId) {
                        GLib.Source.remove(state.idleId);
                        state.idleId = 0;
                    }

                    state.idleId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
                        state.idleId = 0;
                        if (state.revealed || !this._pending.has(dialog))
                            return;

                        const info = resolvePromptDialogInfo(dialog);
                        const bypass = matchesBypassRules(this._settings.get_strv('bypass-rules'), {
                            actionId: info.actionId,
                            appName: info.appName,
                            title: info.title,
                            body: info.body,
                        });

                        if (bypass) {
                            state.revealNow();
                            return;
                        }

                        let body = info.body;
                        if (
                            info.actionId &&
                            this._settings.get_boolean('show-command-details')
                        ) {
                            body = body ? `${body}\n${info.actionId}` : info.actionId;
                        }

                        state.notificationHandle = this._notificationManager.enqueue({
                            title: info.title || _('Authentication Required'),
                            body,
                            gicon: info.gicon,
                            actionLabel: _('Authenticate'),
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
