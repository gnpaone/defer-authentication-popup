import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Polkit from 'gi://Polkit';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    matchesBypassRules,
    resolvePolkitRequestInfo,
    resolveUsernameForUid,
} from './appResolver.js';
import { PolkitAuthDialog } from './polkitDialog.js';

const AGENT_OBJECT_PATH = '/org/gnome/PolicyKit1/DeferredAuthenticationAgent';

const AGENT_DBUS_XML = `
<node>
  <interface name="org.freedesktop.PolicyKit1.AuthenticationAgent">
    <method name="BeginAuthentication">
      <arg type="s" name="action_id" direction="in"/>
      <arg type="s" name="message" direction="in"/>
      <arg type="s" name="icon_name" direction="in"/>
      <arg type="a{ss}" name="details" direction="in"/>
      <arg type="s" name="cookie" direction="in"/>
      <arg type="a(sa{sv})" name="identities" direction="in"/>
    </method>
    <method name="CancelAuthentication">
      <arg type="s" name="cookie" direction="in"/>
    </method>
  </interface>
</node>`;

let _promisified = false;
function ensurePromisified() {
    if (_promisified)
        return;
    _promisified = true;
    Gio._promisify(Polkit.Authority, 'get_async', 'get_finish');
    Gio._promisify(Polkit.UnixSession, 'new_for_process', 'new_for_process_finish');
    Gio._promisify(
        Polkit.Authority.prototype,
        'register_authentication_agent',
        'register_authentication_agent_finish'
    );
    Gio._promisify(
        Polkit.Authority.prototype,
        'enumerate_actions',
        'enumerate_actions_finish'
    );
}

export class PolkitInterceptor {
    constructor(settings, notificationManager) {
        ensurePromisified();

        this._settings = settings;
        this._notificationManager = notificationManager;

        this._active = false;
        this._epoch = 0;
        this._registered = false;
        this._retryDelayId = 0;

        this._authority = null;
        this._subject = null;
        this._dbusImpl = null;

        this._polkitComponent = null;
        this._origComponentEnable = null;
        this._hadOwnComponentEnable = false;
        this._origEnableComponent = null;
        this._hadOwnEnableComponent = false;

        this._actionMetaMap = new Map();
        this._pendingByCookie = new Map();
    }

