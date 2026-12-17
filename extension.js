import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { DialogInterceptor } from './lib/dialogInterceptor.js';
import { AuthNotificationManager } from './lib/notificationManager.js';
import { PolkitInterceptor } from './lib/polkitInterceptor.js';

export default class DeferredAuthNotificationsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._notificationManager = new AuthNotificationManager(this._settings);
        this._polkitInterceptor = new PolkitInterceptor(
            this._settings,
            this._notificationManager
        );
        this._dialogInterceptor = new DialogInterceptor(
            this._settings,
            this._notificationManager
        );

        this._settings.connectObject(
            'changed::intercept-polkit', () => this._syncPolkitState(),
            'changed::intercept-keyring', () => this._syncDialogInterceptorState(),
            'changed::intercept-mount', () => this._syncDialogInterceptorState(),
            this
        );

        this._syncPolkitState();
        this._syncDialogInterceptorState();
    }

    disable() {
        this._settings?.disconnectObject(this);

        this._polkitInterceptor?.stop();
        this._polkitInterceptor = null;

        this._dialogInterceptor?.stop();
        this._dialogInterceptor = null;

        this._notificationManager?.destroy();
        this._notificationManager = null;

        this._settings = null;
    }

    _syncPolkitState() {
        if (!this._settings || !this._polkitInterceptor)
            return;

        if (this._settings.get_boolean('intercept-polkit'))
            this._polkitInterceptor.start().catch(logError);
        else
            this._polkitInterceptor.stop();
    }

    _syncDialogInterceptorState() {
        if (!this._settings || !this._dialogInterceptor)
            return;

        const wantAny =
            this._settings.get_boolean('intercept-keyring') ||
            this._settings.get_boolean('intercept-mount');

        if (wantAny)
            this._dialogInterceptor.start();
        else
            this._dialogInterceptor.stop();
    }
}
