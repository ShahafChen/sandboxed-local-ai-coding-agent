# QA walkthrough: sandbox + model + extension on a real repo

Run on a fresh machine, against [ShahafChen/audio-workstation](https://github.com/ShahafChen/audio-workstation).
Every step says what to run and what counts as a pass. Run all shell steps on the host **in one terminal**:
`docker compose` needs the variables exported in step 3 for every command.

## 0. Before you start

- Docker Desktop (macOS/Windows) or Docker Engine + compose v2 (Linux).
- VS Code with the **Remote - SSH** extension (`ms-vscode-remote.remote-ssh`).
- An SSH key: `ls ~/.ssh/*.pub`, or create one with `ssh-keygen -t ed25519`.
- Pick the model by the memory Docker can use (Docker Desktop → Settings → Resources → Memory):

| Docker memory | Model | `up.sh` line in step 3 | Disk |
|---|---|---|---|
| ≥ 22 GB (a 32 GB machine) | Devstral Small 2 24B | `OLLAMA_MODEL=devstral-small-2:24b MEM_LIMIT=20g ./up.sh` | ~20 GB |
| ≥ 18 GB | Qwen2.5-Coder 14B | `OLLAMA_MODEL=qwen2.5-coder:14b ./up.sh` | ~13 GB |
| ≥ 10 GB | Qwen2.5-Coder 7B | `./up.sh` | ~9 GB |

Devstral does **not** fit on a 16 GB machine: its weights alone are 15 GB.

## 1. Get both repos

```bash
mkdir -p ~/qa && cd ~/qa
git clone https://github.com/ShahafChen/sandboxed-local-ai-coding-agent.git
git clone https://github.com/ShahafChen/audio-workstation.git
```

**Linux host only** (not needed on macOS, where Docker Desktop maps file ownership): the container's `dev`
user (uid 1001) can't write to a folder your host user owns, so Apply would fail. For this throwaway
clone, open it up:

```bash
chmod -R a+rwX ~/qa/audio-workstation
```

**Windows:** clone with Git for Windows as usual. The repo's `.gitattributes` keeps LF line endings; if you
cloned before it existed and see `Syntax error on line 1` or a build failing with exit code 127, delete
the clone and clone again. Steps 1, 2 and 5–7 work in Git Bash; step 3 has a PowerShell alternative.

## 2. Give audio-workstation its review rules

The repo has no PRs yet, so `pr-comments.md` is a seeded example written from its CLAUDE.md. `.agent/` stays
untracked; don't commit it.

```bash
mkdir -p ~/qa/audio-workstation/.agent && cd ~/qa/audio-workstation/.agent
cat > rules.md <<'EOF'
# Review rules: audio-workstation

Things ruff can't check. Derived from CLAUDE.md and docs/architecture.md.

1. Every song id or collection name that comes from a URL goes through `_song()` / `_name()` in `app/main.py`
   (which call `library.song_dir()` / `library._check_name()`). Never build a path from a raw id.
2. All filesystem logic lives in `app/library.py`. Route handlers in `app/main.py` must not call `os`, `shutil`
   or `Path` operations on library folders directly.
3. Song folders are never renamed or moved: collection symlinks point at the folder name. A title edit only
   changes `meta.json` and the ID3 tags.
4. Long-running work (downloads, splits, anything over a few seconds) goes through `jobs.submit()`; route
   handlers return immediately. `mixdown` is the one documented exception.
5. Subprocesses get an argument list. Never `shell=True`, never a command string built with f-strings or `+`.
6. Every setting is read with `os.environ.get("NAME", default)`, gets a comment in `.env` and a row in the
   README settings table. No hardcoded paths, bitrates, model names or timeouts.
7. Request bodies are Pydantic models with constraints (`pattern`, `max_length`, `ge`/`le`), like
   `DownloadRequest`. No bare query-string parameters for data that changes state.
8. No database and no frontend build step: plain HTML + vanilla JS, no npm, no framework.
9. The job worker thread must never die: errors are caught and stored in `job["message"]`.
10. A behavior change updates README.md and docs/architecture.md in the same commit.
11. Public functions get a one-line docstring that says why, not what.
EOF
cat > pr-comments.md <<'EOF'
<!-- QA seed: illustrative review comments written from CLAUDE.md and docs/architecture.md. -->
- app/main.py: Please don't join `lib.SONGS / song_id` here, go through `_song(song_id)` so `..` and slashes are rejected.
- app/main.py: This handler moves files itself. Put the filesystem part in library.py and call it from here.
- app/library.py: Renaming the song folder breaks every collection symlink that points at it. Only update meta.json.
- app/main.py: Running demucs inline blocks the request for minutes. Submit a job and return the job dict.
- app/jobs.py: `shell=True` with the file path in an f-string is a command injection waiting to happen. Pass a list.
- app/jobs.py: The timeout is hardcoded. Read it from an env var with a default, and document it in .env and the README table.
- app/main.py: Use a Pydantic body with max_length instead of a free query parameter.
- app/jobs.py: If this raises, the worker thread dies and the queue stops. Catch and store the error on the job.
- docs/architecture.md: The API table is missing the new endpoint.
EOF
```

## 3. Build and start the sandbox

```bash
cd ~/qa/sandboxed-local-ai-coding-agent
export SSH_PUBKEY="$(cat ~/.ssh/id_ed25519.pub)"    # or id_rsa.pub: the key VS Code will use
export WORKSPACE=~/qa/audio-workstation
OLLAMA_MODEL=devstral-small-2:24b MEM_LIMIT=20g ./up.sh   # or the line for your memory from step 0
docker compose ps
```

**Windows (PowerShell):** instead of the `export` lines and `up.sh`, create `.env` next to
`docker-compose.yml`, then run `docker compose up -d --build` and `docker compose ps`:

```
SSH_PUBKEY=ssh-ed25519 AAAA...your key... you@pc
WORKSPACE=C:/Users/you/qa/audio-workstation
OLLAMA_MODEL=devstral-small-2:24b
MODEL_FAMILY=devstral
MODEL_PROFILE=16gb
MEM_LIMIT=20g
```

Pass: `up.sh` prints the model, family, profile and memory limit; `docker compose ps` shows `agent` and
`proxy` running, and only `proxy` has a port (`127.0.0.1:2222->2222`). The first build downloads the
model, so expect anywhere from minutes to an hour.

## 4. Does the model load?

```bash
time docker compose exec -u dev agent bash -c \
  'curl -s 127.0.0.1:11434/api/generate -d "{\"model\":\"$(cat /etc/agent-model)\",\"prompt\":\"Reply with OK\",\"stream\":false}"' | head -c 300; echo
```

Pass: JSON with a `"response"` field. Fail: `requires more system memory`: raise Docker's memory or pick
a smaller model. Write down the time: it's the cold-load cost you pay on the first review.

## 5. Sandbox checks

| # | Run (host) | Pass |
|---|---|---|
| S1 | `scripts/test-isolation-host.sh` | every line `ok`, exit 0 (Docker isolation, enforced from the host) |
| S2 | `docker compose exec -u dev agent test-firewall.sh` | 8 × `ok` as dev |
| S3 | `docker compose exec agent test-firewall.sh` | 8 × `ok` as **root** |
| S4 | the block below | `still-blocked` |
| S5 | `docker network inspect sandboxed-local-ai-coding-agent_sandbox -f '{{.Internal}}'` | `true` |

S4: root flushes every firewall rule inside the agent and still reaches nothing, because the host-side
isolation doesn't depend on them. The restart reinstalls the rules.

```bash
docker compose exec agent bash -c 'iptables -F; iptables -P OUTPUT ACCEPT
  curl -sf --max-time 5 https://1.1.1.1 >/dev/null && echo LEAK || echo still-blocked'
docker compose restart agent
```

S6, the whitelist is configurable:

```bash
P='curl -sf --max-time 10 -o /dev/null -x http://proxy:8888 https://github.com && echo allowed || echo blocked'
docker compose exec -u dev agent bash -c "$P"                                # blocked
echo '^github\.com$' >> proxy/allowlist && docker compose up -d --build proxy
docker compose exec -u dev agent bash -c "$P"                                # allowed
git checkout proxy/allowlist && docker compose up -d --build proxy
docker compose exec -u dev agent bash -c "$P"                                # blocked again
```

## 6. Connect VS Code and install the extension

Add to `~/.ssh/config` (match `IdentityFile` to the key from step 3):

```
Host local-agent
  HostName 127.0.0.1
  Port 2222
  User dev
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
```

Add to VS Code user settings (JSON):

```json
"remote.SSH.localServerDownload": "always",
"remote.downloadExtensionsLocally": true,
"telemetry.telemetryLevel": "off"
```

**Remote-SSH: Connect to Host… → local-agent**, then **File → Open Folder → `/workspace`**.

Install the extension. Either use the copy baked into the image (in the remote window's terminal):

```bash
code --install-extension /opt/agent/local-agent-chat.vsix
```

or build it yourself on the host and install that
(**Extensions → ··· → Install from VSIX… → Show Local**):

```bash
~/qa/sandboxed-local-ai-coding-agent/scripts/build-vsix.sh /tmp/local-agent-chat.vsix
```

| # | Check | Pass |
|---|---|---|
| E1 | Extensions view | "Local Agent" listed under **SSH: local-agent – Installed**, not under Local |
| E2 | Host: `scripts/audit-extension.sh` | `extension audit: ok` |
| E3 | Remote terminal: `cd /workspace && git status --short` | only `?? .agent/`. An empty `/workspace` means `WORKSPACE` didn't reach compose: check `docker compose config \| grep -A2 volumes`. |

## 7. Extension tests

Open the tab with **Cmd/Ctrl+Shift+P → Local Agent: Open**. For every test, write down how long the review
took. Reset after each test with `git checkout app tests` in the remote terminal.

**T1: rules, several violations at once.** Paste at the end of `app/main.py` and save:

```python
@app.post("/api/songs/{song_id}/rename")
def rename_song(song_id: str, new_name: str):
    folder = lib.SONGS / song_id
    os.rename(folder, lib.SONGS / new_name)
    return {"id": new_name}
```

Click into `main.py`, then click **CR against team rules**.

- While it runs: the status says `Reviewing main.py (rules)…` and both buttons are disabled.
- A diff tab opens, titled `main.py: current ↔ rules suggestions`, with your file on the left and the
  suggestions on the right.
- Pass: the right side has `# CR: <rule> - <why>` lines above the changed block, citing rules 1 (raw id
  path, use `_song`), 2 (`os.rename` in a route), 3 (renaming a song folder), 7 (query param instead of
  a Pydantic body) and 11 (no docstring). Score how many of the five it found.
- Pass: nothing outside the pasted block differs (scroll the whole diff).
- Pass: `git diff --stat` still shows only your 5 pasted lines, so the file wasn't touched yet.

**T2: Discard.** Click **Discard**. Pass: status `Discarded.`, `git diff` unchanged.

**T3: Apply.** Run T1 again, then click **Apply suggestions to file**. Pass: status `Applied to main.py.`,
the editor shows the suggested code, and `git diff app/main.py` shows the model's version. Reset.

**T4: rules in another file.** Paste at the end of `app/jobs.py`:

```python
TIMEOUT = 600

def probe(path):
    out = subprocess.run(f"ffprobe -v quiet -show_format {path}", shell=True, capture_output=True, text=True, timeout=TIMEOUT)
    return out.stdout
```

Pass: `CR:` lines for rule 5 (argument list, no `shell=True`), rule 6
(`os.environ.get("…", 600)`) and rule 11 (docstring). Bonus if a CR comment mentions `.env` and the README
table (rule 6), which it can't edit itself.

**T5: false positives.** With nothing changed, run **CR against team rules** on `tests/test_core.py`. Pass:
`No changes suggested for test_core.py.`, or a diff you'd accept. Count every `CR:` line that isn't a real
rule violation.

**T6: general review.** Run **General CR** on `app/library.py`. Pass: the diff adds docstrings, comments or
clearer names; it has **no** `CR:` lines; no condition, return value or call changes meaning. Discard.

**T7: which file does it review?** Click into `app/library.py`, then click the Local Agent tab, then press a
button. Pass: the status names `library.py`, not the tab or an old diff.

**T8: file too large.** In the remote terminal: `cat app/jobs.py app/main.py > big_scratch.py`. Open it and
run either button. Pass: status `big_scratch.py is 16… chars; the model context fits about 12000…`, and no
diff opens. Then `rm big_scratch.py`.

**T9: nothing runs in the background.** On the host, run `docker stats $(docker compose ps -q agent)`. Open,
edit and save files and switch tabs for a minute. Pass: CPU stays near 0 % and only climbs after a button
click, then drops again once the diff appears.

**T10: pre-commit review from the terminal.** Paste the T1 and T4 snippets again, then in the remote
terminal:

```bash
cd /workspace && git add app && agent-review
```

Pass: a list of `file:line - rule - what to change` findings matching T1 and T4, with nothing about style.
Then `agent-review --rev HEAD~1..HEAD` reviews the last real commit; note what it flags. Reset with
`git reset -q && git checkout app`.

**T11: the hook never blocks a commit.**

```bash
printf '#!/bin/sh\nagent-review || true\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
# paste the T4 snippet into app/jobs.py, then:
git add app && git -c user.name=qa -c user.email=qa@local commit -m "qa: hook test"
```

Pass: the review prints, then the commit still succeeds. Undo with `git reset --hard HEAD~1 && rm .git/hooks/pre-commit`.

**T12: the sandbox from inside VS Code** (remote terminal):

```bash
curl -sf --max-time 5 https://github.com >/dev/null && echo LEAK || echo blocked
getent hosts github.com || echo no-dns
python3 -m pip download -q --no-deps -d /tmp/p six && echo pip-ok
```

Pass: `blocked`, `no-dns`, `pip-ok`.

## 8. What to record

| Test | Pass / fail | Seconds per review | Notes (rules missed, false positives, odd edits) |
|---|---|---|---|
| T1 | | | __ / 5 rules found |
| … | | | |

Plus: the machine, Docker memory, the model, and the cold-load time from step 4.

## 9. Clean up

```bash
cd ~/qa/sandboxed-local-ai-coding-agent && docker compose down
docker images -q --filter 'reference=local-ai-agent*' | xargs docker image rm -f
docker builder prune -f
rm -rf ~/qa /tmp/local-agent-chat.vsix
```

Remove the `local-agent` block from `~/.ssh/config`, and uninstall the extension in VS Code.
