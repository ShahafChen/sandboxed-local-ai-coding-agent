# Design: Sandboxed local AI coding agent

> A code reviewer that runs on your own machine, in a box that cannot reach the internet.

---

## Why

| Goal | How |
|---|---|
| **Private** — code never leaves the machine | Local model (Ollama), weights baked into the image |
| **Sandboxed** — the agent can't phone home | No route out; one proxy, whitelist = pypi only |
| **Assistive** — suggests, never acts | Every suggestion is a VS Code diff; nothing changes until you click Apply |

---

## Architecture

```mermaid
flowchart LR
    subgraph host["Your machine"]
        vscode["VS Code<br/>Remote-SSH"]
    end

    subgraph proxyc["proxy container<br/>(the only way out)"]
        socat["socat<br/>:2222 → agent:22"]
        tiny["tinyproxy :8888<br/>whitelist: pypi<br/>logs PASS / BLOCK"]
    end

    subgraph agentc["agent container<br/>(internal network: no route out)"]
        sshd["sshd<br/>user dev"]
        ext["Local Agent<br/>extension"]
        review["review.py"]
        ollama["Ollama + model<br/>127.0.0.1:11434"]
        pip["pip"]
    end

    internet(("Internet"))

    vscode -- "ssh 127.0.0.1:2222" --> socat
    socat --> sshd
    ext -- "runs" --> review
    review -- "loopback HTTP" --> ollama
    pip -- "proxy:8888" --> tiny
    tiny -- "HTTPS, whitelisted hosts only" --> internet
```

Two containers, two Docker networks. The agent sits on an `internal` network, so it has no route out.
The proxy is the only container on both networks.

---

## Why two containers?

| Container | What it is | Networks |
|---|---|---|
| `agent` | Everything you use: Ollama + model, `review.py`, sshd, VS Code's server, your repo | `sandbox` only |
| `proxy` | 16 MB Alpine: `tinyproxy` (the whitelist) + `socat` (forwards your SSH to the agent) | `sandbox` + `egress` |

- **Isolation is per container.** Docker gives anything on the `internal` network no route out, and nothing
  inside the agent can undo that: not root, not an iptables change.
- **But a fully cut-off box can't reach pypi or accept your SSH.** So one small container sits on both sides:
  - pip: agent → `proxy:8888` → whitelist check → pypi
  - SSH: your machine → `127.0.0.1:2222` → socat → agent:22
- **Why not run the proxy inside the agent?** Root in the agent could stop it, edit the whitelist or go
  around it, and the host-side layer couldn't exist. In its own container, the agent can only *ask* it.

Day to day it's one unit: `docker compose up / stop / down` handles both.

---

## What runs where

| Piece | Lives in | Does | Source |
|---|---|---|---|
| Ollama + model | agent | Runs Qwen / Gemma / Devstral on CPU, or an NVIDIA GPU | `Dockerfile`, `config/models`, `docker-compose.gpu.yml` |
| `review.py` | agent | Lists the changed files; builds the prompt from rules + diff + code, calls the model | `agent/review.py` |
| Extension | agent (VS Code server side) | Two buttons → every file in the git diff → diffs → Apply | `extension/` |
| sshd | agent | Login as `dev`: key first, then password (`dev`) | `config/sshd.conf` |
| Firewall | agent | iptables: everyone, root included, may reach only the proxy | `scripts/firewall.sh` |
| tinyproxy + socat | proxy | Whitelisted HTTPS out, every request logged PASS / BLOCK; SSH in | `proxy/` |

---

## How a review works

```mermaid
sequenceDiagram
    actor You
    participant Tab as Local Agent tab
    participant Script as review.py
    participant Model as Local model
    participant Diff as VS Code diff

    You->>Tab: click CR against team rules
    Tab->>Script: --changed
    Script-->>Tab: files in the git diff (staged + unstaged)
    loop each file, with a progress bar and Cancel
        Tab->>Script: --rewrite FILE --mode rules
        Script->>Script: rules + pr-comments + the file's diff
        Script->>Model: POST 127.0.0.1:11434/api/chat
        Model-->>Script: file with the changed lines reviewed
        Script-->>Tab: suggestion
    end
    You->>Tab: Diff on a file
    Tab->>Diff: open current vs suggestions
    You->>Tab: Apply or Discard (one file, or all)
```

The file is written only on Apply. Two modes:

- **Rules**: fix violations of the team rules and past PR comments; each change is tagged `CR: <rule> - <why>`.
- **General**: clarity, structure, comments, docstrings.

Nothing runs in the background, only on a click. The model sees the whole file but changes only the lines in
your diff.

---

## The sandbox: defence in depth

| Layer | Enforced by | Stops |
|---|---|---|
| **0. Internal network** | Docker, on the host | Any route out, even for root inside the container |
| **1. Whitelist proxy** | tinyproxy, separate container | Every host except `pypi.org`, `files.pythonhosted.org` |
| **2. In-container firewall** | iptables, all users | Anything but `proxy:8888`; DNS lookups |
| **3. Privileges** | non-root `dev`, no sudo, `no-new-privileges` | Changing the rules from a session |
| **4. SSH shape** | `AllowTcpForwarding local` | Tunnelling out through your machine (`-R`) |
| **5. No network code** | audit script | The extension ever growing a network call |

The whitelist is one file, `proxy/allowlist`: one regex per line, then rebuild the proxy. Every request through
the proxy is logged as `PASS` or `BLOCK`: `docker compose logs proxy`.

---

## Build and run

```bash
export SSH_PUBKEY="$(cat ~/.ssh/id_ed25519.pub)" WORKSPACE=~/code
OLLAMA_MODEL=qwen2.5-coder:14b ./up.sh     # derives MODEL_PROFILE=16gb, MEM_LIMIT=16g
GPU=nvidia ./up.sh                         # optional: run the model on an NVIDIA GPU
```

| Family | 8 GB | 16 GB |
|---|---|---|
| `qwen` (default) | `qwen2.5-coder:7b` | `qwen2.5-coder:14b` |
| `gemma` | `gemma4:e2b` | `gemma4:12b` |
| `devstral` | — | `devstral-small-2:24b` |

Verify: `scripts/test-isolation-host.sh` (host side) and `test-firewall.sh` (inside, as dev and root).

---

## Key decisions

| Decision | Why |
|---|---|
| Model pulled **at build time** | At runtime there is nothing left that needs the internet |
| Proxy filters by **hostname**, not IP | pypi sits behind a shared CDN; its IPs serve thousands of other sites |
| Proxy in a **separate container** | A root process in the agent can't touch it or bypass it |
| Extension has **zero network code** | It only runs `review.py`; easy to audit |
| `.vsix` built with **zip**, not npm | Works inside the sandbox; no package manager needed |
| Suggestions as a **diff** | Familiar like git, and nothing changes without you |
| Review **the git diff**, not whole files | Suggestions stay on what you changed; untouched code isn't rewritten |
| Traffic log kept **outside the agent** | Root in the agent can't edit or erase the record |

---

## Limits

- CPU by default: a review takes seconds to minutes per file, depending on the model. GPU mode needs NVIDIA
  (not on macOS).
- Files over ~12k characters are refused (the file has to fit twice in the context).
- Packages from pypi run inside the sandbox: they can't phone home, but they can read `/workspace`.
- The traffic log sees only what reaches the proxy; direct attempts are dropped before they get there.
- It's a container, not a VM: a kernel escape would bypass it.

More: [README](README.md) · [installation](installation.md) · [model comparison](docs/models.md) ·
[QA walkthrough](docs/QA.md) · [extension](extension/README.md)
