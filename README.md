<p align="center">
  <img src="icons/defer-auth-popup.png" width="96" height="96" alt="Defer Authentication Popup icon">
</p>

# Defer Authentication Popup

A GNOME Shell extension that defers sudden password and authorization popups into notifications. The password prompt only opens when you click the notification.

## Features

- **Deferred Prompt Dialogs**: Holds back GNOME Shell prompt dialog modals and opens them only when you click the notification.
- **Notification Tray Integration**: Sends deferred prompts to `"Authorization Requests"` in the notification shade.
- **Prompt Details**: Displays the dialog title, reason text, and Polkit action ID (plus calling app name and icon when available via window XID).
- **Safe Dismissal**: Dismissing a notification cancels the underlying prompt so waiting applications do not hang.
- **Bypass Rules & Urgency**: Configure notification urgency (`Normal`, `High`, `Critical`), toggle **Authenticate** / **Dismiss** action buttons and Polkit action ID details, and add comma-separated bypass patterns (prompt titles, descriptions, app names, or Polkit action IDs) for prompts that should open right away.

## Installation

### From Source

```bash
make install
```

Log out and back in (on Wayland), then enable:

```bash
gnome-extensions enable defer-authentication-popup@gnpaone.github.io
gnome-extensions prefs defer-authentication-popup@gnpaone.github.io
```

### From GNOME Extensions

[![Get it on GNOME Extensions](https://img.shields.io/badge/Get%20it%20on-GNOME%20Extensions-4A86CF?logo=gnome&logoColor=white)](https://extensions.gnome.org/extension/12393/defer-authentication-popup/) [![Gnome Extensions Version](https://img.shields.io/gnome-extensions/v/defer-authentication-popup%40gnpaone.github.io)](https://extensions.gnome.org/extension/12393/defer-authentication-popup/) [![Gnome Extensions Downloads](https://img.shields.io/gnome-extensions/dt/defer-authentication-popup%40gnpaone.github.io)](https://extensions.gnome.org/extension/12393/defer-authentication-popup/)

## Testing

After enabling the extension, trigger a Polkit prompt from a terminal:

```bash
pkexec echo "Authorized!"
```

A notification appears showing the prompt details without stealing focus. Click the notification (or **Authenticate**) to open the password dialog, or click **Dismiss** to cancel it cleanly.

## Translations

Translatable strings are tracked in [`po/messages.pot`](po/messages.pot). To add a translation (for example, French `fr`):

```bash
msginit -i po/messages.pot -l fr -o po/fr.po
```

To refresh `po/messages.pot` and merge existing `.po` files after code changes:

```bash
make pot
```

## License

GNU General Public License v3.0 or later — see [LICENSE](LICENSE).
