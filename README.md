<p>
  <img src="icons/defer-auth-popup.png" width="96" height="96" alt="Defer Authentication Popup icon">
</p>

# Defer Authentication Popup

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

A GNOME Shell extension that intercepts sudden password and authorization popups and stacks them as notifications. The modal password dialog only opens when you click the notification.

## Features

- **Polkit / Administrator prompts**: Registers a custom authentication agent on the system bus so concurrent requests do not block each other and full caller details are preserved.
- **Keyring & SSH prompts**: Intercepts `KeyringDialog` before it grabs focus.
- **Encrypted Volume & Mount prompts**: Intercepts `ShellMountPasswordDialog` before it grabs focus.
- **Stacked Notifications**: All deferred prompts share a single `"Authorization Requests"` notification source so GNOME Shell stacks them together in the notification shade.
- **App & Reason Identification**: Resolves the requesting app and icon via running window PIDs, `.desktop` files, process ancestry, `pkexec` target program, and Polkit action metadata, and shows the popup's exact message and command/action details.
- **Safe Dismissal**: Dismissing a notification cancels the underlying request so calling applications do not hang.
- **Bypass Rules & Urgency**: Configure notification urgency (`normal`, `high`, `critical`), toggle action buttons and command details, and add comma-separated bypass patterns (`polkit`, `keyring`, `mount`, app names, executables, or action IDs) for prompts that should appear immediately.

## Installation

### From Source

```bash
make install
```

### Or from GNOME extensions

## Testing

After enabling the extension, trigger a Polkit prompt from a terminal:

```bash
pkexec echo "Authorize"
```

A notification appears showing the requesting app and the authorization reason. Clicking the notification opens the password dialog.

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
