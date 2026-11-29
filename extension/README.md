# Local Agent extension

Two files, no dependencies, no network code: [`extension.js`](extension.js) asks `/opt/agent/review.py` for
the files in your git diff (staged and unstaged), runs it on each one in turn with a progress bar, and opens
each result as a VS Code diff; [`package.json`](package.json) declares the one command, `Local Agent: Open`. `scripts/audit-extension.sh` fails if anything network-shaped ever
appears here.

## Building the `.vsix`

A `.vsix` is a zip file with a fixed layout. VS Code only needs three things in it:

```
extension.vsixmanifest        who/what/version, which assets exist
[Content_Types].xml           MIME types per file extension
extension/package.json        the extension itself (plus extension.js next to it)
```

### The way the image does it (no npm, no network)

[`scripts/build-vsix.sh`](../scripts/build-vsix.sh) writes the two XML files and zips them with
`extension/`. It needs only `zip` and `python3`, so it runs on the host, inside the sandbox and at image
build time. It finds `extension/` relative to its own location (`scripts/../extension`), so run it from
anywhere; the only argument is where to write the file (default `./local-agent-chat.vsix`):

```bash
scripts/build-vsix.sh                              # from the repo root -> ./local-agent-chat.vsix
cd scripts && ./build-vsix.sh /tmp/local-agent-chat.vsix   # from anywhere, explicit output
```

The image keeps the same layout (`/opt/agent/scripts/` next to `/opt/agent/extension/`), runs
`/opt/agent/scripts/build-vsix.sh /opt/agent/local-agent-chat.vsix` at build time, and you can rebuild it
inside the container the same way. The version, display name and description in the manifest are read
from `package.json`, so bump `"version"` there when you change the code: VS Code will not reinstall a
`.vsix` with the same version over an installed one.

### The standard way (`vsce`, needs internet, run on the host)

```bash
npm install -g @vscode/vsce
cd extension && vsce package --allow-missing-repository
```

Produces `local-agent-chat-<version>.vsix`. `vsce` adds a README and a LICENSE check, which is why the
in-image build skips it: those need a package manager, and the sandbox has none.

## Installing

From the VS Code window that is connected to the container (so it lands on the remote side,
`extensionKind: workspace`):

```bash
code --install-extension /opt/agent/local-agent-chat.vsix
```

or **Extensions → ··· → Install from VSIX…**. To upgrade: bump the version, rebuild, install again.

## Verifying it is still offline

```bash
scripts/audit-extension.sh
```

Checks that the directory still holds exactly these files, that `package.json` has no `dependencies`,
that the only `require`s are `vscode`, `path`, `crypto` and `child_process`, that no URL, `fetch`,
`XMLHttpRequest`, `WebSocket`, `net`, `dns` or `tls` appears, and that the one subprocess call is
`/opt/agent/review.py`. The webview's CSP has no `connect-src`, so the panel cannot make requests either.
