const $ = s => document.querySelector(s);
const panes = new Map(), hiddenSlots = new Set();
let code = '', admin = false, widget, timer, expires, last, activePaneId = null, workspaceLayout = 'grid', routeGeneration = 0;
let loadingTimer, loadingStartedAt = 0, loadingTipIndex = -1;
let chaosActive = false, lastChaosActivation = null, pendingChaosActivation = false, chaosOptionsSignature = '', lastChaosTheme = null;
let chaosOverlayTimer, chaosRevealTimer, chaosRevealRollTimer, chaosFocusReturn = null;
const roomPage = document.body.dataset.page === 'room';
const loadingMessages = [
  'A room can host up to four coders at once.',
  'Your Python code runs on your own device in the browser.',
  'Use the Grid, Split, and Focus controls to arrange the workspace.',
  'The room leader can manage saving permissions and remove members.',
  'A room passcode is optional, but invite links are still needed to find it.',
  'Changes in the shared Python editor use version checks to avoid silent overwrites.',
  'Run results are shared with the room, but are reported by the device that ran them.',
  'Use Tab in the Python editor to indent code by four spaces.',
  'Room workspaces are temporary and close when their lifespan ends.',
  'The member panes show each coder’s latest saved snapshot.'
];

function updateMobileLayout() {
  const mobile = window.matchMedia('(max-width: 700px)').matches;
  document.body.classList.toggle('mobile-layout', mobile);
  document.documentElement.style.setProperty('--app-height', `${window.innerHeight}px`);
}

updateMobileLayout();
window.addEventListener('resize', updateMobileLayout);
window.addEventListener('orientationchange', updateMobileLayout);

