# Sandboxed local AI coding agent

An AI coding assistant that runs **entirely on your machine, inside a sandbox that cannot talk to the
internet**. Your code, your review rules and the model's output never leave the container. It is a Docker
dev container with a local [Ollama](https://ollama.com) (Qwen, Gemma or Devstral), an SSH server for VS Code,
and a two-layer firewall that is the whole point of the project: one enforced by Docker on the host, one
inside the container.

## Goals

1. **Local assistant, not a cloud service.** The model runs inside the container, on the CPU or, optionally,
   your NVIDIA GPU; the weights are baked into the image at build time. No API key, no account, no telemetry, nothing to subscribe to.
2. **Sandboxed by construction.** The agent container has no route to the internet at all. The only way out
   is a separate proxy container with a **configurable whitelist** of hostnames, which by default holds
   nothing but pypi, so Python packages can still be installed. Everything inside the agent container, the
   model, the review script, the VS Code extension, anything you `pip install`, and the root user too, is cut
   off from the network. [The sandbox](#the-sandbox) below explains each layer and how to verify it.
3. **Assist, never act.** The agent reviews code against your team's rules and past PR comments (the things ruff
   can't check) and suggests clarity, organization and documentation improvements. It shows every suggestion
   as a VS Code diff and writes nothing to your files until you click Apply. It never commits, never pushes,
   never runs in the background.

```
 your Mac ── ssh 127.0.0.1:2222 ──► proxy container ── socat ──► agent container ── 127.0.0.1:11434 ──► ollama
                                    │  (egress + sandbox nets)      (sandbox net ONLY: Docker gives it no route out)
                                    │                               in-container iptables: all users, root too,
                                    │                               may reach proxy:8888 and nothing else
                                    └─ tinyproxy whitelist ──► pypi.org, files.pythonhosted.org   (that's the list)
```

## Quick start

> **First time?** Follow the step-by-step guide for your OS: **[installation.md](installation.md)**
> (Linux, Windows, macOS). The commands below are the short version.

```bash
export SSH_PUBKEY="$(cat ~/.ssh/id_ed25519.pub)"
export WORKSPACE=~/code                      # host folder mounted at /workspace
./up.sh                                      # qwen2.5-coder:7b, 8 GB
OLLAMA_MODEL=qwen2.5-coder:14b ./up.sh       # the table below sets MODEL_PROFILE=16gb and MEM_LIMIT=16g for you
MODEL_FAMILY=gemma MODEL_PROFILE=8gb ./up.sh # or pick by family/profile
```

`up.sh` looks the model up in [`config/models`](config/models), derives the defaults, and runs
`docker compose up -d --build`. Anything you export yourself wins, e.g. `MEM_LIMIT=20g` for Devstral.

**Windows.** `export` and `./up.sh` need a bash shell. From PowerShell, put the settings in a `.env` file
next to `docker-compose.yml` (compose reads it on every OS; it's git-ignored) and run
`docker compose up -d --build`:

```
SSH_PUBKEY=ssh-ed25519 AAAA...your key... you@pc
WORKSPACE=C:/Users/you/code/my-repo
MODEL_FAMILY=qwen
MODEL_PROFILE=8gb
MEM_LIMIT=8g
```

Use forward slashes in `WORKSPACE`. The repo forces LF line endings through `.gitattributes`, and the images
strip CRLF while building, so a Windows checkout can't break the containers. A clone made before
`.gitattributes` existed still keeps CRLF after `git pull` (`git ls-files --eol` shows `w/crlf`), which
breaks the bash scripts you run on the host: refresh it once with `git rm -r --cached -q .` and
`git reset --hard`. Full steps: [installation.md](installation.md#windows).

| Build arg / env | Values | Default | Notes |
|---|---|---|---|
| `MODEL_FAMILY` | `qwen`, `gemma`, `devstral` | `qwen` | Docker build arg and compose env |
| `MODEL_PROFILE` | `8gb`, `16gb` | `8gb` | container RAM class; `devstral` exists for `16gb` only |
| `OLLAMA_MODEL` | any Ollama tag, e.g. `qwen2.5-coder:14b`, `gemma4:12b`, `devstral-small-2:24b` | from the table | overrides family/profile; `up.sh` derives the profile from it |
| `MEM_LIMIT` | e.g. `8g`, `16g`, `20g` | `MODEL_PROFILE` as `g` | hard memory cap of the agent container |
| `OLLAMA_CONTEXT_LENGTH` | tokens | `8192` | raise if you have RAM to spare |
| `OLLAMA_KEEP_ALIVE` | duration, e.g. `0`, `5m`, `30m`, `-1` | `5m` | how long the model stays in memory after a review; see [Resource usage](#resource-usage) |
| `WORKSPACE`, `SSH_PORT` | path, port | `./workspace`, `2222` | |
| `SSH_PASSWORD` | any string | `dev` | password login for `dev`, the fallback when the key is refused |
| `GPU` | `cpu`, `nvidia` | `cpu` | `up.sh` only: `nvidia` runs the model on the host's NVIDIA GPU; see [GPU mode](#gpu-mode) |

Model defaults (`config/models`):

| `MODEL_FAMILY` | `8gb` | `16gb` |
|---|---|---|
| `qwen` | `qwen2.5-coder:7b` | `qwen2.5-coder:14b` |
| `gemma` | `gemma4:e2b` | `gemma4:12b` |
| `devstral` | — | `devstral-small-2:24b` |

[`docs/models.md`](docs/models.md) compares the families (best for, pros, cons, resources). The model is
pulled **at build time**, because at runtime the sandbox cannot reach the Ollama registry. To change the
model, rebuild. Plain `docker compose` works too (`MODEL_FAMILY=gemma MODEL_PROFILE=16gb MEM_LIMIT=16g
docker compose up -d --build`); `up.sh` only fills in the defaults.

Then verify the sandbox from both sides (see [Verify it yourself](#verify-it-yourself)):

```bash
scripts/test-isolation-host.sh                          # host side: Docker's isolation
docker compose exec -u dev agent test-firewall.sh       # inside, as dev
docker compose exec agent test-firewall.sh              # inside, as root
```

## GPU mode

By default the model runs on the CPU. With an NVIDIA GPU, hand it to the agent and reviews get much faster:

```bash
GPU=nvidia ./up.sh                                                            # env var, through up.sh
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build  # the same, as compose flags
```

Without `up.sh` (Windows), add this line to `.env` instead; every `docker compose` command then includes
the GPU file (the separator is `;` on Windows, `:` on Linux and macOS):

```
COMPOSE_FILE=docker-compose.yml;docker-compose.gpu.yml
```

[`docker-compose.gpu.yml`](docker-compose.gpu.yml) only adds a GPU device reservation to the agent, the
compose form of `docker run --gpus all`. The image doesn't change: Ollama ships the CUDA runtime. Neither
does the network: the sandbox and its tests are exactly the same.

| Host | What you need |
|---|---|
| Linux | NVIDIA driver and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), then `sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker`. Check: `docker run --rm --gpus all ubuntu nvidia-smi` |
| Windows | Docker Desktop with the WSL 2 backend and a current NVIDIA driver; nothing to install inside WSL |
| macOS | Not possible: Docker can't reach the Apple GPU, so the model runs on the CPU |
| AMD GPUs | Not supported here (it needs Ollama's ROCm image) |

Check it's used: after a review, `docker compose exec agent ollama ps` shows `100% GPU` under `PROCESSOR`.
A split like `40%/60% CPU/GPU` means the model doesn't fit in the GPU's memory: pick a smaller one. `100% CPU`
means the GPU isn't visible: `docker compose exec agent nvidia-smi` should list it. Leave `MEM_LIMIT` as it
is; with the weights in GPU memory the container just uses less of it.

## Connect VS Code

`~/.ssh/config`:

```
Host local-agent
  HostName 127.0.0.1
  Port 2222
  User dev
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
  PreferredAuthentications publickey,password
```

The last line sets the order: your key first, and only if the agent refuses it does VS Code ask for the
password (`dev`, or your `SSH_PASSWORD`).

VS Code user settings. These are required, because the container can't download the VS Code server or
extensions itself:

```json
"remote.SSH.localServerDownload": "always",
"remote.downloadExtensionsLocally": true,
"telemetry.telemetryLevel": "off"
```

Then run **Remote-SSH: Connect to Host… → local-agent** and open `/workspace/<repo>`.

## The extension

The source is two files in [`extension/`](extension), about 240 lines with no dependencies and **no network
code at all**: it runs `/opt/agent/review.py` and shows the output. The image packs it into
`/opt/agent/local-agent-chat.vsix` ([how](extension/README.md)). Install it once, from the remote window's
terminal:

```bash
code --install-extension /opt/agent/local-agent-chat.vsix
```

**Local Agent: Open** (Cmd+Shift+P) opens a tab with two buttons. Each one reviews **every file in your git
diff, staged and unstaged**, one file after another, and only when clicked: nothing runs in the background.
New files count once you `git add` them; deleted and binary files are skipped.

- **CR against team rules**: fixes violations of `.agent/rules.md` and past PR comments. Each change carries a
  `CR: <rule> - <why>` comment so you can see which rule triggered it.
- **General CR**: the model's own suggestions, not tied to the rules: clearer names, organization, comments
  that explain why, docstrings.

The model sees the whole file but is told to change only the lines in your diff, so code you didn't touch
stays as it is. While it runs, a progress bar shows which file it's on (`Reviewing 2 of 5 · app/jobs.py`), the
elapsed time and a **Cancel** button; VS Code's status bar shows the same. Each file is listed as it finishes:

| Row | Meaning |
|---|---|
| ● file name | Suggestions ready. **Diff** (or the name) opens them as a VS Code diff, current file on the left, suggestions on the right; **Apply** writes them to the file; **Discard** drops them |
| ✓ | No changes suggested, or applied |
| ✕ | Failed, with the reason underneath, e.g. the file is too large |

**Apply all** and **Discard all** act on every file with suggestions. Nothing touches a file until you apply.
Files are saved before the review, and **Apply** refuses if the file changed after its review, because writing
the old suggestions would undo your newer edits: run the review again. The rewrite needs the file twice in the
model context, so files over ~12k characters are refused (raise `OLLAMA_CONTEXT_LENGTH` and `MAX_FILE_CHARS` in
`review.py` if needed). If the model gets stuck in a loop, `review.py` stops it at about twice the file's
length and reports that, rather than handing you a cut-off file.

**Audit it.** `scripts/audit-extension.sh` fails if the extension gains a file, a dependency, a new `require`, a
URL, any network-looking code, or a second subprocess. The webview's CSP has no `connect-src`, so the webview
can't make requests either. The extension runs on the remote (`extensionKind: workspace`), so even a bug would
hit the sandbox.

## Resource usage

The model only uses CPU (or, in [GPU mode](#gpu-mode), the GPU) while a review runs, and only holds memory
for a while after one. Measured on the
agent container with `docker stats` (0.5B test model, `OLLAMA_KEEP_ALIVE=20s` to keep the test short):

| State | CPU | Memory |
|---|---|---|
| Container running, no review yet | 0 % | ~15 MB: Ollama is up, no model loaded |
| During a review | every core it can get (420 % here) | the model's full size |
| After the review, model still held | 0 % | still the model's full size |
| After `OLLAMA_KEEP_ALIVE` expires | 0 % | ~18 MB: model unloaded |

Memory while a model is held, estimated from the model sizes: about 5–6 GB for `qwen2.5-coder:7b` and
`gemma4:e2b`, about 9–10 GB for `qwen2.5-coder:14b` and `gemma4:12b`, about 16 GB for Devstral.

- **Nothing runs unless you ask.** The extension isn't even loaded until you run **Local Agent: Open**, and
  it never reviews in the background. The only other trigger is the optional pre-commit hook: every commit
  runs a review and loads the model, just like a click.
- **Other processes are small.** The proxy container uses a few MB. VS Code's server inside the agent
  typically uses a few hundred MB while you're connected (not measured here).
- **Docker Desktop (macOS/Windows)** may keep showing its VM as large for a while after the model unloads,
  because the VM doesn't always return freed memory to the host right away.

Set `OLLAMA_KEEP_ALIVE` like any other setting (`export`, or `.env` on Windows), then `docker compose up -d`:

| Value | Effect |
|---|---|
| `5m` (default) | the next review within 5 minutes skips the cold load |
| `0` | unload right after every review: lowest memory, every review pays the cold load |
| `30m`, `2h` | keep the model ready longer while you work |
| `-1` | never unload |

To free everything, `docker compose stop`; `docker compose start` brings it back without a rebuild. To lower
these numbers or get faster reviews, see [Optimizing](#optimizing).

## Optimizing

Where the memory and the time go, so you know which knob to turn:

- **Memory** = the model's weights (fixed by the model you pick) + the context cache (grows with
  `OLLAMA_CONTEXT_LENGTH`).
- **Time per file** = loading the model (only if it was unloaded) + reading the prompt + writing the answer.
  On a CPU, writing dominates, and the tab's reviews write back the **whole file**: a review takes about as
  long as the file is long, however small your change.

Measure your setup first, so you can tell whether a change helped:

```bash
docker compose exec agent sh -c 'ollama run --verbose "$(cat /etc/agent-model)" "Write a Python function that parses a date." 2>&1 >/dev/null | grep -E "load duration|eval rate"'
```

`load duration` is the cold load; `eval rate` is how many tokens a second the model writes. A file takes
about one token per 3–4 characters, so a 300-line file (~10,000 characters, ~3,000 tokens) at 8 tokens/s
takes about 6 minutes.

### Faster feedback

1. **Use the GPU.** [GPU mode](#gpu-mode) is the biggest single speed-up, if you have an NVIDIA card.
2. **Pick a smaller model.** On a CPU, writing speed falls roughly in proportion to model size:
   `qwen2.5-coder:7b` writes about twice as fast as `qwen2.5-coder:14b`, and `gemma4:e2b` is the fastest.
   What you give up for it: [docs/models.md](docs/models.md).
3. **Keep the model loaded while you work.** The first review after the model unloads pays the cold load,
   reading several GB from disk. `OLLAMA_KEEP_ALIVE=30m` or `2h` keeps it ready between reviews.
4. **Keep the diff small.** The tab reviews every changed file in turn, and each costs about its full length.
   Commit or `git stash` unrelated changes before you click, and split very long files: they're slow, and
   over ~12k characters they're refused anyway.
5. **Use the terminal for a quick check.** `agent-review` reviews your staged changes and streams a list of
   findings as the model writes them, instead of whole files, so the first finding shows up much sooner. Use
   the tab when you want diffs ready to apply.
6. **Keep the rules short.** In rules mode, `.agent/rules.md` and `.agent/pr-comments.md` go into the prompt
   for every file. Keep the rules that matter and prune old PR comments; **General CR** doesn't send them.
7. **Give Docker your cores.** Ollama uses every core it gets. On macOS, raise Docker Desktop's
   **Settings → Resources → CPU limit**; on Windows (WSL 2) it gets all cores unless `.wslconfig` sets
   `processors=`. Check with `docker info --format '{{.NCPU}}'`.

### Less memory and CPU

1. **Unload the model after each review** with `OLLAMA_KEEP_ALIVE=0`. Lowest memory, but every review pays
   the cold load: the opposite trade to tip 3 above.
2. **Halve the context cache.** Add these two lines under `agent:` → `environment:` in
   `docker-compose.yml` (indented like the others), then run `docker compose up -d`:

   ```yaml
   OLLAMA_FLASH_ATTENTION: "1"
   OLLAMA_KV_CACHE_TYPE: q8_0
   ```

   The cache is then stored in 8 bits instead of 16, so it takes half the memory, usually with no visible
   change in quality. On the 0.5B test model the loaded size went from 732 MB to 686 MB; the saving grows
   with the model and the context.
3. **Shrink the context, if your files are small.** `OLLAMA_CONTEXT_LENGTH=4096` instead of `8192` frees
   part of the cache (0.5B test model: 732 MB → 630 MB, several times more on 7B–14B models). But a rewrite
   has to fit the file twice, so this only works for files up to ~6k characters: set `MAX_FILE_CHARS` in
   `agent/review.py` to `6000` and rebuild, so bigger files get a clear error instead of a broken rewrite.
   Raising the context does the reverse: more memory, bigger files.
4. **Cap the agent's CPU** to keep your machine responsive while a review runs, at the cost of slower
   reviews: `docker update --cpus 4 $(docker compose ps -q agent)` (until the container is recreated), or a
   lower CPU limit in Docker Desktop.
5. **Stop it when you're done.** `docker compose stop` frees everything; `docker compose start` brings it
   back in seconds.

Leave `OLLAMA_NUM_PARALLEL` at its default of 1: the tab reviews one file at a time, and every extra slot
reserves another context cache (4 slots: 732 MB → 1.0 GB on the test model).

## Rules and past PR comments

`agent-review` (the same script behind the tab's buttons) reads, from the repo root:

| File | Purpose |
|---|---|
| `.agent/rules.md` | Your team rules. Falls back to [`agent/rules.md`](agent/rules.md). |
| `.agent/pr-comments.md` | Past review comments, used as examples of what reviewers flag. Optional. |

The container can't reach GitHub, so export the comments **on the host**:

```bash
gh api "repos/OWNER/REPO/pulls/comments?per_page=100" --paginate \
  --jq '.[] | "- \(.path): \(.body | gsub("\n"; " "))"' | tail -300 > .agent/pr-comments.md
```

Keep the file short (the `tail -300` above does that). It shares an 8k-token context with the diff, and the
diff is truncated at 24k characters.

Optional pre-commit hook, for commits made inside the container. It's advisory and never blocks a commit:

```bash
printf '#!/bin/sh\nagent-review || true\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
```

CLI: `agent-review` reviews staged changes. `agent-review --rev origin/dev..HEAD` reviews a range.
`agent-review --rewrite FILE --mode rules|general` prints the rewritten file (what the tab diffs).

## The sandbox

The threat we defend against: *something inside the agent container tries to send your code, or anything
else, to the internet.* "Something" is the model, the review script, the extension, a package installed from
pypi, a malicious prompt that talks any of them into it, or a process that has become root. The defence is a
**configurable whitelist firewall**: everything is denied unless a hostname is on the list, and the list
ships with pypi only ([`proxy/allowlist`](proxy/allowlist)). It is enforced twice, from outside the agent
container and from inside it, so that neither layer has to be perfect.

### Layer 0: isolation managed from the host (Docker `internal` network)

[`docker-compose.yml`](docker-compose.yml) puts the agent container on exactly one network, `sandbox`,
declared `internal: true`. Docker, running on the host, creates that network with no gateway, no NAT and
no route to anything outside it. This is not a rule inside the container: nothing that runs in the
container, root included, can see or change it. If you flushed every iptables rule inside the agent, it
would still have nowhere to go. The container also publishes no ports.

The only other member of `sandbox` is the `proxy` container, which is also on an ordinary bridge network
and is therefore the single path out. `scripts/test-isolation-host.sh` proves this from the host by starting
a throwaway container on `sandbox` with no firewall of its own and showing it reaches nothing but the proxy.

### Layer 1: the whitelist proxy ([`proxy/`](proxy))

The proxy container is Alpine with two processes and no user code: `socat`, which forwards port 2222 to the
agent's SSH, and `tinyproxy`, which accepts clients from the `sandbox` subnet only, `FilterDefaultDeny Yes`,
and forwards `CONNECT` on port 443 to hostnames matching the whitelist:

```
^pypi\.org$
^files\.pythonhosted\.org$
```

Read that as "the complete list of places the sandbox can reach". `/etc/pip.conf` in the agent points pip at
`proxy:8888`, so `pip install` works and nothing else does. Filtering by hostname is deliberate: pypi sits
behind a shared CDN, so allowing its IP addresses would allow thousands of other sites on the same CDN. To
allow another host, add a regex line and rebuild the proxy (`docker compose up -d --build proxy`). Every
line you add is a hole; keep the list short. Every request the proxy handles is logged with its verdict; see
[The traffic log](#the-traffic-log).

### Layer 2: the firewall inside the agent ([`scripts/firewall.sh`](scripts/firewall.sh))

Defence in depth: the same policy again, from the inside, and it **applies to every user, root included**.
Installed by the entrypoint before anything else starts; if it fails to install, the container exits and
sshd never comes up, so a broken firewall means no container, not an open one.

- `INPUT`, `FORWARD` and `OUTPUT` all default to `DROP`.
- Outbound, the single destination any process may open is `proxy:8888`. There is no per-user exception
  any more: a root shell in the container is as cut off as the `dev` user.
- Inbound, port 22 is accepted only from the proxy, so SSH can arrive only through the sidecar.
- **DNS is closed.** Resolving a name is itself an exfiltration channel (`secret.attacker.com`), and Docker's
  embedded resolver at `127.0.0.11` would forward lookups upstream, so it is dropped explicitly. The proxy's
  address is pinned in `/etc/hosts`, so nothing inside ever needs DNS; `getent hosts example.com` fails.
- IPv6 is dropped except loopback, so there is no second stack to leak through.

### Layer 3: privileges

- The agent container needs `NET_ADMIN` only for the firewall script, which runs as root at startup. You log
  in as `dev`: not root, no sudo installed, so the rules cannot be changed from a session. And even root
  changing them would only reach Layer 0.
- `no-new-privileges` is set, so no binary can gain capabilities through setuid.
- Memory is capped (`MEM_LIMIT`), so a runaway model is contained too.

### Layer 4: SSH ([`config/sshd.conf`](config/sshd.conf))

SSH is the only door in, and it is shaped so it can't become a door out:

- User `dev` only, by key (`SSH_PUBKEY`) or password (`SSH_PASSWORD`, default `dev`), published on
  `127.0.0.1:2222` by the proxy, so nothing else on your network can reach it, and the agent container
  itself publishes nothing. `dev` has no sudo, so the password doesn't open the firewall either. The
  agent's log shows the fingerprint of the installed key at startup and of every key sshd refuses.
- **Remote port forwarding (`-R`) is disabled.** With it, a process in the container could open a listener on
  your Mac and tunnel through your Mac's internet access, defeating every layer above. Local forwarding (`-L`)
  stays on because VS Code Remote-SSH needs it, and it only lets your Mac reach into the container, not the
  reverse.
- No agent forwarding, no X11, no tunnels, no gateway ports, no reverse DNS on login.

### Layer 5: the model and the tooling have no network code

Ollama listens on `127.0.0.1:11434` inside the agent and is not published. The review script talks to it over
loopback with the standard library and nothing else. The VS Code extension runs on the remote side and
contains **no network code at all**: it runs the review script and shows the result;
[`scripts/audit-extension.sh`](scripts/audit-extension.sh) fails if that ever changes. The model weights are
pulled at build time, so at runtime there is nothing left that *needs* the internet.

### Verify it yourself

```bash
scripts/test-isolation-host.sh                          # Layer 0 + 1, from the host
docker compose exec -u dev agent test-firewall.sh       # Layer 2, as dev
docker compose exec agent test-firewall.sh              # Layer 2, as root
```

The host script checks that the `sandbox` network is `internal` and that a fresh, unfirewalled container on
it cannot reach a raw IP, pypi directly, or DNS, cannot get example.com through the proxy, and can get pypi
through the proxy. The in-container script must print `ok` for all eight checks for both users: pypi
through the proxy, `pip download`, Ollama on loopback, and example.com, github.com, pypi without the proxy,
a raw IP and a DNS lookup all blocked. Run them after every rebuild and after any change to the whitelist.
For a second opinion, `docker compose exec agent iptables -L -v -n` shows the rules and their packet
counters, and `docker network inspect` shows `"Internal": true`.

### The traffic log

The proxy logs every request the agent sends it, one line each, with the action taken:

```
2026-11-29T21:57:21Z PASS  172.30.0.129 CONNECT files.pythonhosted.org:443
2026-11-29T21:57:21Z BLOCK 172.30.0.129 CONNECT example.com:443 (not on the allowlist)
2026-11-29T21:57:23Z BLOCK 172.30.0.129 CONNECT pypi.org:22 (port 22 not allowed, only 443)
2026-11-29T21:58:02Z ERROR 172.30.0.129 CONNECT pypi.org:443 (allowed, but the connection failed: ...)
```

`PASS` means on the allowlist and forwarded, `BLOCK` means refused (the reason is in brackets), `ERROR` means
allowed, but the connection out failed, e.g. because the host is offline. Times are UTC. The address is the
agent's, or that of the throwaway container `test-isolation-host.sh` starts.

View or save it from the repo folder on the host:

```bash
docker compose logs proxy                                            # everything so far
docker compose logs -f proxy                                         # follow it live
docker compose logs --since 1h proxy                                 # the last hour
docker compose logs --no-log-prefix proxy | grep BLOCK               # refusals only
docker compose logs --no-log-prefix --no-color proxy > traffic.log   # save to a file
```

In PowerShell, use `| Select-String BLOCK` and `| Set-Content traffic.log`. In Docker Desktop: **Containers →
proxy → Logs**, which has a search box.

- **Out of the agent's reach.** The proxy writes the log and Docker stores it on the host, so nothing in the
  agent, root included, can edit or delete it.
- **Kept as long as the proxy container exists**: through `stop`/`start` and restarts. `docker compose down`,
  or an `up --build` that recreates the proxy, starts a new log, so save it first if you need it.
- **Only what reaches the proxy.** A direct connection, a raw IP or a DNS lookup is dropped by the agent's
  firewall and Docker's internal network before it leaves the agent (that's what `test-firewall.sh` proves),
  so it never gets a line here. SSH sessions come from your machine, not from the agent, and aren't listed.
- [`proxy/traffic.awk`](proxy/traffic.awk) turns tinyproxy's own log into these lines; startup messages and
  errors pass through unchanged.

### What the sandbox does not do

- Packages installed from pypi run inside the sandbox: they can't phone home, but they can read `/workspace`.
  Pin what you install.
- The proxy container is trusted: it runs no user code, but it is the one place with a route out, so keep
  the whitelist short and rebuild it from this repo only.
- The workspace mount is read-write by design, so the agent's suggestions can be applied. Commit inside the
  container or on the host as you prefer; pushing has to happen on the host, because the container can't
  reach your git remote.
- GPU mode passes the GPU device and NVIDIA's driver libraries into the agent. The network stays exactly as
  it is, but more kernel and driver code is reachable from inside the container.
- It is a container, not a VM. A kernel escape would bypass all of this. If that is in your threat model, run
  the whole stack inside a VM.