    async start() {
        if (this._active)
            return;

        this._active = true;
        const myEpoch = ++this._epoch;

        this._hookComponentManager();

        let polkitComponent = null;
        try {
            polkitComponent = await Main.componentManager._ensureComponent('polkitAgent');
        } catch (e) {
            logError(e, 'defer-authentication-popup: Failed to resolve polkitAgent component');
        }

        if (!this._active || this._epoch !== myEpoch)
            return;

        if (polkitComponent) {
            this._polkitComponent = polkitComponent;
            this._hadOwnComponentEnable = Object.prototype.hasOwnProperty.call(
                polkitComponent,
                'enable'
            );
            this._origComponentEnable = polkitComponent.enable;
            polkitComponent.enable = () => { };
            polkitComponent.disable();
        }

        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(AGENT_DBUS_XML, this);
            this._dbusImpl.export(Gio.DBus.system, AGENT_OBJECT_PATH);

            this._authority = await Polkit.Authority.get_async(null);
            if (!this._active || this._epoch !== myEpoch) {
                this._cleanupRegistration();
                return;
            }

            const pid = new Gio.Credentials().get_unix_pid();
            this._subject = await Polkit.UnixSession.new_for_process(pid, null);
            if (!this._active || this._epoch !== myEpoch) {
                this._cleanupRegistration();
                return;
            }

            const locale = GLib.get_language_names()[0] || 'C';
            try {
                await this._authority.register_authentication_agent(
                    this._subject,
                    locale,
                    AGENT_OBJECT_PATH,
                    null
                );
            } catch {
                this._polkitComponent?.disable();
                await this._delayMs(80);
                if (!this._active || this._epoch !== myEpoch) {
                    this._cleanupRegistration();
                    return;
                }
                await this._authority.register_authentication_agent(
                    this._subject,
                    locale,
                    AGENT_OBJECT_PATH,
                    null
                );
            }

            this._registered = true;
            this._authority.connectObject('changed', () => {
                this._refreshActionCache().catch(() => { });
            }, this);
            this._refreshActionCache().catch(() => { });
        } catch (e) {
            logError(e, 'defer-authentication-popup: Failed to register custom Polkit agent');
            this._cleanupRegistration();
            this._restoreComponentManagerAndShellAgent();
        }
    }

    _delayMs(ms) {
        if (this._retryDelayId) {
            GLib.Source.remove(this._retryDelayId);
            this._retryDelayId = 0;
        }
        return new Promise(resolve => {
            this._retryDelayId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, () => {
                this._retryDelayId = 0;
                resolve();
            });
        });
    }

    stop() {
        if (!this._active)
            return;

        this._active = false;
        this._epoch++;

        if (this._retryDelayId) {
            GLib.Source.remove(this._retryDelayId);
            this._retryDelayId = 0;
        }

        for (const [cookie, entry] of Array.from(this._pendingByCookie.entries())) {
            this._pendingByCookie.delete(cookie);
            entry.notificationHandle?.dismissSilently();
            if (entry.dialog) {
                entry.dialog.close();
                entry.dialog = null;
            }
            this._finishInvocation(entry, true);
        }

        this._cleanupRegistration();
        this._restoreComponentManagerAndShellAgent();
    }

    _hookComponentManager() {
        const cm = Main.componentManager;
        if (!cm || this._origEnableComponent)
            return;

        this._hadOwnEnableComponent = Object.prototype.hasOwnProperty.call(
            cm,
            '_enableComponent'
        );
        this._origEnableComponent = cm._enableComponent;

        const interceptor = this;
        cm._enableComponent = async function (name, ...args) {
            if (name === 'polkitAgent' && interceptor._active) {
                const component = await this._ensureComponent(name);
                if (component && interceptor._active) {
                    if (!interceptor._polkitComponent) {
                        interceptor._polkitComponent = component;
                        interceptor._hadOwnComponentEnable =
                            Object.prototype.hasOwnProperty.call(component, 'enable');
                        interceptor._origComponentEnable = component.enable;
                        component.enable = () => { };
                    }
                    component.disable();
                }
                return;
            }
            return interceptor._origEnableComponent.call(this, name, ...args);
        };
    }

    _restoreComponentManagerAndShellAgent() {
        const cm = Main.componentManager;
        if (cm && this._origEnableComponent) {
            if (this._hadOwnEnableComponent)
                cm._enableComponent = this._origEnableComponent;
            else
                delete cm._enableComponent;
        }
        this._origEnableComponent = null;
        this._hadOwnEnableComponent = false;

        if (this._polkitComponent) {
            if (this._origComponentEnable) {
                if (this._hadOwnComponentEnable)
                    this._polkitComponent.enable = this._origComponentEnable;
                else
                    delete this._polkitComponent.enable;
            }
            if (
                Main.sessionMode.components.includes('polkitAgent') &&
                !Main.sessionMode.isLocked
            ) {
                this._polkitComponent.enable();
            }
        }
        this._polkitComponent = null;
        this._origComponentEnable = null;
        this._hadOwnComponentEnable = false;
    }

    _cleanupRegistration() {
        this._authority?.disconnectObject(this);

        if (this._registered && this._authority && this._subject) {
            try {
                this._authority.unregister_authentication_agent_sync(
                    this._subject,
                    AGENT_OBJECT_PATH,
                    null
                );
            } catch (e) {
                logError(e, 'defer-authentication-popup: Error unregistering Polkit agent');
            }
        }
        this._registered = false;

        if (this._dbusImpl) {
            try {
                this._dbusImpl.unexport();
            } catch {
            }
            this._dbusImpl = null;
        }

        this._authority = null;
        this._subject = null;
    }

    async _refreshActionCache() {
        if (!this._authority || !this._active)
            return;

        const actions = await this._authority.enumerate_actions(null);
        if (!this._active || !Array.isArray(actions))
            return;

        const nextMap = new Map();
        for (const action of actions) {
            const id = action.get_action_id();
            if (!id)
                continue;
            nextMap.set(id, {
                vendorName: action.get_vendor_name() || '',
                description: action.get_description() || '',
                iconName: action.get_icon_name() || '',
                message: action.get_message() || '',
            });
        }
        this._actionMetaMap = nextMap;
    }

    async BeginAuthenticationAsync(
        [actionId, message, iconName, details, cookie, identities],
        invocation
    ) {
        if (!this._active) {
            invocation.return_dbus_error(
                'org.freedesktop.PolicyKit1.Error.Cancelled',
                'Authentication agent is inactive'
            );
            return;
        }

        if (this._pendingByCookie.has(cookie)) {
            const stale = this._pendingByCookie.get(cookie);
            this._pendingByCookie.delete(cookie);
            stale.notificationHandle?.dismissSilently();
            stale.dialog?.close();
            this._finishInvocation(stale, true);
        }

        const startEpoch = this._epoch;
        const entry = {
            cookie,
            actionId,
            message,
            userCandidates: [],
            appInfo: null,
            invocation,
            finished: false,
            dialog: null,
            notificationHandle: null,
        };
        this._pendingByCookie.set(cookie, entry);

        try {
            const actionMeta = this._actionMetaMap.get(actionId) ?? null;
            const [userCandidates, appInfo] = await Promise.all([
                this._extractUserCandidates(identities),
                resolvePolkitRequestInfo({
                    actionId,
                    message,
                    iconName,
                    details,
                    actionMeta,
                }),
            ]);

            if (
                !this._active ||
                this._epoch !== startEpoch ||
                this._pendingByCookie.get(cookie) !== entry ||
                entry.finished
            ) {
                return;
            }

            entry.userCandidates = userCandidates;
            entry.appInfo = appInfo;

            const bypassRules = this._settings.get_strv('bypass-rules');
            const shouldBypass = matchesBypassRules(bypassRules, {
                sourceType: 'polkit',
                actionId,
                appName: appInfo.appName,
                program: appInfo.programBase,
                commandLine: appInfo.commandLine,
            });

            if (shouldBypass) {
                this._openDialogForEntry(entry);
                return;
            }

            const body = this._formatNotificationBody(entry);
            entry.notificationHandle = this._notificationManager.enqueue({
                title: `${appInfo.appName} — ${_('Authorization Required')}`,
                body,
                gicon: appInfo.gicon,
                actionLabel: _('Authenticate'),
                onOpen: () => this._openDialogForEntry(entry),
                onDismiss: () => {
                    if (this._pendingByCookie.get(cookie) === entry)
                        this._pendingByCookie.delete(cookie);
                    this._finishInvocation(entry, true);
                },
            });
        } catch (e) {
            logError(e, 'defer-authentication-popup: Failed to process Polkit request');
            if (this._pendingByCookie.get(cookie) === entry)
                this._pendingByCookie.delete(cookie);
            this._finishInvocation(entry, true);
        }
    }

    CancelAuthentication(cookie) {
        const entry = this._pendingByCookie.get(cookie);
        if (!entry)
            return;

        this._pendingByCookie.delete(cookie);
        entry.notificationHandle?.dismissSilently();
        entry.notificationHandle = null;

        if (entry.dialog) {
            const dialog = entry.dialog;
            entry.dialog = null;
            dialog.close();
        }

        this._finishInvocation(entry, false, true);
    }

    async _extractUserCandidates(identities) {
        const result = [];
        if (!Array.isArray(identities))
            return result;

        for (const [kind, props] of identities) {
            if (kind !== 'unix-user' || !props)
                continue;
            const rawUid = props.uid instanceof GLib.Variant ? props.uid.deepUnpack() : props.uid;
            const uid = Number(rawUid);
            if (!Number.isInteger(uid) || uid < 0)
                continue;
            const userName = await resolveUsernameForUid(uid);
            if (userName)
                result.push({ uid, userName });
        }
        return result;
    }

    _formatNotificationBody(entry) {
        const { appInfo, actionId, userCandidates } = entry;
        const lines = [appInfo.reason];

        if (this._settings.get_boolean('show-command-details')) {
            const extras = [];
            if (appInfo.commandLine && !appInfo.reason.includes(appInfo.commandLine))
                extras.push(_('Command: %s').format(appInfo.commandLine));
            else if (
                appInfo.actionDescription &&
                appInfo.actionDescription !== appInfo.reason &&
                !appInfo.reason.includes(appInfo.actionDescription)
            )
                extras.push(_('Action: %s').format(appInfo.actionDescription));

            const currentUser = GLib.get_user_name();
            const needsRoot = !userCandidates.some(c => c.userName === currentUser) &&
                userCandidates.some(c => c.userName === 'root' || c.uid === 0);
            if (needsRoot)
                extras.push(_('Target user: Administrator'));

            if (actionId && !appInfo.commandLine)
                extras.push(actionId);

            if (extras.length > 0)
                lines.push(extras.join(' · '));
        }

        return lines.join('\n');
    }

    _openDialogForEntry(entry) {
        if (!this._active || entry.finished || !this._pendingByCookie.has(entry.cookie))
            return;

        if (entry.dialog)
            return;

        const dialog = new PolkitAuthDialog({
            actionId: entry.actionId,
            message: entry.message,
            cookie: entry.cookie,
            userCandidates: entry.userCandidates,
            appName: entry.appInfo.appName,
        });
        entry.dialog = dialog;

        dialog.connect('done', (_dlg, dismissed) => {
            if (this._pendingByCookie.get(entry.cookie) === entry)
                this._pendingByCookie.delete(entry.cookie);

            entry.dialog = null;
            dialog.close();
            this._finishInvocation(entry, dismissed);
        });
    }

    _finishInvocation(entry, dismissed, serverCancelled = false) {
        if (entry.finished)
            return;
        entry.finished = true;

        try {
            if (dismissed && !serverCancelled) {
                entry.invocation.return_dbus_error(
                    'org.freedesktop.PolicyKit1.Error.Cancelled',
                    'Authentication dialog was dismissed by the user'
                );
            } else {
                entry.invocation.return_value(null);
            }
        } catch (e) {
            logError(e, 'defer-authentication-popup: Error completing Polkit invocation');
        }
    }
}