const unsaved = () => [...panes.values()].some(p => p.save && p.box.value !== p.saved);
const discard = () => !unsaved() || confirm('You have unsaved changes. Leave without saving?');
window.addEventListener('beforeunload', e => { if (unsaved()) { e.preventDefault(); e.returnValue = ''; } });
const say = (t, tone = '') => {
  const message = $('#msg');
  message.textContent = t;
  message.dataset.tone = tone;
  message.classList.toggle('show', Boolean(t));
};
function setBusy(element, busy, busyText) {
  if (!element) return;
  if (busy) {
    element.dataset.originalText ||= element.textContent;
    element.textContent = busyText || 'Working…';
    element.setAttribute('aria-busy', 'true');
    element.disabled = true;
  } else {
    element.textContent = element.dataset.originalText || element.textContent;
    delete element.dataset.originalText;
    element.disabled = false;
    element.removeAttribute('aria-busy');
  }
}
function fieldError(input, message) {
  if (!input) return;
  input.classList.toggle('invalid', Boolean(message));
  input.setAttribute('aria-invalid', String(Boolean(message)));
  if (message) {
    say(message, 'error');
    input.focus();
  }
}
function nextLoadingMessage() {
  if (loadingMessages.length < 2) return $('#loadingTip').textContent = loadingMessages[0] || '';
  let next = Math.floor(Math.random() * loadingMessages.length);
  if (next === loadingTipIndex) next = (next + 1) % loadingMessages.length;
  loadingTipIndex = next;
  $('#loadingTip').textContent = loadingMessages[next];
}
function showLoading(status = 'Loading room details and members…') {
  const overlay = $('#roomLoading');
  if (!overlay) return;
  clearInterval(loadingTimer);
  loadingStartedAt = Date.now();
  $('#loadingStatus').textContent = status;
  $('#loadingRetry').hidden = true;
  overlay.hidden = false;
  overlay.setAttribute('aria-busy', 'true');
  const lobby = $('#lobby'), room = $('#room');
  if (lobby) lobby.inert = true;
  if (room) room.inert = true;
  $('header').inert = true;
  $('#msg').inert = true;
  $('#loadingTitle').focus();
  nextLoadingMessage();
  loadingTimer = setInterval(nextLoadingMessage, 4200);
}
async function hideLoading(generation = routeGeneration) {
  const overlay = $('#roomLoading');
  if (!overlay) return;
  const remaining = Math.max(0, 450 - (Date.now() - loadingStartedAt));
  if (remaining) await new Promise(resolve => setTimeout(resolve, remaining));
  if (generation !== routeGeneration) return;
  clearInterval(loadingTimer);
  overlay.hidden = true;
  overlay.setAttribute('aria-busy', 'false');
  const lobby = $('#lobby'), room = $('#room');
  if (lobby) lobby.inert = false;
  if (room) room.inert = false;
  $('header').inert = false;
  $('#msg').inert = false;
}
function showLoadingError(error) {
  if (!$('#roomLoading')) return say(error.message, 'error');
  $('#loadingStatus').textContent = error.message || 'Could not finish loading this room.';
  $('#loadingRetry').hidden = false;
  $('#roomLoading').setAttribute('aria-busy', 'false');
  $('#loadingRetry').focus();
}
document.addEventListener('input', event => {
  if (event.target.matches('input')) {
    event.target.classList.remove('invalid');
    event.target.setAttribute('aria-invalid', 'false');
  }
});
function setSetupStep(step, moveFocus = false) {
  document.querySelectorAll('.setup-step').forEach(section => { section.hidden = Number(section.dataset.step) !== step; });
  document.querySelectorAll('#setupProgress li').forEach((item, index) => {
    item.classList.toggle('active', index + 1 === step);
    item.classList.toggle('complete', index + 1 < step);
    if (index + 1 === step) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  if (step === 3) {
    $('#go').textContent = code ? 'Join room' : 'Create room';
    $('#setupSummary').textContent = code
      ? `Joining room ${code}. Enter its passcode if required.`
      : `Creating "${$('#entry [name=name]').value.trim() || 'your room'}" as ${$('#entry [name=nickname]').value.trim()}.`;
  }
  if (moveFocus) document.querySelector(`.setup-step[data-step="${step}"] h3`).focus();
}
function updateConnection(connected) {
  $('#connection').classList.toggle('connected', connected);
  $('#connection').classList.toggle('disconnected', !connected);
  $('#connectionText').textContent = connected ? 'Connected' : 'Reconnecting…';
  $('#connection').dataset.state = connected ? 'connected' : 'reconnecting';
}
function applyRoomTheme(chaos) {
  const toggle = $('#themeToggle');
  toggle.disabled = chaos.enabled;
  if (chaos.enabled) {
    if (!chaosActive && !$('#themeMenu').hidden) closeThemeMenu();
    if (chaosActive && lastChaosTheme && chaos.theme !== lastChaosTheme) {
      showChaosReveal(chaos.theme, chaos.locked);
    }
    lastChaosTheme = chaos.theme;
    chaosActive = true;
    if (document.documentElement.dataset.theme !== chaos.theme) setTheme(chaos.theme);
  } else if (chaosActive) {
    chaosActive = false;
    lastChaosTheme = null;
    let preferred = 'neon';
    try { preferred = localStorage.theme || preferred; } catch {}
    setTheme(preferred);
  } else {
    lastChaosTheme = null;
  }
}
function updateChaosPanel(chaos) {
  const available = chaos.available !== false;
  const active = Boolean(chaos.enabled);
  const locked = Boolean(chaos.locked);
  const themeName = themeNames.get(chaos.theme) || chaos.theme;
  $('#chaosControls').hidden = !available || !chaos.canControl;
  $('#chaosLevel').value = chaos.level;
  $('#chaosToggle').textContent = active ? 'Stop chaos' : 'Start chaos';
  $('#chaosBadge').textContent = !available ? 'SETUP' : locked ? 'LOCKED' : active ? 'LIVE' : 'OFF';
  $('#chaosBadge').dataset.state = !available ? 'setup' : locked ? 'locked' : active ? 'live' : 'off';
  $('#chaosStatus').textContent = !available
    ? 'Apply the latest database migration to enable Chaos Mode.'
    : locked
    ? `${themeName} is locked in until Chaos Mode is stopped.`
    : active
    ? `${chaos.level === 'wild' ? 'Wild' : 'Mild'} chaos is live for everyone.`
    : 'Chaos is off. Your saved theme is active.';
  const countdown = $('#chaosCountdown');
  countdown.hidden = !active || locked;
  if (active && !locked) {
    const seconds = Math.max(0, Math.ceil((Date.parse(chaos.nextAt) - Date.now()) / 1000));
    countdown.textContent = chaos.level === 'wild'
      ? `Vote closes in ${seconds}s · room events can trigger an earlier shift.`
      : `Vote closes in ${seconds}s.`;
  }
  $('#chaosVoting').hidden = !available || !active;
  $('#chaosVoteTitle').textContent = locked ? 'Winning palette locked' : 'Vote the next vibe';
  $('#chaosVoteHint').textContent = locked
    ? `${themeName} stays active until the room leader stops Chaos Mode.`
    : 'Most votes win and lock in; ties break randomly. No votes means roulette continues.';
  const choices = $('#chaosChoices');
  const signature = active ? chaos.options.join('|') : '';
  if (signature !== chaosOptionsSignature) {
    chaosOptionsSignature = signature;
    choices.replaceChildren(...chaos.options.map(theme => {
      const vote = document.createElement('button');
      vote.type = 'button';
      vote.className = 'chaos-vote';
      vote.dataset.themeValue = theme;
      const swatch = document.createElement('span');
      swatch.className = `theme-swatch swatch-${theme}`;
      const name = document.createElement('strong');
      name.textContent = themeNames.get(theme) || theme;
      const count = document.createElement('span');
      count.className = 'chaos-vote-count';
      vote.append(swatch, name, count);
      vote.onclick = run(async () => {
        await api(`/rooms/${code}/chaos`, { action: 'vote', theme });
        say(`Vote placed for ${themeNames.get(theme) || theme}.`, 'success');
        await refresh();
      });
      return vote;
    }));
  }
  for (const vote of choices.children) {
    const selected = vote.dataset.themeValue === chaos.myVote;
    vote.setAttribute('aria-pressed', String(selected));
    vote.disabled = !active || locked;
    vote.querySelector('.chaos-vote-count').textContent = `${chaos.votes[vote.dataset.themeValue] || 0} votes`;
  }
}
function showChaosReveal(theme, locked) {
  const reveal = $('#chaosReveal');
  clearTimeout(chaosRevealTimer);
  clearInterval(chaosRevealRollTimer);
  reveal.hidden = false;
  reveal.dataset.state = locked ? 'locked' : 'roulette';
  $('#chaosRevealLabel').textContent = locked ? 'VOTE LOCKED' : 'THEME ROULETTE';
  const finalName = themeNames.get(theme) || theme;
  const revealName = $('#chaosRevealName');
  const paletteNames = [...themeNames.values()];
  let rolls = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 10;
  $('#chaosRevealSwatch').className = `theme-swatch swatch-${theme}`;
  reveal.classList.remove('chaos-reveal-show', 'chaos-reveal-rolling', 'chaos-reveal-landed');
  void reveal.offsetWidth;
  reveal.classList.add('chaos-reveal-show');
  reveal.classList.toggle('chaos-reveal-rolling', rolls > 0);
  const finish = () => {
    revealName.textContent = finalName;
    reveal.classList.remove('chaos-reveal-rolling');
    reveal.classList.add('chaos-reveal-landed');
    $('#chaosRevealAnnouncement').textContent = locked
      ? `${finalName} won the vote and is locked in.`
      : `Theme roulette landed on ${finalName}.`;
    chaosRevealTimer = setTimeout(() => {
      reveal.hidden = true;
      reveal.classList.remove('chaos-reveal-show', 'chaos-reveal-landed');
    }, 2400);
  };
  if (!rolls) {
    finish();
    return;
  }
  chaosRevealRollTimer = setInterval(() => {
    if (rolls-- > 0) {
      revealName.textContent = paletteNames[Math.floor(Math.random() * paletteNames.length)];
      return;
    }
    clearInterval(chaosRevealRollTimer);
    finish();
  }, 90);
}
function showChaosActivation() {
  const overlay = $('#chaosActivation');
  clearTimeout(chaosOverlayTimer);
  chaosFocusReturn = document.activeElement;
  overlay.hidden = false;
  overlay.dataset.phase = 'warning';
  $('#chaosPhase').textContent = 'INCOMING CHAOS';
  $('#chaosCharacter').src = 'chaos-warning.png';
  $('#chaosOverlayTitle').textContent = 'Wait—what is happening?';
  $('#chaosOverlayCopy').textContent = 'The room is about to get unpredictable.';
  $('header').inert = true;
  $('#room').inert = true;
  $('#msg').inert = true;
  overlay.focus();
  chaosOverlayTimer = setTimeout(() => {
    if (overlay.hidden) return;
    overlay.dataset.phase = 'active';
    $('#chaosPhase').textContent = 'CHAOS ACTIVATED';
    $('#chaosCharacter').src = 'chaos-active.png';
    $('#chaosOverlayTitle').textContent = 'Chaos mode is live!';
    $('#chaosOverlayCopy').textContent = 'Vote together to lock a palette, or let the roulette roll.';
    chaosOverlayTimer = setTimeout(() => {
      overlay.hidden = true;
      $('header').inert = false;
      $('#room').inert = false;
      $('#msg').inert = false;
      if (chaosFocusReturn?.isConnected) chaosFocusReturn.focus({ preventScroll: true });
      chaosFocusReturn = null;
    }, 3600);
  }, 3200);
}
function maybeShowChaosActivation() {
  if (!pendingChaosActivation || !$('#roomLoading').hidden) return;
  pendingChaosActivation = false;
  showChaosActivation();
}
function setWorkspaceLayout(layout) {
  workspaceLayout = layout;
  $('#grid').dataset.layout = layout;
  document.querySelectorAll('#layoutModes button').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.layout === layout));
  });
  $('#layoutReset').hidden = layout !== 'focus';
  try { localStorage.setItem('workspace-layout', layout); } catch {}
  layoutPanes();
}
function visiblePanes() {
  return [...panes.entries()].filter(([id]) => !hiddenSlots.has(id));
}
function layoutPanes() {
  const visible = visiblePanes();
  if (!visible.some(([id]) => id === activePaneId)) {
    activePaneId = visible.find(([, pane]) => pane.el.classList.contains('mine'))?.[0] || visible[0]?.[0] || null;
  }
  for (const [id, pane] of panes) {
    pane.el.hidden = hiddenSlots.has(id);
    pane.el.classList.toggle('mobile-current', id === activePaneId);
    pane.el.classList.toggle('focused', id === activePaneId);
    if (pane.focusButton) pane.focusButton.textContent = id === activePaneId && workspaceLayout === 'focus' ? 'Unfocus' : 'Focus';
  }
  $('#grid').classList.toggle('one', visible.length < 2);
  const index = visible.findIndex(([id]) => id === activePaneId);
  $('#mobilePaneLabel').textContent = visible.length ? `${visible[index]?.[1].nick || 'Coder'} · ${index + 1} of ${visible.length}` : 'No members';
  $('#mobilePrev').disabled = visible.length < 2 || index <= 0;
  $('#mobileNext').disabled = visible.length < 2 || index >= visible.length - 1;
  $('#mobileNav').hidden = visible.length < 2;
}
function moveMobilePane(direction) {
  const visible = visiblePanes();
  const current = visible.findIndex(([id]) => id === activePaneId);
  const next = Math.max(0, Math.min(visible.length - 1, current + direction));
  if (visible[next]) { activePaneId = visible[next][0]; layoutPanes(); }
}
try {
  const storedLayout = localStorage.getItem('workspace-layout');
  if (['grid', 'split', 'focus'].includes(storedLayout)) workspaceLayout = storedLayout;
} catch {}
async function api(path, body) {
  const res = await fetch('/api' + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(typeof data.detail === 'string' ? data.detail : 'Check what you typed and try again.'), { status: res.status });
  return data;
}
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { say(e.message, 'error'); } };
function button(text, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'quiet'; b.textContent = text; b.onclick = run(onClick);
  return b;
}
const act = async (action, slot = 0) => {
  await api(`/rooms/${code}/action`, { action, slot });
  if (action === 'leave') say('You left the room.', 'success');
  if (action === 'delete') say('Room deleted.', 'success');
  if (action === 'lock') say('Saving permission updated.', 'success');
  if (action === 'kick') say('Coder removed from the room.', 'success');
  if (action === 'pin') say('Pinned coder updated.', 'success');
  if (action !== 'leave' && action !== 'delete') await refresh();
};

