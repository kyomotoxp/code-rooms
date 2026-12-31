(() => {
  const editor = CodeMirror($('#pyEditor'), { mode: 'python', lineNumbers: true, indentUnit: 4,
    extraKeys: {
      Tab: cm => cm.somethingSelected() ? cm.indentSelection('add') : cm.replaceSelection('    '),
      'Shift-Tab': 'indentLess', Esc: cm => cm.getInputField().blur(),
      'Ctrl-Enter': () => $('#pyRun').click(), 'Cmd-Enter': () => $('#pyRun').click()
    } });
  let S = {}, debounce, box = null, ready, job = null;
  const BOOT_MS = 60000, RUN_MS = 10000;
  const url = (path = '') => `/rooms/${S.room}/runner${path}`;
  const reset = room => {
    clearTimeout(debounce); stop();
    S = { room, version: -1, runId: -1, dirty: false, busy: false, conflict: false, starter: '' };
    editor.setValue(''); editor.setOption('readOnly', true);
    $('#pyOut').textContent = $('#pyErr').textContent = $('#pyStatus').textContent = '';
    $('#pyResultMeta').textContent = 'No run yet';
    selectResultTab('output');
    $('#pyConflict').hidden = true;
  };
  function selectResultTab(tab) {
    const outputSelected = tab === 'output';
    $('#outputTab').setAttribute('aria-selected', String(outputSelected));
    $('#errorTab').setAttribute('aria-selected', String(!outputSelected));
    $('#pyOut').hidden = !outputSelected;
    $('#pyErr').hidden = outputSelected;
  }
  function load(text) {
    const cursor = editor.getCursor(), scroll = editor.getScrollInfo();
    editor.setValue(text); editor.setCursor(cursor); editor.scrollTo(scroll.left, scroll.top);
  }
  function conflict(on) {
    S.conflict = on;
    $('#pyConflict').hidden = !on;
    if (on) say('The shared code changed while you were editing. Choose which version to keep.', 'error');
  }
  async function send(path) {
    const state = S, text = editor.getValue();
    state.busy = true;
    try {
      const r = await api(url(path), { code: text, version: state.version });
      state.version = r.version; state.dirty = state === S && editor.getValue() !== text;
    } catch (e) {
      if (e.status === 409 && e.message.startsWith('Someone')) conflict(true); else throw e;
    } finally {
      state.busy = false;
      if (state === S && state.dirty && !state.conflict) later();
    }
  }
  const push = run(async () => { if (S.busy) return later(); if (S.dirty && !S.conflict) await send('/code'); });
  function later() { clearTimeout(debounce); debounce = setTimeout(push, 500); }
  function change(text) { if (editor.getOption('readOnly')) return; load(text); S.dirty = true; later(); }
  editor.on('change', (cm, c) => { if (c.origin !== 'setValue') { S.dirty = true; later(); } });

  function kill() { box?.frame.remove(); box?.fail?.(new Error('Stopped')); box = null; }
  function boot() {
    if (box) return ready;
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts'; frame.hidden = true; frame.src = 'sandbox.html';
    const b = box = { frame };
    ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error('Python took too long to load. Check your connection and press Run again.')); kill(); }, BOOT_MS);
      b.fail = e => { clearTimeout(timeout); reject(e); };
      b.ok = () => { clearTimeout(timeout); resolve(); };
    });
    ready.catch(() => {});
    document.body.append(frame);
    return ready;
  }
  window.addEventListener('message', e => {
    if (!box || e.source !== box.frame.contentWindow) return;
    const d = e.data || {};
    if (d.type === 'ready') box.ok();
    if (d.type === 'fail') { box.fail(new Error('Python could not load. Check your connection and press Run again.')); kill(); }
    if (d.type === 'done' && job) finish(d.status, d.stdout, d.stderr);
  });
  function buttons() {
    $('#pyRun').disabled = !S.canEdit || !!job;
    $('#pyClear').disabled = $('#pyReset').disabled = !S.canEdit;
    $('#pyStop').disabled = !job;
  }
  function show(r, by) {
    $('#pyStatus').textContent = r ? `${r.status} in ${r.seconds}s, run by ${by}` : 'Not run yet.';
    $('#pyOut').textContent = r ? r.stdout || '(no output)' : '';
    $('#pyErr').textContent = r ? r.stderr : '';
    $('#pyResultMeta').textContent = r ? `${r.status} · ${r.seconds}s · ${by || 'room member'}` : 'No run yet';
    selectResultTab(r && (r.status === 'Error' || r.stderr) ? 'error' : 'output');
  }
  const finish = run(async (status, stdout = '', stderr = '') => {
    const j = job; if (!j) return;
    job = null; clearTimeout(j.timer);
    const r = { status, stdout: String(stdout).slice(0, 10000), stderr: String(stderr).slice(-10000),
      seconds: j.started ? Math.round((performance.now() - j.started) / 10) / 100 : 0 };
    kill();   // a fresh interpreter for every run
    buttons(); show(r, 'you');
    say(status === 'Finished' ? 'Python run finished.' : `Python run: ${status}.`, status === 'Finished' ? 'success' : 'error');
    if (j.room !== S.room) return;
    boot();
    await api(`/rooms/${j.room}/runner/result`, r);
  });
  function stop() { if (job) { job = null; $('#pyStatus').textContent = 'Stopped.'; } kill(); if (S.room) buttons(); }
  async function execute() {
    const j = job = { room: S.room }, source = editor.getValue();
    buttons(); $('#pyOut').textContent = $('#pyErr').textContent = '';
    $('#pyStatus').textContent = 'Loading Python…';
    try {
      await boot();
      if (job !== j) return;
      $('#pyStatus').textContent = 'Running on your device…';
      j.started = performance.now();
      j.timer = setTimeout(() => finish('Timed out', '', 'Stopped after 10 seconds.'), RUN_MS);
      box.frame.contentWindow.postMessage({ code: source }, '*');
    } catch (e) {
      if (job === j) { job = null; buttons(); $('#pyStatus').textContent = e.message; }
    }
  }
  async function sync() {
    const state = S, d = await api(url(`?v=${state.version}&r=${state.runId}`));
    if (state !== S) return;
    S.starter = d.starter; S.canEdit = d.canEdit;
    if ('code' in d && !S.dirty && !S.busy && d.version > S.version) { load(d.code); S.version = d.version; }
    editor.setOption('readOnly', !d.canEdit);
    if ('result' in d && !job) { show(d.result, d.by); S.runId = d.runId; }
    buttons();
  }
  window.prepareRunner = async room => {
    if (S.room !== room) reset(room);
    editor.refresh();
    await sync();
  };
  async function loop() {
    if (document.hidden) { /* save server requests */ } else if (code && !$('#room').hidden) {
      if (S.room !== code) { reset(code); editor.refresh(); }
      try { await sync(); } catch (e) { $('#pyStatus').textContent = e.message; }
    } else if (S.room) reset('');
    setTimeout(loop, 3000);
  }
  $('#pyRun').onclick = run(async () => { say(''); await execute(); });
  $('#outputTab').onclick = () => selectResultTab('output');
  $('#errorTab').onclick = () => selectResultTab('error');
  $('#pyStop').onclick = stop;
  $('#pyClear').onclick = () => change('');
  $('#pyReset').onclick = () => change(S.starter);
  $('#pyCopy').onclick = run(async () => { await navigator.clipboard.writeText(editor.getValue()); say('Code copied.'); });
  $('#pyTheirs').onclick = () => { S.dirty = false; S.version = -1; conflict(false); };
  $('#pyMine').onclick = run(async () => { S.version = (await api(url())).version; conflict(false); await send('/code'); });
  loop();
})();
