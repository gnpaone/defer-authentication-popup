import AccountsService from 'gi://AccountsService';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const SHELL_ONLY_ANCESTOR_NAMES = new Set([
    'systemd',
    'gnome-session',
    'gnome-shell',
    'gdm-wayland-session',
    'gdm-x-session',
    'bash',
    'sh',
    'zsh',
    'fish',
    'dash',
    'su',
    'sudo',
    'pkexec',
    'env',
    'dbus-daemon',
    'dbus-broker',
]);

let _passwdCache = null;
let _filePromisified = false;

function ensureFilePromisified() {
    if (_filePromisified)
        return;
    _filePromisified = true;
    Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
}

async function readBytesFileAsync(path) {
    ensureFilePromisified();
    try {
        const file = Gio.File.new_for_path(path);
        const [contents] = await file.load_contents_async(null);
        return contents && contents.length > 0 ? contents : null;
    } catch {
        return null;
    }
}

async function readTextFileAsync(path) {
    const bytes = await readBytesFileAsync(path);
    if (!bytes)
        return null;
    try {
        return new TextDecoder().decode(bytes);
    } catch {
        return null;
    }
}

async function getPasswdMap() {
    if (_passwdCache)
        return _passwdCache;

    const map = new Map();
    const content = await readTextFileAsync('/etc/passwd');
    if (content) {
        for (const line of content.split('\n')) {
            if (!line || line.startsWith('#'))
                continue;
            const parts = line.split(':');
            if (parts.length >= 3) {
                const uid = Number.parseInt(parts[2], 10);
                if (Number.isInteger(uid) && parts[0])
                    map.set(uid, parts[0]);
            }
        }
    }
    _passwdCache = map;
    return map;
}

export async function resolveUsernameForUid(uid) {
    if (uid === 0)
        return 'root';

    try {
        const manager = AccountsService.UserManager.get_default();
        const user = manager?.get_user_by_id(uid);
        const name = user?.get_user_name?.();
        if (name)
            return name;
    } catch {
    }

    const passwdMap = await getPasswdMap();
    return passwdMap.get(uid) ?? null;
}

function parsePid(rawValue) {
    if (!rawValue)
        return 0;
    const pid = Number.parseInt(String(rawValue).split(',')[0].trim(), 10);
    return Number.isInteger(pid) && pid > 1 ? pid : 0;
}

async function readProcInfo(pid) {
    if (!pid || pid <= 1)
        return null;

    const [statText, commRaw, cmdlineBytes] = await Promise.all([
        readTextFileAsync(`/proc/${pid}/stat`),
        readTextFileAsync(`/proc/${pid}/comm`),
        readBytesFileAsync(`/proc/${pid}/cmdline`),
    ]);

    let ppid = 0;
    if (statText) {
        const closeParen = statText.lastIndexOf(')');
        if (closeParen !== -1) {
            const after = statText.slice(closeParen + 1).trim().split(/\s+/);
            const parsedPpid = Number.parseInt(after[1], 10);
            if (Number.isInteger(parsedPpid) && parsedPpid > 0)
                ppid = parsedPpid;
        }
    }

    const comm = commRaw?.trim() || null;

    let cmdline = null;
    if (cmdlineBytes) {
        try {
            cmdline = new TextDecoder()
                .decode(cmdlineBytes)
                .replace(/\0+/g, ' ')
                .trim() || null;
        } catch {
            cmdline = null;
        }
    }

    return { pid, ppid, comm, cmdline };
}

function lookupDesktopAppByExecutable(executableOrName) {
    if (!executableOrName)
        return null;

    const base = GLib.path_get_basename(executableOrName).trim();
    if (!base || SHELL_ONLY_ANCESTOR_NAMES.has(base))
        return null;

    const appSystem = Shell.AppSystem.get_default();
    const directCandidates = [
        `${base}.desktop`,
        `${base.toLowerCase()}.desktop`,
    ];

    for (const desktopId of directCandidates) {
        const app = appSystem.lookup_app(desktopId);
        if (app)
            return app;
    }

    try {
        const groups = Gio.DesktopAppInfo.search(base);
        for (const group of groups) {
            for (const desktopId of group) {
                const info = Gio.DesktopAppInfo.new(desktopId);
                if (!info)
                    continue;
                const exec = info.get_executable?.() || '';
                const execBase = exec ? GLib.path_get_basename(exec) : '';
                if (execBase === base || desktopId.toLowerCase().includes(base.toLowerCase())) {
                    return appSystem.lookup_app(desktopId) ?? info;
                }
            }
        }
    } catch {
    }

    return null;
}

function appInfoToMeta(appOrInfo) {
    if (!appOrInfo)
        return null;
    const name = appOrInfo.get_name?.() || appOrInfo.get_display_name?.() || null;
    const gicon = appOrInfo.get_icon?.() || null;
    if (!name)
        return null;
    return { name, gicon };
}

export function resolveIcon(gicon, iconName) {
    if (gicon)
        return gicon;

    if (iconName) {
        try {
            if (iconName.startsWith('/'))
                return Gio.Icon.new_for_string(iconName);
            return new Gio.ThemedIcon({ name: iconName });
        } catch {
        }
    }

    return new Gio.ThemedIcon({ name: 'dialog-password-symbolic' });
}

async function findAppInAncestors(startPid, tracker) {
    let curPid = startPid;
    const visited = new Set();

    for (let depth = 0; depth < 8 && curPid > 1 && !visited.has(curPid); depth++) {
        visited.add(curPid);
        const app = tracker.get_app_from_pid(curPid);
        if (app) {
            const meta = appInfoToMeta(app);
            if (meta)
                return meta;
        }

        const proc = await readProcInfo(curPid);
        if (!proc || !proc.ppid || proc.ppid <= 1)
            break;
        curPid = proc.ppid;
    }

    return null;
}

