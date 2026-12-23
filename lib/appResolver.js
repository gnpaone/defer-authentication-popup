import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

function appInfoToMeta(app) {
    if (!app)
        return null;
    const name = app.get_name();
    if (!name)
        return null;
    return { name, gicon: app.get_icon() };
}

function resolveAppFromXid(callerWindowRaw) {
    if (!callerWindowRaw)
        return null;

    const xid = Number.parseInt(callerWindowRaw, callerWindowRaw.startsWith('0x') ? 16 : 10);
    if (!Number.isInteger(xid) || xid <= 0)
        return null;

    const tracker = Shell.WindowTracker.get_default();
    for (const actor of global.get_window_actors()) {
        const metaWindow = actor.meta_window;
        if (metaWindow && metaWindow.get_xwindow() === xid)
            return appInfoToMeta(tracker.get_window_app(metaWindow));
    }

    return null;
}

export function resolvePromptDialogInfo(dialog) {
    const content = dialog.contentLayout.get_first_child();
    const prompt = dialog.prompt;

    const rawTitle = (
        (content && content.title) ||
        (prompt && (prompt.message || prompt.title)) ||
        ''
    ).trim();
    const rawBody = (
        (content && content.description) ||
        (prompt && prompt.description) ||
        ''
    ).trim();
    const actionId = dialog.actionId ? dialog.actionId.trim() : '';

    const callerWindow = prompt && prompt.caller_window ? prompt.caller_window.trim() : '';
    const resolvedApp = callerWindow ? resolveAppFromXid(callerWindow) : null;

    const title = resolvedApp && rawTitle
        ? `${resolvedApp.name} — ${rawTitle}`
        : (resolvedApp ? resolvedApp.name : rawTitle);
    const body = rawBody || rawTitle;

    return {
        appName: resolvedApp ? resolvedApp.name : '',
        actionId,
        title,
        body,
        gicon: resolvedApp && resolvedApp.gicon
            ? resolvedApp.gicon
            : new Gio.ThemedIcon({ name: 'dialog-password-symbolic' }),
    };
}

export function matchesBypassRules(
    rules,
    { actionId = '', appName = '', title = '', body = '' }
) {
    if (!Array.isArray(rules) || rules.length === 0)
        return false;

    const haystacks = [actionId, appName, title, body]
        .filter(Boolean)
        .map(s => s.toLowerCase());

    for (const rawRule of rules) {
        const rule = rawRule.trim().toLowerCase();
        if (!rule)
            continue;
        if (haystacks.some(h => h === rule || h.includes(rule)))
            return true;
    }

    return false;
}
