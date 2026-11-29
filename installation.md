# Installation

Step-by-step setup for [Linux](#linux), [Windows](#windows) and [macOS](#macos), then
[connecting VS Code](#connect-vs-code-every-platform), which is the same everywhere. The first build
downloads the model, so expect 10–30 minutes; later rebuilds take seconds.

## Pick a model first

The memory column is what **Docker** must be allowed to use, not your total RAM.

| Docker memory | Model | Settings | Disk |
|---|---|---|---|
| ≥ 10 GB | `qwen2.5-coder:7b` (default) | `MODEL_FAMILY=qwen` `MODEL_PROFILE=8gb` `MEM_LIMIT=8g` | ~9 GB |
| ≥ 18 GB | `qwen2.5-coder:14b` | `MODEL_FAMILY=qwen` `MODEL_PROFILE=16gb` `MEM_LIMIT=16g` | ~13 GB |
| ≥ 22 GB (a 32 GB machine) | `devstral-small-2:24b` | `MODEL_FAMILY=devstral` `MODEL_PROFILE=16gb` `MEM_LIMIT=20g` | ~20 GB |

Gemma and the trade-offs between models: [docs/models.md](docs/models.md).

---

## Linux

**1. Install the tools.** Docker Engine with the compose plugin
([docs.docker.com/engine/install](https://docs.docker.com/engine/install/)), git, `acl`, and VS Code with
the **Remote - SSH** extension (`ms-vscode-remote.remote-ssh`).

```bash
sudo apt install git acl                 # Fedora: sudo dnf install git acl
sudo usermod -aG docker "$USER"          # then log out and back in, so docker runs without sudo
docker compose version                   # must print v2.x
```

**2. Memory.** Docker Engine runs directly on the host, so there is no Docker VM to size: the container can
use host RAM up to `MEM_LIMIT`. (If you use Docker Desktop for Linux instead, set its memory as on macOS.)

**3. SSH key.** Skip if `ls ~/.ssh/*.pub` already shows one.

```bash
ssh-keygen -t ed25519
```

**4. Get the code.**

```bash
git clone https://github.com/ShahafChen/sandboxed-local-ai-coding-agent.git
cd sandboxed-local-ai-coding-agent
```

**5. Let the container write to your repo.** Inside the container you work as `dev` (uid 1001); your files
belong to your own user (usually uid 1000), so without this, **Apply** fails with "permission denied". This
ACL gives uid 1001 access to that one folder without loosening it for anyone else, and keeps files either
side creates editable by the other. Run it once per repo you mount:

```bash
setfacl -R -m u:1001:rwX -m d:u:1001:rwX -m d:u:$(id -u):rwX ~/code/my-repo
```

**6. Start it.**

```bash
export SSH_PUBKEY="$(cat ~/.ssh/id_ed25519.pub)"
export WORKSPACE=~/code/my-repo
./up.sh                                                 # qwen2.5-coder:7b
# OLLAMA_MODEL=qwen2.5-coder:14b ./up.sh                # or a bigger model from the table
```

**NVIDIA GPU (optional).** Install the driver and the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html),
run `sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker`, check with
`docker run --rm --gpus all ubuntu nvidia-smi`, then start with `GPU=nvidia ./up.sh`. More:
[GPU mode](README.md#gpu-mode).

**7. Verify the sandbox.**

```bash
scripts/test-isolation-host.sh                          # every line ok
docker compose exec -u dev agent test-firewall.sh       # 8 x ok
docker compose exec agent test-firewall.sh              # 8 x ok, as root
```

Next: [Connect VS Code](#connect-vs-code-every-platform).

---

## Windows

**1. Install the tools.**

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) with the WSL 2 backend (the default).
- [Git for Windows](https://git-scm.com/download/win), which includes Git Bash.
- VS Code with the **Remote - SSH** extension (`ms-vscode-remote.remote-ssh`).
- The OpenSSH client is built into Windows 10/11; check with `ssh -V` in PowerShell.

**2. Memory.** With the WSL 2 backend, Docker's memory is set by WSL, not by Docker Desktop, and the
default is half your RAM. To give it more, create `%UserProfile%\.wslconfig`:

```ini
[wsl2]
memory=24GB
```

Then in PowerShell run `wsl --shutdown`, start Docker Desktop again, and check with
`docker info --format "{{.MemTotal}}"` (bytes).

**3. SSH key** (PowerShell). Skip if `dir $HOME\.ssh\*.pub` already shows one.

```powershell
ssh-keygen -t ed25519
```

**4. Get the code** (PowerShell). The repo forces Unix line endings, so a fresh clone is fine. An older
clone keeps its Windows (CRLF) line endings even after `git pull`, and `git diff` won't show them; check
with `git ls-files --eol` (`w/crlf` means Windows endings). The containers cope with CRLF on their own, but
the bash scripts you run on the host don't, so refresh an old clone once. It rewrites every tracked file
and discards uncommitted changes to them; your `.env` is kept:

```powershell
git rm -r --cached -q .
git reset --hard
```

```powershell
git clone https://github.com/ShahafChen/sandboxed-local-ai-coding-agent.git
cd sandboxed-local-ai-coding-agent
```

**5. Write the settings to `.env`.** `export` and `up.sh` need bash, so on Windows the settings go in a
`.env` file next to `docker-compose.yml`; compose reads it automatically and git ignores it. Edit
`WORKSPACE` and the model lines, keep the forward slashes, and keep `-Encoding ascii` (compose can't read
the UTF-16 files PowerShell writes by default):

```powershell
$key = Get-Content $HOME\.ssh\id_ed25519.pub
@"
SSH_PUBKEY=$key
WORKSPACE=C:/Users/$env:USERNAME/code/my-repo
MODEL_FAMILY=qwen
MODEL_PROFILE=8gb
MEM_LIMIT=8g
"@ | Set-Content -Encoding ascii .env
```

To use a model by tag instead, add `OLLAMA_MODEL=qwen2.5-coder:14b` and set the matching
`MODEL_PROFILE` / `MEM_LIMIT` from the table.

**NVIDIA GPU (optional).** With a current NVIDIA driver, Docker Desktop's WSL 2 backend passes the GPU through
on its own. Add this line to `.env` (Windows separates the files with `;`):

```
COMPOSE_FILE=docker-compose.yml;docker-compose.gpu.yml
```

More: [GPU mode](README.md#gpu-mode).

**6. Start it** (PowerShell).

```powershell
docker compose up -d --build
docker compose ps                                       # agent and proxy both running
```

**7. Verify the sandbox.** The first line is a bash script, so run it in **Git Bash** from the repo folder;
the other two work in PowerShell.

```bash
scripts/test-isolation-host.sh                          # Git Bash: every line ok
docker compose exec -u dev agent test-firewall.sh       # 8 x ok
docker compose exec agent test-firewall.sh              # 8 x ok, as root
```

Next: [Connect VS Code](#connect-vs-code-every-platform).

---

## macOS

**1. Install the tools.** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Apple silicon
or Intel), git (`xcode-select --install`, or `brew install git`), and VS Code with the **Remote - SSH**
extension (`ms-vscode-remote.remote-ssh`).

**2. Memory.** Docker Desktop → **Settings → Resources → Memory**: set at least the value from the table,
then **Apply & restart**. Check with `docker info --format '{{.MemTotal}}'` (bytes). Leave macOS a few GB:
on a 16 GB Mac, the 14B and Devstral models don't fit.

**3. SSH key.** Skip if `ls ~/.ssh/*.pub` already shows one.

```bash
ssh-keygen -t ed25519
```

**4. Get the code.**

```bash
git clone https://github.com/ShahafChen/sandboxed-local-ai-coding-agent.git
cd sandboxed-local-ai-coding-agent
```

**5. Start it.** No file-permission step is needed: Docker Desktop maps file ownership for the container.
There is no GPU mode on macOS: Docker can't reach the Apple GPU, so the model runs on the CPU.

```bash
export SSH_PUBKEY="$(cat ~/.ssh/id_ed25519.pub)"
export WORKSPACE=~/code/my-repo
./up.sh                                                 # qwen2.5-coder:7b
# OLLAMA_MODEL=qwen2.5-coder:14b ./up.sh                # or a bigger model from the table
```

**6. Verify the sandbox.**

```bash
scripts/test-isolation-host.sh                          # every line ok
docker compose exec -u dev agent test-firewall.sh       # 8 x ok
docker compose exec agent test-firewall.sh              # 8 x ok, as root
```

---

## Connect VS Code (every platform)

**1. SSH host.** Add this to your SSH config: `~/.ssh/config` on Linux/macOS,
`C:\Users\<you>\.ssh\config` on Windows (create the file if it's missing). `IdentityFile` is the key from
the setup above.

```
Host local-agent
  HostName 127.0.0.1
  Port 2222
  User dev
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
  PreferredAuthentications publickey,password
```

**2. VS Code settings.** Open **Preferences: Open User Settings (JSON)** and add these. The first two are
required: the container can't download the VS Code server or extensions itself.

```json
"remote.SSH.localServerDownload": "always",
"remote.downloadExtensionsLocally": true,
"telemetry.telemetryLevel": "off"
```

**3. Connect.** **Remote-SSH: Connect to Host… → local-agent**, then **File → Open Folder → `/workspace`**.
You should see your repo. VS Code tries your key first (that's the `PreferredAuthentications` line); if the
agent refuses it, VS Code asks for a password instead: it's `dev`, or whatever you set in `SSH_PASSWORD`. Then see [Troubleshooting](#troubleshooting) to fix the key.

**4. Install the extension** from the remote window's terminal:

```bash
code --install-extension /opt/agent/local-agent-chat.vsix
```

Check: the Extensions view lists **Local Agent** under **SSH: local-agent – Installed**. Open it with
**Ctrl/Cmd+Shift+P → Local Agent: Open**; how to use it is in the [README](README.md#the-extension).

**5. Add your review rules** (optional): copy [agent/rules.md](agent/rules.md) to `.agent/rules.md` in your
repo and edit it. See [Rules and past PR comments](README.md#rules-and-past-pr-comments).

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `required variable SSH_PUBKEY is missing a value` | The settings didn't reach compose: re-run the `export` lines in the same terminal, or check `.env` (Windows). |
| proxy: `Syntax error on line 1`, or agent: `exec /usr/local/bin/entrypoint.sh: no such file or directory` (Windows) | Images built from CRLF files by an older version of this repo. `git pull`, then `docker compose down` and `docker compose up -d --build`: the images now strip CRLF while building. Refresh an old clone as in Windows step 4. |
| proxy: `Address already in use` | An older `docker-compose.yml` let the agent take the proxy's fixed IP. `git pull`, then `docker compose down` (so the network is recreated) and `docker compose up -d`. |
| Docker Desktop shows a log under the other container's name | Click the container: the name in its detail view is the right one. tinyproxy errors always come from `proxy`, `entrypoint.sh` errors from `agent`. |
| `/workspace` is empty | `WORKSPACE` didn't reach compose. Check `docker compose config`: the `volumes` source must be your repo path. |
| `requires more system memory` on the first review | Docker has less memory than the model needs: raise it (step 2) or pick a smaller model. |
| **Apply** fails with "permission denied" (Linux) | Run the `setfacl` step for that repo. |
| `Permission denied (publickey…)` | Compare fingerprints. The agent logs the key it installed: `docker compose logs agent \| grep "ssh:"`. Your key: `ssh-keygen -lf ~/.ssh/id_ed25519.pub`. After a failed login, `docker compose logs agent` also shows `Failed publickey … SHA256:…`, the key VS Code actually offered. Same fingerprints but refused, or no `Failed publickey` line at all: the client never sent your key; run `ssh -v local-agent` and look for `UNPROTECTED PRIVATE KEY FILE` (Windows: run `icacls $HOME\.ssh\id_ed25519 /inheritance:r` and `icacls $HOME\.ssh\id_ed25519 /grant:r "$($env:USERNAME):(R)"`). Meanwhile, log in with the password. |
| `ssh: ERROR: SSH_PUBKEY is not a valid public key` in the agent log | `SSH_PUBKEY` must be the whole single line of the `.pub` file (`ssh-ed25519 AAAA… you@pc`), not the private key or a fingerprint. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` after a rebuild | A rebuild can generate new host keys. Forget the old one: `ssh-keygen -R "[127.0.0.1]:2222"`, then connect again. |
| ssh: `Connection refused` | `docker compose ps` must show both containers running. If port 2222 is taken, set `SSH_PORT` and update `Port` in the SSH config. |
| Remote-SSH hangs on "Downloading VS Code Server" | The two `remote.*` settings from step 2 are missing. |
| The Local Agent tab says `Nothing to review` | The git diff is empty. New files count only after `git add`. With several repos open, click into a file of the one to review first. |
| `could not select device driver "nvidia"` | GPU mode, but Docker can't see an NVIDIA GPU. Linux: install the NVIDIA Container Toolkit and restart Docker. Windows: update the NVIDIA driver. Or go back to CPU: drop `GPU=nvidia`, or the `COMPOSE_FILE` line in `.env`. |
| GPU mode, but `docker compose exec agent ollama ps` shows `100% CPU` | The GPU isn't visible in the container: `docker compose exec agent nvidia-smi` must list it. A `CPU/GPU` split instead means the model is too big for the GPU's memory. |

**Update:** `git pull`, then `docker compose up -d --build` (seconds, unless the model changed).
**Stop / start:** `docker compose stop` / `docker compose start`.
**Remove everything:** `docker compose down`, then
`docker images -q --filter 'reference=local-ai-agent*' | xargs docker image rm -f`.
