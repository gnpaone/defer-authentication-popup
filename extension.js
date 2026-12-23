import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { DialogInterceptor } from './lib/dialogInterceptor.js';
import { AuthNotificationManager } from './lib/notificationManager.js';
import { PolkitInterceptor } from './lib/polkitInterceptor.js';

export default class DeferAuthPopupExtension extends Extension {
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

        this._polkitInterceptor.start().catch(console.error);
        this._dialogInterceptor.start();
    }

    disable() {
        this._polkitInterceptor.stop();
        this._polkitInterceptor = null;

        this._dialogInterceptor.stop();
        this._dialogInterceptor = null;

        this._notificationManager.destroy();
        this._notificationManager = null;

        this._settings = null;
    }
}
