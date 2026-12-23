import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Polkit from 'gi://Polkit';
import PolkitAgent from 'gi://PolkitAgent';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';
import { wiggle } from 'resource:///org/gnome/shell/misc/animationUtils.js';

const DialogMode = {
    AUTH: 0,
    CONFIRM: 1,
};

const DIALOG_ICON_SIZE = 96;
const DELAYED_RESET_TIMEOUT = 200;
const OPEN_RETRY_INTERVAL_MS = 80;
const MAX_OPEN_RETRIES = 4;

export const PolkitAuthDialog = GObject.registerClass({
    Signals: { 'done': { param_types: [GObject.TYPE_BOOLEAN] } },
}, class extends ModalDialog.ModalDialog {
    constructor({ actionId, message, cookie, userCandidates, appName }) {
        super({ styleClass: 'prompt-dialog' });

        this.actionId = actionId;
        this.message = message;
        this._cookie = cookie;
        this._doneEmitted = false;
        this._sessionCompleted = false;
        this._session = null;
        this._sessionRequestTimeoutId = 0;
        this._openRetryTimeoutId = 0;
        this._openRetries = 0;
        this._mode = -1;

        Main.sessionMode.connectObject('updated', () => {
            this.visible = !Main.sessionMode.isLocked;
        }, this);

        this.connect('closed', this._onDialogClosed.bind(this));

        const headerContent = new Dialog.MessageDialogContent({
            title: _('Authentication Required'),
            description: message,
        });
        if (appName) {
            const appLabel = new St.Label({
                style_class: 'prompt-dialog-info-label',
                text: _('Requested by: %s').format(appName),
            });
            appLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            headerContent.add_child(appLabel);
        }
        this.contentLayout.add_child(headerContent);

        const bodyContent = new Dialog.MessageDialogContent();

        const selected = this._pickIdentity(userCandidates);
        this._user = AccountsService.UserManager.get_default().get_user(selected.userName);
        this._identityToAuth = Number.isInteger(selected.uid)
            ? Polkit.UnixUser.new(selected.uid)
            : Polkit.UnixUser.new_for_name(selected.userName);

        const userBox = new St.BoxLayout({
            style_class: 'polkit-dialog-user-layout',
            orientation: Clutter.Orientation.VERTICAL,
        });
        bodyContent.add_child(userBox);

        this._userAvatar = new UserWidget.Avatar(this._user, {
            iconSize: DIALOG_ICON_SIZE,
        });
        this._userAvatar.x_align = Clutter.ActorAlign.CENTER;
        userBox.add_child(this._userAvatar);

        this._userLabel = new St.Label({
            style_class: selected.userName === 'root'
                ? 'polkit-dialog-user-root-label'
                : 'polkit-dialog-user-label',
        });
        if (selected.userName === 'root')
            this._userLabel.text = _('Administrator');
        userBox.add_child(this._userLabel);

        const passwordBox = new St.BoxLayout({
            style_class: 'prompt-dialog-password-layout',
            orientation: Clutter.Orientation.VERTICAL,
        });

        this._passwordEntry = new St.PasswordEntry({
            style_class: 'prompt-dialog-password-entry',
            text: '',
            can_focus: true,
            visible: false,
            x_align: Clutter.ActorAlign.CENTER,
        });
        ShellEntry.addContextMenu(this._passwordEntry);
        this._passwordEntry.clutter_text.connect('activate', this._onEntryActivate.bind(this));
        this._passwordEntry.bind_property(
            'reactive',
            this._passwordEntry.clutter_text,
            'editable',
            GObject.BindingFlags.SYNC_CREATE
        );
        passwordBox.add_child(this._passwordEntry);

        const warningBox = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL });

        const capsLockWarning = new ShellEntry.CapsLockWarning();
        this._passwordEntry.bind_property(
            'visible',
            capsLockWarning,
            'visible',
            GObject.BindingFlags.SYNC_CREATE
        );
        warningBox.add_child(capsLockWarning);

        this._errorMessageLabel = new St.Label({
            style_class: 'prompt-dialog-error-label',
            visible: false,
        });
        this._errorMessageLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._errorMessageLabel.clutter_text.line_wrap = true;
        warningBox.add_child(this._errorMessageLabel);

        this._infoMessageLabel = new St.Label({
            style_class: 'prompt-dialog-info-label',
            visible: false,
        });
        this._infoMessageLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._infoMessageLabel.clutter_text.line_wrap = true;
        warningBox.add_child(this._infoMessageLabel);

        this._nullMessageLabel = new St.Label({ style_class: 'prompt-dialog-null-label' });
        this._nullMessageLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._nullMessageLabel.clutter_text.line_wrap = true;
        warningBox.add_child(this._nullMessageLabel);

        passwordBox.add_child(warningBox);
        bodyContent.add_child(passwordBox);

        this._cancelButton = this.addButton({
            label: _('Cancel'),
            action: this.cancel.bind(this),
            key: Clutter.KEY_Escape,
        });
        this._okButton = this.addButton({
            label: _('Authenticate'),
            action: this._onAuthenticateButtonPressed.bind(this),
            reactive: false,
        });
        this._okButton.bind_property(
            'reactive',
            this._okButton,
            'can-focus',
            GObject.BindingFlags.SYNC_CREATE
        );

        this._passwordEntry.clutter_text.connect('text-changed', text => {
            this._okButton.reactive = text.get_text().length > 0;
        });

        this.contentLayout.add_child(bodyContent);

        this._user.connectObject(
            'notify::is-loaded', this._onUserChanged.bind(this),
            'changed', this._onUserChanged.bind(this),
            this
        );
        this._onUserChanged();
    }

    _pickIdentity(userCandidates) {
        const currentUser = GLib.get_user_name();
        const byCurrent = userCandidates.find(c => c.userName === currentUser);
        if (byCurrent)
            return byCurrent;

        const byRoot = userCandidates.find(c => c.userName === 'root' || c.uid === 0);
        if (byRoot)
            return byRoot;

        if (userCandidates.length > 0)
            return userCandidates[0];

        return { uid: null, userName: currentUser };
    }

    _initiateSession() {
        this._destroySession(DELAYED_RESET_TIMEOUT);

        this._session = new PolkitAgent.Session({
            identity: this._identityToAuth,
            cookie: this._cookie,
        });
        this._session.connectObject(
            'completed', this._onSessionCompleted.bind(this),
            'request', this._onSessionRequest.bind(this),
            'show-error', this._onSessionShowError.bind(this),
            'show-info', this._onSessionShowInfo.bind(this),
            this
        );
        this._session.initiate();
    }

    _ensureOpen(focusEntry = false) {
        if (this.open()) {
            if (focusEntry && this._passwordEntry.visible)
                this._passwordEntry.grab_key_focus();
            return;
        }

        // Wait briefly if a closing popup menu has not released its grab yet
        if (this._openRetries < MAX_OPEN_RETRIES) {
            this._openRetries++;
            if (this._openRetryTimeoutId) {
                GLib.Source.remove(this._openRetryTimeoutId);
                this._openRetryTimeoutId = 0;
            }
            this._openRetryTimeoutId = GLib.timeout_add_once(
                GLib.PRIORITY_DEFAULT,
                OPEN_RETRY_INTERVAL_MS,
                () => {
                    this._openRetryTimeoutId = 0;
                    if (!this._doneEmitted)
                        this._ensureOpen(focusEntry);
                }
            );
            return;
        }

        console.error(`Failed to open Polkit modal dialog for action ${this.actionId}`);
        this._emitDone(true);
    }

    _emitDone(dismissed) {
        if (!this._doneEmitted) {
            this._doneEmitted = true;
            this.emit('done', dismissed);
        }
    }

    _onEntryActivate() {
        const response = this._passwordEntry.get_text();
        if (response.length === 0 || !this._session)
            return;

        this._passwordEntry.reactive = false;
        this._okButton.reactive = false;

        this._session.response(response);
        this._errorMessageLabel.hide();
        this._infoMessageLabel.hide();
        this._nullMessageLabel.show();
    }

    _onAuthenticateButtonPressed() {
        if (this._mode === DialogMode.CONFIRM)
            this._initiateSession();
        else
            this._onEntryActivate();
    }

    _onSessionCompleted(_session, gainedAuthorization) {
        if (this._sessionCompleted || this._doneEmitted)
            return;

        this._sessionCompleted = true;

        if (gainedAuthorization) {
            this._emitDone(false);
            return;
        }

        if (!this._errorMessageLabel.visible) {
            this._errorMessageLabel.set_text(_('Sorry, that didn’t work. Please try again.'));
            this._errorMessageLabel.show();
            this._infoMessageLabel.hide();
            this._nullMessageLabel.hide();
            wiggle(this._passwordEntry);
        }

        this._initiateSession();
    }

    _onSessionRequest(_session, request, echoOn) {
        if (this._sessionRequestTimeoutId) {
            GLib.Source.remove(this._sessionRequestTimeoutId);
            this._sessionRequestTimeoutId = 0;
        }

        if (request === 'Password:' || request === 'Password: ')
            this._passwordEntry.hint_text = _('Password');
        else
            this._passwordEntry.hint_text = request.replace(/: *$/, '').trim();

        this._passwordEntry.password_visible = echoOn;
        this._passwordEntry.show();
        this._passwordEntry.set_text('');
        this._passwordEntry.reactive = true;
        this._okButton.reactive = false;

        this._ensureOpen(true);
    }

    _onSessionShowError(_session, text) {
        this._passwordEntry.set_text('');
        this._errorMessageLabel.set_text(text);
        this._errorMessageLabel.show();
        this._infoMessageLabel.hide();
        this._nullMessageLabel.hide();
        this._ensureOpen(false);
    }

    _onSessionShowInfo(_session, text) {
        this._passwordEntry.set_text('');
        this._infoMessageLabel.set_text(text);
        this._infoMessageLabel.show();
        this._errorMessageLabel.hide();
        this._nullMessageLabel.hide();
        this._ensureOpen(false);
    }

    _destroySession(delay = 0) {
        if (this._session) {
            this._session.disconnectObject(this);
            if (!this._sessionCompleted)
                this._session.cancel();
            this._session = null;
        }
        this._sessionCompleted = false;

        const resetDialog = () => {
            this._sessionRequestTimeoutId = 0;

            if (this.state !== ModalDialog.State.OPENED)
                return;

            this._passwordEntry.hide();
            this._cancelButton.grab_key_focus();
            this._okButton.reactive = false;
        };

        if (this._sessionRequestTimeoutId) {
            GLib.Source.remove(this._sessionRequestTimeoutId);
            this._sessionRequestTimeoutId = 0;
        }

        if (delay) {
            this._sessionRequestTimeoutId = GLib.timeout_add_once(
                GLib.PRIORITY_DEFAULT,
                delay,
                resetDialog
            );
        } else {
            resetDialog();
        }
    }

    _onUserChanged() {
        if (!this._user.is_loaded)
            return;

        const userName = this._user.get_user_name();
        const realName = this._user.get_real_name();

        if (userName !== 'root')
            this._userLabel.set_text(realName);

        this._userAvatar.update();

        if (this._user.get_password_mode() === AccountsService.UserPasswordMode.NONE) {
            if (this._mode === DialogMode.CONFIRM)
                return;

            this._mode = DialogMode.CONFIRM;
            this._destroySession();
            this._okButton.reactive = true;
            this._ensureOpen(false);
        } else {
            if (this._mode === DialogMode.AUTH)
                return;

            this._mode = DialogMode.AUTH;
            this._initiateSession();
        }
    }

    close(timestamp) {
        if (this.state === ModalDialog.State.CLOSED)
            this._onDialogClosed();
        super.close(timestamp);
    }

    cancel() {
        this._emitDone(true);
    }

    _onDialogClosed() {
        Main.sessionMode.disconnectObject(this);

        if (this._openRetryTimeoutId) {
            GLib.Source.remove(this._openRetryTimeoutId);
            this._openRetryTimeoutId = 0;
        }

        if (this._sessionRequestTimeoutId) {
            GLib.Source.remove(this._sessionRequestTimeoutId);
            this._sessionRequestTimeoutId = 0;
        }

        if (this._user) {
            this._user.disconnectObject(this);
            this._user = null;
        }

        this._destroySession();
    }
});
