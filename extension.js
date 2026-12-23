import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { DialogInterceptor } from './lib/dialogInterceptor.js';
import { AuthNotificationManager } from './lib/notificationManager.js';

export default class DeferAuthPopupExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._notificationManager = new AuthNotificationManager(this._settings);
        this._dialogInterceptor = new DialogInterceptor(
            this._settings,
            this._notificationManager
        );
        this._dialogInterceptor.start();
    }

    disable() {
        this._dialogInterceptor.stop();
        this._dialogInterceptor = null;
        this._notificationManager.destroy();
        this._notificationManager = null;
        this._settings = null;
    }
}
