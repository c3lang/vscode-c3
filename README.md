# vscode-c3

## Installation

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=c3.vscode-c3)
or [Open VSX](https://open-vsx.org/extension/c3/vscode-c3) (VSCodium and other forks).

### Building from source

```bash
git clone https://github.com/c3lang/vscode-c3.git
cd vscode-c3

npm install
npm run build
```

This creates `vscode-c3.vsix`. In the extensions view, open the `...` menu, choose
"Install from VSIX..." and select it. An extension installed this way is not
updated automatically.

![](https://i.imgur.com/yv9C4AI.png)

## Language server & formatter binaries

On first activation the extension uses the [c3ls](https://github.com/c3lang/c3ls)
language server from `PATH`, or downloads and manages it; likewise the
[c3fmt](https://github.com/lmichaudel/c3fmt) formatter when `c3.format.formatter` is
`c3fmt`. A progress notification is shown while a binary downloads — no prompt or
manual step is required.

You can override this behaviour in your VS Code settings:

| Setting | Purpose |
| --- | --- |
| `c3.lsp.enable` | Set to `false` to disable the language server (skips the download). |
| `c3.lsp.path` | Point at a custom `c3ls` binary instead of the managed download. |
| `c3.format.formatter` | Which tool formats C3 files: `c3ls` (default, the language server), `c3fmt`, or `none`. c3fmt is downloaded only when selected. |
| `c3.format.path` | Point at a custom `c3fmt` binary instead of the managed download, when `c3.format.formatter` is `c3fmt`. |
| `c3.tools.checkForUpdate` | Toggle the automatic update checks for both binaries. Replaces `c3.lsp.checkForUpdate` and `c3.format.checkForUpdate`, which are gone — clear them from your settings, they are ignored. |

When a `path` is left empty, `c3ls` or `c3fmt` found on `PATH` is used as is;
otherwise the extension downloads the binary and offers updates when a new release
is out.

### Commands

Both are in the command palette and linked from the **Tools** settings section
(`c3.tools.checkForUpdate`). Each covers both tools.

| Command | Purpose |
| --- | --- |
| `C3: Re-download tools (c3ls and c3fmt)` | Deletes the managed binaries in use and downloads their latest release, whatever version is installed. Use it when an install is damaged rather than outdated. |
| `C3: Check for tool updates` | Runs the update check on demand — for when the automatic notification was dismissed or missed. Reports the result even when everything is up to date. |

After an install, both restart the language server and re-register the formatter,
so no window reload is needed. Binaries from `PATH` or a custom `path` are never
replaced; re-download offers to clear a custom `path` first.

## Development

```bash
npm run test:unit   # unit tests, plain Node
npm test            # unit tests, then integration tests in VS Code
```

Releases are published by the manually triggered **Publish** workflow in GitHub
Actions. Bump `version` in `package.json` first.

## Issues and contributing

If you find any issues or bugs feel free to open an issue or fix it yourself and open a Pull request.