export async function resolvePolkitRequestInfo({ actionId, message, iconName, details, actionMeta }) {
    const tracker = Shell.WindowTracker.get_default();
    const subjectPid = parsePid(details?.['polkit.subject-pid']);
    const callerPid = parsePid(details?.['polkit.caller-pid']);
    const programPath = details?.program?.trim() || '';
    const commandLine = details?.command_line?.trim() || '';
    const programBase = programPath ? GLib.path_get_basename(programPath) : '';

    let resolvedApp = null;

    for (const pid of [subjectPid, callerPid]) {
        if (!pid)
            continue;
        const directApp = appInfoToMeta(tracker.get_app_from_pid(pid));
        if (directApp) {
            resolvedApp = directApp;
            break;
        }
    }

    if (!resolvedApp && programBase)
        resolvedApp = appInfoToMeta(lookupDesktopAppByExecutable(programBase));

    const procInfo =
        (await readProcInfo(callerPid)) ??
        (await readProcInfo(subjectPid));
    if (!resolvedApp && procInfo?.comm && !SHELL_ONLY_ANCESTOR_NAMES.has(procInfo.comm))
        resolvedApp = appInfoToMeta(lookupDesktopAppByExecutable(procInfo.comm));

    const ancestorApp =
        (await findAppInAncestors(callerPid, tracker)) ??
        (await findAppInAncestors(subjectPid, tracker));

    if (!resolvedApp && ancestorApp) {
        if (programBase && !SHELL_ONLY_ANCESTOR_NAMES.has(programBase)) {
            resolvedApp = {
                name: `${programBase} (${ancestorApp.name})`,
                gicon: ancestorApp.gicon,
            };
        } else {
            resolvedApp = ancestorApp;
        }
    }

    if (!resolvedApp) {
        if (programBase) {
            resolvedApp = {
                name: programBase,
                gicon: ancestorApp?.gicon ?? null,
            };
        } else if (actionMeta?.vendorName) {
            resolvedApp = {
                name: actionMeta.vendorName,
                gicon: null,
            };
        } else if (procInfo?.comm) {
            resolvedApp = {
                name: procInfo.comm,
                gicon: null,
            };
        } else {
            resolvedApp = {
                name: actionId || 'System Policy',
                gicon: null,
            };
        }
    }

    const fallbackIconName = iconName || actionMeta?.iconName || 'dialog-password-symbolic';
    const gicon = resolveIcon(resolvedApp.gicon, fallbackIconName);

    return {
        appName: resolvedApp.name,
        gicon,
        programBase,
        commandLine,
        callerCmdline: procInfo?.cmdline || '',
        reason: message || actionMeta?.description || actionId || 'Authentication is required.',
        actionDescription: actionMeta?.description || '',
    };
}

export function resolveKeyringRequestInfo(prompt) {
    const title = prompt?.title?.trim() || '';
    const message = prompt?.message?.trim() || '';
    const description = prompt?.description?.trim() || '';
    const callerWindowRaw = prompt?.caller_window?.trim() || '';

    let resolvedApp = null;
    if (callerWindowRaw) {
        const xid = Number.parseInt(callerWindowRaw, callerWindowRaw.startsWith('0x') ? 16 : 10);
        if (Number.isInteger(xid) && xid > 0) {
            const tracker = Shell.WindowTracker.get_default();
            for (const actor of global.get_window_actors()) {
                const metaWindow = actor.meta_window;
                if (!metaWindow)
                    continue;
                try {
                    if (metaWindow.get_xwindow?.() === xid) {
                        resolvedApp = appInfoToMeta(tracker.get_window_app(metaWindow));
                        break;
                    }
                } catch {
                }
            }
        }
    }

    const combinedText = `${title}\n${message}\n${description}`.toLowerCase();
    const isSsh = combinedText.includes('ssh') || combinedText.includes('private key');

    const appName =
        resolvedApp?.name ||
        (isSsh ? 'SSH Key Agent' : 'GNOME Keyring');

    const promptHeading = message || title || (isSsh ? 'Unlock Private Key' : 'Unlock Keyring');
    const reason = description || message || 'An application wants access to a locked keyring.';

    const gicon = resolveIcon(
        resolvedApp?.gicon ?? null,
        isSsh ? 'application-certificate-symbolic' : 'dialog-password-symbolic'
    );

    return {
        appName,
        promptHeading,
        reason,
        gicon,
    };
}

export function resolveMountRequestInfo(dialog) {
    const content = dialog?.contentLayout?.get_first_child?.();
    const title = content?.title?.trim() || 'Encrypted Volume / Share';
    const description = content?.description?.trim() || 'A password is required to unlock and mount this location.';

    return {
        appName: 'Disk & Mount Manager',
        promptHeading: title,
        reason: description,
        gicon: resolveIcon(null, 'drive-harddisk-symbolic'),
    };
}

export function matchesBypassRules(
    rules,
    { sourceType = '', actionId = '', appName = '', program = '', commandLine = '' }
) {
    if (!Array.isArray(rules) || rules.length === 0)
        return false;

    const haystacks = [sourceType, actionId, appName, program, commandLine]
        .filter(Boolean)
        .map(s => s.toLowerCase());

    for (const rawRule of rules) {
        const rule = String(rawRule ?? '').trim().toLowerCase();
        if (!rule)
            continue;
        if (haystacks.some(h => h === rule || h.includes(rule)))
            return true;
    }

    return false;
}
