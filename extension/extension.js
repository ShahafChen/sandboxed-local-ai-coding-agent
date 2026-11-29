// Local Agent tab. No dependencies and no network code: on a button click it runs /opt/agent/review.py
// (which talks to the local Ollama) on every file in your git diff, staged and unstaged, one file at a
// time, and offers each result as a VS Code diff. Nothing runs in the background and nothing touches your
// files until you click Apply.
const vscode = require('vscode');
const crypto = require('crypto');
const path = require('path');
const { execFile } = require('child_process');

const SCHEME = 'local-agent';
const proposals = new Map(); // proposed-uri string -> rewritten file text
const changed = new vscode.EventEmitter();
let panel;
let lastEditor; // picks the repo when the workspace holds several
let child; // the running review.py, so Cancel can stop it
// What the tab shows. items: { file, rel, status, msg, before, proposed }, status one of
// queued | running | ready | same | applied | discarded | error | skipped
let state = { running: false, items: [] };

function agent(args) {
  return new Promise((resolve, reject) => {
    child = execFile('/opt/agent/review.py', args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      child = undefined;
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

function show() {
  if (!panel) return;
  const items = state.items.map(({ rel, status, msg }) => ({ rel, status, msg }));
  // elapsed, not a timestamp: the webview runs on your machine, this code in the container.
  panel.webview.postMessage({ ...state, items, elapsed: state.running ? Date.now() - state.started : 0 });
}

function openPanel() {
  if (panel) { panel.reveal(); return; }
  panel = vscode.window.createWebviewPanel('localAgent', 'Local Agent', vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
  panel.webview.html = html();
  panel.onDidDispose(() => { panel = undefined; });
  panel.webview.onDidReceiveMessage(async (m) => {
    const it = state.items[m.i];
    if (m.type === 'ready') show();
    else if (m.type === 'run') return reviewAll(m.mode);
    else if (m.type === 'cancel') { state.cancelled = true; if (child) child.kill(); }
    else if (m.type === 'open' && it && it.proposed) openDiff(it);
    else if (m.type === 'apply' && it) await apply(it);
    else if (m.type === 'discard' && it) discard(it);
    else if (m.type === 'applyAll') { for (const x of state.items) await apply(x); }
    else if (m.type === 'discardAll') state.items.forEach(discard);
    show();
  });
}

async function reviewAll(mode) {
  if (state.running) return;
  await vscode.workspace.saveAll(false);
  const folders = vscode.workspace.workspaceFolders;
  const dir = lastEditor ? path.dirname(lastEditor.document.fileName) : folders && folders[0].uri.fsPath;
  if (!dir) { state = { running: false, items: [], note: 'Open a folder inside a git repository first.' }; show(); return; }
  state = { running: true, mode, items: [], started: Date.now() };
  show();
  let files = [];
  try {
    files = (await agent(['--changed', dir])).split('\n').filter(Boolean);
  } catch (e) {
    state.note = e.message;
  }
  if (!files.length && !state.note) state.note = 'Nothing to review: the git diff is empty (new files count once you git add them).';
  state.items = files.map((file) => ({ file, rel: vscode.workspace.asRelativePath(file), status: 'queued' }));
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Local Agent' }, async (progress) => {
    for (const [i, it] of state.items.entries()) {
      if (state.cancelled) { it.status = 'skipped'; continue; }
      it.status = 'running';
      show();
      progress.report({ message: `reviewing ${i + 1}/${files.length}: ${path.basename(it.file)}` });
      try {
        it.before = (await vscode.workspace.openTextDocument(it.file)).getText();
        const out = await agent(['--rewrite', it.file, '--mode', mode]);
        if (out === it.before) it.status = 'same';
        else {
          it.proposed = vscode.Uri.file(it.file).with({ scheme: SCHEME, query: mode });
          proposals.set(it.proposed.toString(), out);
          changed.fire(it.proposed);
          it.status = 'ready';
        }
      } catch (e) {
        if (state.cancelled) it.status = 'skipped';
        else { it.status = 'error'; it.msg = e.message; }
      }
    }
  });
  state.running = false;
  show();
}

function openDiff(it) {
  vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(it.file), it.proposed,
    `${path.basename(it.file)}: current ↔ ${state.mode} suggestions`);
}

async function apply(it) {
  if (it.status !== 'ready') return;
  const doc = await vscode.workspace.openTextDocument(it.file);
  // The suggestions were made for the file as it was then; writing them now would undo your newer edits.
  if (doc.getText() !== it.before) { it.status = 'error'; it.msg = 'The file changed after the review. Run the review again.'; return; }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), proposals.get(it.proposed.toString()));
  await vscode.workspace.applyEdit(edit);
  await doc.save();
  it.status = 'applied';
}