async function route() {
  const generation = ++routeGeneration;
  clearTimeout(timer); panes.clear(); hiddenSlots.clear(); activePaneId = null;
  $('#grid')?.replaceChildren();
  say('');
  code = location.hash.slice(1);
  if (roomPage) {
    if (!code) { location.replace('/index.html'); return; }
    showLoading();
    try {
      const joined = await refresh();
      if (generation !== routeGeneration) return;
      if (!joined) {
        await hideLoading(generation);
        if (generation === routeGeneration) location.replace(`/index.html#${encodeURIComponent(code)}`);
        return;
      }
      $('#loadingStatus').textContent = 'Syncing the shared Python workspace…';
      if (typeof window.prepareRunner !== 'function') throw new Error('The Python workspace is not ready yet. Try again.');
      await window.prepareRunner(code);
      if (generation !== routeGeneration) return;
      $('#loadingStatus').textContent = 'Everything is ready. Opening your room…';
      await hideLoading(generation);
      if (generation !== routeGeneration) return;
      $('#roomName').focus();
      maybeShowChaosActivation();
      poll();
    } catch (e) {
      if (generation !== routeGeneration) return;
      showLoadingError(e);
    }
    return;
  }

  setSetupStep(1);
  $('#roomNameField').hidden = Boolean(code);
  $('#entry [name=passcode]').placeholder = code ? 'Required for protected rooms' : 'Optional';
  $('#passcodeHint').textContent = code
    ? 'Enter the passcode if the room owner shared one.'
    : 'Optional. Use 64 characters or fewer.';
  $('#setupRoomHint').textContent = code
    ? 'This invite is ready. Choose a nickname, then enter the room passcode if needed.'
    : 'Set up a new room, or choose an open room from the list.';
  $('#rooms').replaceChildren();
  const loading = document.createElement('li');
  loading.className = 'rooms-loading';
  loading.setAttribute('aria-live', 'polite');
  loading.textContent = 'Loading open rooms…';
  $('#rooms').append(loading);
  const list = await api('/rooms');
  if (generation !== routeGeneration) return;
  $('#rooms').replaceChildren(...list.map(r => {
    const li = document.createElement('li'), details = document.createElement('div'), name = document.createElement('strong'), meta = document.createElement('span');
    li.className = 'room-row';
    name.textContent = r.name;
    meta.className = 'room-meta';
    meta.textContent = `${r.people} of 4 coders${r.is_private ? ' · Private' : ' · Open'}`;
    details.className = 'room-details';
    details.append(name, meta);
    li.append(details, button('Choose', () => { location.hash = r.code; }));
    return li;
  }));
  if (!list.length) {
    const empty = document.createElement('li');
    empty.className = 'rooms-empty';
    empty.innerHTML = '<span class="empty-icon" aria-hidden="true">+</span><strong>No open rooms yet</strong><small>Create a room and invite teammates with the link.</small>';
    $('#rooms').append(empty);
  }
}
function poll() {
  timer = setTimeout(async () => {
    try {
      const hasJoined = await refresh();
      if (hasJoined === false) { panes.clear(); location.replace(`/index.html#${encodeURIComponent(code)}`); return; }
      updateConnection(true); poll();
    }
    catch (e) { updateConnection(false); say(e.message, 'error'); if (e.status === 403 || e.status === 404) { panes.clear(); location.replace(`/index.html#${encodeURIComponent(code)}`); } else poll(); }
  }, 3000);
}
async function refresh() {
  const wanted = code, s = await api('/rooms/' + wanted);
  if (wanted !== code) return false;
  if (s.joinRequired) return false;
  updateConnection(true);
  last = s; expires = new Date(s.expires);
  if (s.chaos) {
    applyRoomTheme(s.chaos);
    updateChaosPanel(s.chaos);
    if (lastChaosActivation === null) {
      lastChaosActivation = s.chaos.activation;
      pendingChaosActivation = s.chaos.enabled;
    } else if (s.chaos.enabled && s.chaos.activation > lastChaosActivation) {
      lastChaosActivation = s.chaos.activation;
      pendingChaosActivation = true;
    }
  }
  $('#roomName').textContent = s.name; $('#remove').hidden = !s.admin; $('#leave').textContent = s.me ? 'Leave room' : 'Back';
  const occupied = new Map(s.members.map(member => [member.slot, member]));
  $('#capacityCount').textContent = `${s.members.length} of 4`;
  $('#memberSummary').textContent = `${s.members.length} ${s.members.length === 1 ? 'member' : 'members'} in room`;
  $('#capacityGrid').replaceChildren(...[1, 2, 3, 4].map(slot => {
    const member = occupied.get(slot), item = document.createElement('div');
    item.className = `capacity-slot${member ? ' occupied' : ' available'}${member && member.slot === s.me ? ' yours' : ''}`;
    item.setAttribute('aria-label', member ? `Slot ${slot}: ${member.nickname}${member.slot === s.me ? ', you' : ''}` : `Slot ${slot}: available`);
    const number = document.createElement('span'), label = document.createElement('strong'), detail = document.createElement('small');
    number.className = 'slot-number'; number.textContent = String(slot);
    label.textContent = member ? member.nickname + (member.slot === s.me ? ' (you)' : '') : 'Available';
    detail.textContent = member ? (member.role === 'leader' ? 'Room leader' : 'In room') : 'Open slot';
    item.append(number, label, detail);
    return item;
  }));
  const ids = new Set(s.members.map(m => m.id));
  for (const [id, p] of panes) if (!ids.has(id)) { p.el.remove(); panes.delete(id); hiddenSlots.delete(id); if (activePaneId === id) activePaneId = null; }
  for (const m of s.members) draw(m, s);
  layout();
  maybeShowChaosActivation();
  return true;
}
function draw(m, s) {
  const mine = m.slot === s.me;
  let p = panes.get(m.id);
  if (!p) {
    const el = document.createElement('article'), tools = document.createElement('div'),
      name = document.createElement('strong'), box = document.createElement('textarea'), actions = document.createElement('span'),
      saveStatus = document.createElement('small');
    el.className = 'pane'; tools.className = 'tools'; actions.className = 'tools';
    box.value = m.content; box.spellcheck = false; box.maxLength = 50000; box.readOnly = !mine;
    saveStatus.className = 'pane-save-status'; saveStatus.setAttribute('aria-live', 'polite');
    saveStatus.textContent = mine ? 'Saved' : 'Shared snapshot';
    p = { el, name, box, actions, saveStatus, saved: m.content, key: '' };
    tools.append(name);
    p.focusButton = button('Focus', () => {
      const wasFocused = workspaceLayout === 'focus' && activePaneId === m.id;
      activePaneId = m.id;
      setWorkspaceLayout(wasFocused ? 'grid' : 'focus');
    });
    p.focusButton.className = 'quiet pane-focus';
    tools.append(p.focusButton);
    if (mine) {
      p.save = button('Save changes', async () => {
        const content = box.value;
        setBusy(p.save, true, 'Saving…');
        try {
          await api(`/rooms/${code}/save`, { content });
          p.saved = content;
          p.saveStatus.textContent = 'Saved just now';
          p.saveStatus.dataset.state = 'saved';
          p.saveStatus.classList.remove('unsaved');
          say('Changes saved.', 'success');
        } finally {
          setBusy(p.save, false);
        }
      });
      p.save.className = ''; tools.append(p.save);
      box.addEventListener('input', () => {
        p.saveStatus.textContent = box.value === p.saved ? 'Saved' : 'Unsaved changes';
        p.saveStatus.classList.toggle('unsaved', box.value !== p.saved);
        p.saveStatus.dataset.state = box.value === p.saved ? 'saved' : 'unsaved';
        p.el.classList.toggle('has-unsaved', box.value !== p.saved);
      });
      box.onkeydown = e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); p.save.click(); }
        if (e.key === 'Escape') box.blur();
        if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); box.setRangeText('    ', box.selectionStart, box.selectionEnd, 'end'); }
      };
    }
    tools.append(actions, button('Hide', () => { hiddenSlots.add(m.id); layout(); }));
    el.append(tools, saveStatus, box); $('#grid').append(el); panes.set(m.id, p);
  }
  p.nick = m.nickname;
  p.name.textContent = m.nickname + (mine ? ' (you)' : '') + (m.role === 'leader' ? ', leader' : '') + (m.can_save ? '' : ', saving off');
  box_update(p, m, mine);
  p.el.classList.toggle('mine', mine); p.el.classList.toggle('pinned', s.pinned === m.slot);
  const canManage = !mine && (s.admin || (s.leader && m.role !== 'leader'));
  const key = [s.admin, canManage, m.can_save, s.pinned === m.slot].join();
  if (key !== p.key) {
    p.key = key; p.actions.replaceChildren();
    if (s.admin) p.actions.append(button(s.pinned === m.slot ? 'Unpin' : 'Pin', () => act('pin', m.slot)));
    if (canManage) p.actions.append(button(m.can_save ? 'Stop saving' : 'Allow saving', () => act('lock', m.slot)), button('Kick', () => act('kick', m.slot)));
  }
}
function box_update(p, m, mine) {
  if (!mine && p.box.value !== m.content) p.box.value = m.content;
  if (p.save) p.save.disabled = !m.can_save;
  if (mine) {
    p.saveStatus.dataset.state = p.box.value === p.saved ? 'saved' : 'unsaved';
    p.saveStatus.textContent = p.box.value === p.saved ? 'Saved' : 'Unsaved changes';
    p.saveStatus.classList.toggle('unsaved', p.box.value !== p.saved);
    p.el.classList.toggle('has-unsaved', p.box.value !== p.saved);
  }
  if (!mine) p.saveStatus.textContent = 'Shared snapshot';
}
function layout() {
  $('#hidden').replaceChildren(...[...hiddenSlots].map(id => button('Show ' + panes.get(id).nick, () => { hiddenSlots.delete(id); layout(); })));
  layoutPanes();
}
setInterval(() => {
  if (!roomPage || !expires) return;
  const s = Math.max(0, Math.floor((expires - Date.now()) / 1000));
  $('#timer').textContent = `Closes in ${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ${s % 60}s`;
}, 1000);