function discard(it) {
  if (it.status === 'ready') it.status = 'discarded';
}

function html() {
  const nonce = crypto.randomBytes(16).toString('hex');
  // CSP has no connect-src, so the webview itself cannot make any network request.
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
:root{--border:var(--vscode-panel-border,rgba(128,128,128,.35));--muted:var(--vscode-descriptionForeground);--accent:var(--vscode-progressBar-background,#0e70c0)}
body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:20px 24px;max-width:760px;line-height:1.45}
h1{font-size:1.35em;font-weight:600;margin:0}
.sub{color:var(--muted);margin:4px 0 18px}
.actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.action{display:flex;flex-direction:column;gap:4px;text-align:left;padding:14px 16px;border:1px solid var(--border);border-radius:8px;background:var(--vscode-editorWidget-background);color:inherit;font:inherit;cursor:pointer}
.action:hover:not(:disabled){border-color:var(--vscode-focusBorder)}
.action b{font-weight:600}
.action span{color:var(--muted);font-size:.92em}
button:disabled{opacity:.5;cursor:default}
button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
.card{margin-top:18px;padding:14px 16px;border:1px solid var(--border);border-radius:8px}
.bar{position:relative;height:4px;border-radius:2px;background:var(--border);overflow:hidden;margin-bottom:10px}
.fill{height:100%;width:0;background:var(--accent);transition:width .4s}
.bar::after{content:'';position:absolute;top:0;left:0;height:100%;width:25%;background:linear-gradient(90deg,transparent,var(--accent),transparent);animation:slide 1.6s ease-in-out infinite}
@keyframes slide{from{transform:translateX(-100%)}to{transform:translateX(400%)}}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.grow{flex:1;min-width:0}
.muted{color:var(--muted)}
.note{margin-top:18px;white-space:pre-wrap}
.head{margin:22px 0 8px}
.head b{font-weight:600}
ul{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:8px}
li{padding:9px 14px;border-top:1px solid var(--border)}
li:first-child{border-top:0}
li .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dir{margin-left:8px}
.hint{margin-top:4px;font-size:.92em}
.msg{margin:6px 0 0 22px;color:var(--vscode-errorForeground);white-space:pre-wrap;font-size:.92em}
.icon{width:14px;text-align:center;flex:none}
.ok{color:var(--vscode-testing-iconPassed,#73c991)}
.bad{color:var(--vscode-errorForeground)}
.ready{color:var(--accent)}
.spin{width:10px;height:10px;border:2px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite;flex:none;margin:0 1px}
@keyframes spin{to{transform:rotate(360deg)}}
.btn{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;border-radius:4px;padding:3px 10px;font:inherit;cursor:pointer}
.btn:hover{background:var(--vscode-button-hoverBackground)}
.btn.alt{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
.link{background:none;border:0;padding:0;color:var(--vscode-textLink-foreground);font:inherit;cursor:pointer}
.link:hover{text-decoration:underline}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body>
<h1>Local Agent</h1>
<p class="sub">Reviews every file in your git diff, staged and unstaged. Each result opens as a diff; nothing changes until you apply it.</p>
<div class="actions">
  <button class="action" id="rules"><b>CR against team rules</b><span>Fixes violations of .agent/rules.md and past PR comments, each marked with a CR: comment.</span></button>
  <button class="action" id="general"><b>General CR</b><span>Clarity, organization, comments and docstrings. Not tied to the rules.</span></button>
</div>
<div class="card" id="progress" hidden>
  <div class="bar"><div class="fill" id="fill"></div></div>
  <div class="row"><span class="grow" id="ptext"></span><span class="muted" id="elapsed"></span><button class="link" id="cancel">Cancel</button></div>
  <div class="muted hint">On CPU a file can take a few minutes.</div>
</div>
<div class="note muted" id="note" role="status" aria-live="polite"></div>
<div id="results" hidden>
  <div class="row head"><span class="grow" id="summary"></span><button class="link" data-action="applyAll" id="applyAll">Apply all</button><button class="link" data-action="discardAll" id="discardAll">Discard all</button></div>
  <ul id="list"></ul>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi(), $ = (id) => document.getElementById(id);
const LABEL = { queued: 'Waiting', running: 'Reviewing…', same: 'No changes suggested', applied: 'Applied', discarded: 'Discarded', error: 'Failed', skipped: 'Skipped' };
const ICON = { queued: ['○', 'muted'], ready: ['●', 'ready'], same: ['✓', 'ok'], applied: ['✓', 'ok'], discarded: ['–', 'muted'], error: ['✕', 'bad'], skipped: ['–', 'muted'] };
let started = 0, timer;
for (const id of ['rules', 'general']) $(id).addEventListener('click', () => vscode.postMessage({ type: 'run', mode: id }));
$('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
document.body.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (b) vscode.postMessage({ type: b.dataset.action, i: Number(b.dataset.i) });
});
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
function btn(text, action, i, cls) { const b = el('button', cls, text); b.dataset.action = action; b.dataset.i = i; return b; }
function tick() { const s = Math.floor((Date.now() - started) / 1000); $('elapsed').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
window.addEventListener('message', ({ data: s }) => {
  $('rules').disabled = $('general').disabled = s.running;
  const total = s.items.length, cur = s.items.findIndex((x) => x.status === 'running');
  const finished = s.items.filter((x) => x.status !== 'queued' && x.status !== 'running').length;
  $('progress').hidden = !s.running;
  $('fill').style.width = total ? (finished / total * 100) + '%' : '0';
  $('ptext').textContent = cur < 0 ? 'Looking for changed files…' : 'Reviewing ' + (cur + 1) + ' of ' + total + ' · ' + s.items[cur].rel;
  clearInterval(timer);
  if (s.running) { started = Date.now() - s.elapsed; tick(); timer = setInterval(tick, 1000); }
  $('note').textContent = s.note || '';
  $('results').hidden = !total;
  const ready = s.items.filter((x) => x.status === 'ready').length;
  $('summary').replaceChildren(el('b', '', s.mode === 'rules' ? 'Team rules' : 'General'),
    el('span', 'muted', ' · ' + total + (total === 1 ? ' file' : ' files') + (ready ? ' · ' + ready + ' with suggestions' : '')));
  $('applyAll').hidden = $('discardAll').hidden = ready < 2;
  $('list').replaceChildren(...s.items.map((x, i) => {
    const li = el('li'), row = el('div', 'row'), slash = x.rel.lastIndexOf('/');
    const [icon, tone] = ICON[x.status] || [];
    row.append(x.status === 'running' ? el('span', 'spin') : el('span', 'icon ' + tone, icon));
    const name = el('span', 'grow name');
    name.append(x.status === 'ready' ? btn(x.rel.slice(slash + 1), 'open', i, 'link') : el('span', '', x.rel.slice(slash + 1)),
      el('span', 'muted dir', slash < 0 ? '' : x.rel.slice(0, slash)));
    row.append(name);
    if (x.status === 'ready') row.append(btn('Diff', 'open', i, 'btn alt'), btn('Apply', 'apply', i, 'btn'), btn('Discard', 'discard', i, 'btn alt'));
    else row.append(el('span', 'muted', LABEL[x.status]));
    li.append(row);
    if (x.msg) li.append(el('div', 'msg', x.msg));
    return li;
  }));
});
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}

function activate(context) {
  const track = (e) => { if (e && e.document.uri.scheme === 'file') lastEditor = e; };
  track(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(track),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME,
      { onDidChange: changed.event, provideTextDocumentContent: (uri) => proposals.get(uri.toString()) || '' }),
    vscode.commands.registerCommand('localAgent.open', openPanel));
}

module.exports = { activate, deactivate() {} };