if ($('#entry')) $('#entry').onsubmit = run(async e => {
  e.preventDefault();
  const f = e.target, captcha = window.turnstile?.getResponse(widget);
  if (!f.nickname.value.trim()) { fieldError(f.nickname, 'Add a nickname to continue.'); return; }
  if (!code && !f.elements.namedItem('name').value.trim()) { fieldError(f.elements.namedItem('name'), 'Give the room a name.'); return; }
  if (!captcha) { say('Complete the security check before continuing.', 'error'); $('.captcha-wrap')?.classList.add('needs-attention'); return; }
  $('.captcha-wrap')?.classList.remove('needs-attention');
  const body = { nickname: f.nickname.value.trim(), passcode: f.passcode.value, captcha,
    name: f.elements.namedItem('name').value.trim(), private: f.elements.namedItem('private').checked };
  const submit = $('#go');
  setBusy(submit, true, code ? 'Joining…' : 'Creating…');
  try {
    const r = await api(code ? `/rooms/${code}/join` : '/rooms', body);
    say(code ? 'Room joined.' : 'Room created.', 'success');
    location.href = `/room.html#${encodeURIComponent(r.code)}`;
  } catch (error) {
    if (error.status === 403 && /passcode/i.test(error.message)) {
      setSetupStep(2, true);
      fieldError(f.elements.namedItem('passcode'), 'The passcode is incorrect. Try again.');
    }
    throw error;
  } finally {
    setBusy(submit, false);
    window.turnstile.reset(widget);
  }
});
if ($('#loadingRetry')) $('#loadingRetry').onclick = run(async () => { await route(); });
if ($('#setupNext')) $('#setupNext').onclick = () => {
  const nickname = $('#entry [name=nickname]');
  if (!nickname.value.trim()) { fieldError(nickname, 'Add a nickname to continue.'); return; }
  fieldError(nickname, '');
  say(''); setSetupStep(2, true);
};
if ($('#setupNextRoom')) $('#setupNextRoom').onclick = () => {
  if (!code && !$('#entry [name=name]').value.trim()) {
    fieldError($('#entry [name=name]'), 'Give your new room a name to continue.'); return;
  }
  fieldError($('#entry [name=name]'), '');
  say(''); setSetupStep(3, true);
};
document.querySelectorAll('.setup-back').forEach(b => b.onclick = () => { say(''); setSetupStep(Number(b.dataset.backStep), true); });
$('#layoutModes')?.addEventListener('click', e => {
  const choice = e.target.closest('[data-layout]');
  if (choice) setWorkspaceLayout(choice.dataset.layout);
});
if ($('#layoutReset')) $('#layoutReset').onclick = () => setWorkspaceLayout('grid');
if ($('#mobilePrev')) $('#mobilePrev').onclick = () => moveMobilePane(-1);
if ($('#mobileNext')) $('#mobileNext').onclick = () => moveMobilePane(1);
if ($('#copy')) $('#copy').onclick = run(async () => { await navigator.clipboard.writeText(location.href); say('Invite link copied.'); });
if ($('#leave')) $('#leave').onclick = run(async () => { if (!discard()) return; if (last?.me) await act('leave'); panes.clear(); location.href = '/index.html'; });
if ($('#chaosToggle')) $('#chaosToggle').onclick = run(async () => {
  const action = last?.chaos?.enabled ? 'stop' : 'start';
  await api(`/rooms/${code}/chaos`, { action, level: $('#chaosLevel').value });
  say(action === 'start' ? 'Chaos mode activated.' : 'Chaos mode stopped.', 'success');
  await refresh();
});
if ($('#chaosLevel')) $('#chaosLevel').onchange = run(async e => {
  await api(`/rooms/${code}/chaos`, { action: 'level', level: e.target.value });
  await refresh();
});
let armed = false;
if ($('#remove')) $('#remove').onclick = run(async () => {
  if (!armed) { armed = true; say('Press Delete room again to confirm.'); setTimeout(() => armed = false, 4000); return; }
  await act('delete'); panes.clear(); location.href = '/index.html';
});
$('#adminBtn').onclick = () => {
  if (admin) { if (roomPage) location.href = '/index.html'; else location.hash = ''; return; }
  const f = document.createElement('form'), i = document.createElement('input'), b = document.createElement('button');
  i.type = 'password'; i.placeholder = 'Admin password'; i.setAttribute('aria-label', 'Admin password'); b.textContent = 'Sign in';
  f.append(i, b); $('#msg').replaceChildren(f); i.focus();
  f.onsubmit = run(async e => {
    e.preventDefault();
    await api('/admin', { password: i.value });
    admin = true;
    if ($('#adminPanel')) $('#adminPanel').hidden = false;
    if (roomPage) await refresh(); else await route();
  });
};
if ($('#life')) $('#life').onsubmit = run(async e => { e.preventDefault(); await api('/admin/lifespan', { minutes: +e.target.minutes.value }); say('Lifespan saved.', 'success'); });
const themeNames = new Map([
  ['neon', 'Neon'], ['dusk', 'Dusk'], ['forest', 'Forest'], ['petal', 'Petal Mist'],
  ['sage', 'Sage Bloom'], ['linen', 'Lavender Linen'], ['crimson', 'Crimson Rose'],
  ['harvest', 'Harvest Gold'], ['rosewood', 'Rosewood'], ['coastal', 'Coastal Sky'],
  ['amethyst', 'Amethyst Haze'], ['chaos', 'Chaos']
]);
const setTheme = t => {
  const selected = themeNames.has(t) ? t : 'neon';
  document.documentElement.dataset.theme = selected;
  $('#theme').value = selected;
  $('#themeCurrent').textContent = themeNames.get(selected);
  document.querySelectorAll('.theme-option').forEach(option => {
    option.setAttribute('aria-checked', String(option.dataset.themeValue === selected));
  });
};
function closeThemeMenu(restoreFocus = false) {
  const menu = $('#themeMenu'), toggle = $('#themeToggle');
  toggle.setAttribute('aria-expanded', 'false');
  menu.setAttribute('aria-hidden', 'true');
  menu.classList.remove('open');
  window.setTimeout(() => {
    if (toggle.getAttribute('aria-expanded') === 'false' && !menu.classList.contains('open')) menu.hidden = true;
  }, 190);
  if (restoreFocus) toggle.focus();
}
function positionThemeMenu() {
  const menu = $('#themeMenu');
  if (!window.matchMedia('(max-width: 700px)').matches) {
    menu.style.removeProperty('--theme-menu-top');
    menu.style.removeProperty('--theme-menu-left');
    return;
  }
  const rect = $('#themeToggle').getBoundingClientRect();
  const width = Math.min(304, window.innerWidth - 24);
  const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
  menu.style.setProperty('--theme-menu-top', `${rect.bottom + 8}px`);
  menu.style.setProperty('--theme-menu-left', `${left}px`);
}
function openThemeMenu() {
  const menu = $('#themeMenu'), toggle = $('#themeToggle');
  if (menu.classList.contains('open')) return;
  positionThemeMenu();
  menu.hidden = false;
  menu.setAttribute('aria-hidden', 'false');
  toggle.setAttribute('aria-expanded', 'true');
  window.requestAnimationFrame(() => {
    if (toggle.getAttribute('aria-expanded') === 'true') menu.classList.add('open');
  });
  (menu.querySelector('[aria-checked="true"]') || menu.querySelector('.theme-option')).focus();
}
window.addEventListener('resize', () => {
  if ($('#themeToggle').getAttribute('aria-expanded') === 'true') positionThemeMenu();
});
$('#themeToggle').onclick = () => {
  if ($('#themeToggle').getAttribute('aria-expanded') !== 'true') openThemeMenu();
  else closeThemeMenu();
};
$('#themeToggle').onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openThemeMenu(); }
};
$('#themeMenu').addEventListener('click', e => {
  const option = e.target.closest('.theme-option');
  if (!option) return;
  $('#theme').value = option.dataset.themeValue;
  $('#theme').dispatchEvent(new Event('change', { bubbles: true }));
  closeThemeMenu(true);
});
$('#themeMenu').addEventListener('keydown', e => {
  const options = [...$('#themeMenu').querySelectorAll('.theme-option')];
  const current = options.indexOf(document.activeElement);
  let next = current;
  if (e.key === 'ArrowDown') next = Math.min(current + 2, options.length - 1);
  else if (e.key === 'ArrowUp') next = Math.max(current - 2, 0);
  else if (e.key === 'ArrowRight' && current % 2 === 0) next = Math.min(current + 1, options.length - 1);
  else if (e.key === 'ArrowLeft' && current % 2 === 1) next = current - 1;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = options.length - 1;
  else if (e.key === 'Escape') { e.preventDefault(); closeThemeMenu(true); return; }
  else return;
  e.preventDefault();
  options[next].focus();
});
document.addEventListener('click', e => {
  if (!e.target.closest('.theme-control') && !$('#themeMenu').hidden) closeThemeMenu();
});
$('.theme-control').addEventListener('focusout', e => {
  if (e.relatedTarget && !$('.theme-control').contains(e.relatedTarget) && !$('#themeMenu').hidden) closeThemeMenu();
});
$('#theme').onchange = e => {
  if (chaosActive) return;
  setTheme(e.target.value);
  try { localStorage.theme = e.target.value; } catch {}
};
try { setTheme(localStorage.theme || 'neon'); } catch { setTheme('neon'); }
window.onhashchange = e => { if (discard()) run(route)(); else history.replaceState(null, '', e.oldURL); };
window.addEventListener('load', run(async () => {
  const c = await api('/config');
  admin = c.admin;
  if ($('#adminPanel')) $('#adminPanel').hidden = !admin;
  if (roomPage) setWorkspaceLayout(workspaceLayout);
  if ($('#captcha')) widget = window.turnstile?.render('#captcha', { sitekey: c.sitekey });
  await route();
}));
