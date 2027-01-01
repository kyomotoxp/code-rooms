const $ = s => document.querySelector(s);
const panes = new Map(), hiddenSlots = new Set();
let code = '', admin = false, widget, timer, expires, last, activePaneId = null, workspaceLayout = 'grid', routeGeneration = 0;
let loadingTimer, loadingStartedAt = 0, loadingTipIndex = -1, adminArrivalTimer, adminBadgeShimmerTimer;
let knownAdminVisitors = new Map(), adminPresenceInitialized = false;
let chaosActive = false, lastChaosActivation = null, pendingChaosActivation = false, chaosOptionsSignature = '';
let chaosOverlayTimer, chaosFocusReturn = null;
let adminDashboardBusy = false;
const roomPage = document.body.dataset.page === 'room';
const adminPage = document.body.dataset.page === 'admin';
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
function shimmerAdminBadge() {
  const badge = $('#adminBadge');
  if (!admin || !badge || badge.hidden || !document.body.classList.contains('admin-presence')) return;
  badge.classList.remove('is-shimmering');
  void badge.offsetWidth;
  badge.classList.add('is-shimmering');
  clearTimeout(adminBadgeShimmerTimer);
  adminBadgeShimmerTimer = setTimeout(() => badge.classList.remove('is-shimmering'), 900);
}
const say = (t, tone = '') => {
  const message = $('#msg');
  message.textContent = t;
  message.dataset.tone = tone;
  message.classList.toggle('show', Boolean(t));
  if (tone === 'success') shimmerAdminBadge();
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
function syncAdminAccess() {
  const nickname = $('#entry [name=nickname]'), access = $('#adminAccess');
  if (!nickname || !access) return;
  const isAdminName = nickname.value.trim().toLowerCase() === 'kyo';
  access.hidden = !isAdminName;
  if (!isAdminName) $('#adminPassword').value = '';
}
if ($('#entry [name=nickname]')) {
  $('#entry [name=nickname]').addEventListener('input', syncAdminAccess);
  syncAdminAccess();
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
function showAdminAnnouncement(title, detail) {
  const overlay = $('#adminArrival');
  if (!overlay) return;
  const character = $('#adminArrivalCharacter');
  if (character && !character.hasAttribute('src')) character.src = character.dataset.src;
  $('#adminArrivalTitle').textContent = title;
  $('#adminArrivalRoom').textContent = detail;
  overlay.hidden = false;
  overlay.classList.remove('is-entering');
  void overlay.offsetWidth;
  overlay.classList.add('is-entering');
  clearTimeout(adminArrivalTimer);
  adminArrivalTimer = setTimeout(() => {
    overlay.hidden = true;
    overlay.classList.remove('is-entering');
  }, 5200);
}
function showAdminArrival() {
  if (!admin) return;
  showAdminAnnouncement('ADMIN MODE ACTIVE', `You entered ${$('#roomName').textContent} with admin access.`);
}
function adminVisitorChip(visitor) {
  const chip = document.createElement('span'), emblem = document.createElement('span'),
    name = document.createElement('span'), label = document.createElement('span');
  chip.className = 'room-admin-chip';
  emblem.className = 'admin-emblem';
  emblem.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 9; i++) emblem.append(document.createElement('i'));
  name.className = 'room-admin-name';
  name.textContent = visitor.username;
  label.className = 'room-admin-tag';
  label.textContent = 'ADMIN';
  chip.append(emblem, name, label);
  return chip;
}
function updateRoomAdminPresence(state) {
  const visitors = state.adminVisitors || [];
  const list = $('#roomAdminVisitors');
  if (list) {
    list.replaceChildren(...visitors.map(adminVisitorChip));
    $('#roomAdminPresence').hidden = visitors.length === 0;
  }
  if (adminPresenceInitialized) {
    const entered = visitors.find(visitor =>
      visitor.id !== state.adminVisitorId && knownAdminVisitors.get(visitor.id) !== visitor.entered_at);
    if (entered) showAdminAnnouncement('ADMIN HAS ENTERED', `${entered.username} entered ${state.name}.`);
  }
  knownAdminVisitors = new Map(visitors.map(visitor => [visitor.id, visitor.entered_at]));
  adminPresenceInitialized = true;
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
  const wasChaosActive = chaosActive;
  chaosActive = Boolean(chaos.enabled);
  syncChaosOnlyThemes();
  if (chaosActive) {
    if (document.documentElement.dataset.theme !== chaos.theme) setTheme(chaos.theme);
  } else {
    if (wasChaosActive) {
      if (!$('#themeMenu').hidden) closeThemeMenu();
      let preferred = 'neon';
      try { preferred = localStorage.theme || preferred; } catch {}
      setTheme(preferred);
    }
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
    ? `${themeName} is active. Use Theme to change it; the choice stays until Chaos Mode stops.`
    : active
    ? `${chaos.level === 'wild' ? 'Wild' : 'Mild'} chaos is live. Use Theme to change the shared palette.`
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
  $('#chaosVoteTitle').textContent = locked ? 'Current palette' : 'Vote the next vibe';
  $('#chaosVoteHint').textContent = locked
    ? `${themeName} stays active until Chaos Mode stops, unless someone chooses another palette from Theme.`
    : 'Vote for the next palette, or choose one from Theme to apply it for everyone until Chaos Mode stops.';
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
function closeChaosActivation() {
  const overlay = $('#chaosActivation');
  clearTimeout(chaosOverlayTimer);
  if (overlay.hidden) return;
  overlay.hidden = true;
  $('header').inert = false;
  $('#room').inert = false;
  $('#msg').inert = false;
  if (chaosFocusReturn?.isConnected) chaosFocusReturn.focus({ preventScroll: true });
  chaosFocusReturn = null;
}
function showChaosActivation() {
  const overlay = $('#chaosActivation');
  clearTimeout(chaosOverlayTimer);
  chaosFocusReturn = document.activeElement;
  overlay.hidden = false;
  overlay.dataset.phase = 'active';
  $('#chaosPhase').textContent = 'QUICK GUIDE';
  $('#chaosCharacter').src = 'chaos-active.png';
  $('#chaosOverlayTitle').textContent = 'Chaos Mode is live';
  $('#chaosOverlayCopy').textContent = 'Palettes shift automatically. Vote below, or pick a palette from Theme to change it for everyone.';
  $('header').inert = true;
  $('#room').inert = true;
  $('#msg').inert = true;
  $('#chaosSkip').focus();
  overlay.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeChaosActivation();
    }
  };
  chaosOverlayTimer = setTimeout(closeChaosActivation, 4200);
}
if ($('#chaosSkip')) $('#chaosSkip').onclick = closeChaosActivation;
if ($('#adminArrivalDismiss')) $('#adminArrivalDismiss').onclick = () => {
  clearTimeout(adminArrivalTimer);
  $('#adminArrival').hidden = true;
  $('#adminArrival').classList.remove('is-entering');
};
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
function updateAdminCountdowns() {
  document.querySelectorAll('[data-admin-expiry]').forEach(el => {
    const seconds = Math.max(0, Math.ceil((Date.parse(el.dataset.adminExpiry) - Date.now()) / 1000));
    const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600) % 24;
    const minutes = Math.floor(seconds / 60) % 60;
    el.textContent = seconds === 0 ? 'Expiring now'
      : days ? `${days}d ${hours}h remaining`
      : hours ? `${hours}h ${minutes}m remaining`
      : `${minutes}m remaining`;
  });
}
function createAdminRoomCard(room) {
  const card = document.createElement('article');
  card.className = 'admin-room-card';
  const heading = document.createElement('div');
  heading.className = 'admin-room-heading';
  const titleGroup = document.createElement('div'), title = document.createElement('h4'), codeLabel = document.createElement('span');
  title.textContent = room.name;
  codeLabel.className = 'admin-room-code';
  codeLabel.textContent = `Room code · ${room.code}`;
  titleGroup.append(title, codeLabel);
  const visibility = document.createElement('span');
  visibility.className = `admin-visibility${room.is_private ? ' private' : ''}`;
  visibility.textContent = room.is_private ? 'Private' : 'Public';
  heading.append(titleGroup, visibility);

  const facts = document.createElement('div');
  facts.className = 'admin-room-facts';
  const memberFact = document.createElement('div'), memberLabel = document.createElement('span'), memberCount = document.createElement('strong');
  memberLabel.textContent = 'Members';
  memberCount.textContent = `${room.member_count} / 4`;
  memberFact.append(memberLabel, memberCount);
  const expiryFact = document.createElement('div'), expiryLabel = document.createElement('span'), expiry = document.createElement('strong');
  expiryLabel.textContent = 'Room expires';
  expiry.dataset.adminExpiry = room.expires_at;
  expiry.title = `Expires ${new Date(room.expires_at).toLocaleString()}`;
  expiryFact.append(expiryLabel, expiry);
  facts.append(memberFact, expiryFact);

  const members = document.createElement('div');
  members.className = 'admin-member-list';
  if (!room.members.length) {
    const empty = document.createElement('p');
    empty.className = 'admin-empty-members';
    empty.textContent = 'No members currently in this room.';
    members.append(empty);
  }
  for (const member of room.members) {
    const row = document.createElement('div'), identity = document.createElement('div'), name = document.createElement('strong'), role = document.createElement('small'), actions = document.createElement('div');
    row.className = 'admin-member';
    identity.className = 'admin-member-identity';
    name.textContent = member.nickname;
    role.textContent = `${member.role === 'leader' ? 'Room leader' : 'Member'} · slot ${member.slot}`;
    identity.append(name, role);
    actions.className = 'admin-member-actions';
    const kick = button('Kick', async () => {
      if (!confirm(`Kick ${member.nickname} from "${room.name}"? They will be able to rejoin.`)) return;
      await api(`/rooms/${encodeURIComponent(room.code)}/action`, { action: 'kick', member_id: member.id });
      say(`${member.nickname} was kicked from the room.`, 'success');
      await refreshAdminDashboard();
    });
    const ban = button('Ban', async () => {
      if (!confirm(`Ban ${member.nickname} from "${room.name}"? They will not be able to rejoin this room.`)) return;
      await api(`/rooms/${encodeURIComponent(room.code)}/action`, { action: 'ban', member_id: member.id });
      say(`${member.nickname} was banned from the room.`, 'success');
      await refreshAdminDashboard();
    });
    kick.classList.add('admin-kick');
    ban.classList.add('admin-ban');
    actions.append(kick, ban);
    row.append(identity, actions);
    members.append(row);
  }

  const controls = document.createElement('div');
  controls.className = 'admin-room-controls';
  const extendLabel = document.createElement('label'), extendSelect = document.createElement('select');
  extendLabel.textContent = 'Extend by';
  extendSelect.setAttribute('aria-label', `Expiry extension for ${room.name}`);
  for (const [minutes, text] of [[60, '1 hour'], [360, '6 hours'], [1440, '24 hours'], [10080, '7 days']]) {
    const option = document.createElement('option');
    option.value = String(minutes);
    option.textContent = text;
    extendSelect.append(option);
  }
  extendLabel.append(extendSelect);
  const extend = button('Add time', async () => {
    const minutes = Number(extendSelect.value);
    await api(`/admin/rooms/${encodeURIComponent(room.code)}/extend`, { minutes });
    say(`Added ${extendSelect.options[extendSelect.selectedIndex].textContent} to "${room.name}".`, 'success');
    await refreshAdminDashboard();
  });
  extend.classList.add('admin-extend');
  const open = document.createElement('a');
  open.className = 'admin-open-room';
  open.href = `/room.html#${encodeURIComponent(room.code)}`;
  open.textContent = 'Open room';
  controls.append(extendLabel, extend, open);
  card.append(heading, facts, members, controls);
  return card;
}
async function refreshAdminDashboard() {
  if (!admin || roomPage || !$('#adminRooms') || adminDashboardBusy) return;
  adminDashboardBusy = true;
  const refreshButton = $('#adminRefresh');
  setBusy(refreshButton, true, 'Refreshing…');
  try {
    const rooms = await api('/admin/rooms');
    $('#adminRoomCount').textContent = String(rooms.length);
    $('#adminMemberCount').textContent = String(rooms.reduce((total, room) => total + room.member_count, 0));
    $('#adminPrivateCount').textContent = String(rooms.filter(room => room.is_private).length);
    const list = $('#adminRooms');
    if (rooms.length) {
      list.replaceChildren(...rooms.map(createAdminRoomCard));
      updateAdminCountdowns();
    } else {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = 'No active rooms right now.';
      list.replaceChildren(empty);
    }
  } finally {
    adminDashboardBusy = false;
    setBusy(refreshButton, false);
  }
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
  const nextCode = location.hash.slice(1);
  if (roomPage && nextCode !== code) {
    knownAdminVisitors.clear();
    adminPresenceInitialized = false;
    clearTimeout(adminArrivalTimer);
    if ($('#adminArrival')) $('#adminArrival').hidden = true;
  }
  code = nextCode;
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
      if (last?.admin) showAdminArrival();
      maybeShowChaosActivation();
      poll();
    } catch (e) {
      if (generation !== routeGeneration) return;
      showLoadingError(e);
    }
    return;
  }
  if (adminPage) return;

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
  document.body.classList.toggle('admin-presence', Boolean(s.admin));
  if ($('#adminBadge')) $('#adminBadge').hidden = !s.admin;
  updateRoomAdminPresence(s);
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
  if (roomPage && expires) {
    const s = Math.max(0, Math.floor((expires - Date.now()) / 1000));
    $('#timer').textContent = `Closes in ${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ${s % 60}s`;
  }
  updateAdminCountdowns();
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
if ($('#adminSignIn')) $('#adminSignIn').onclick = run(async () => {
  const nickname = $('#entry [name=nickname]').value.trim();
  const password = $('#adminPassword').value;
  if (nickname.toLowerCase() !== 'kyo') throw new Error('Admin sign-in is only available for username kyo.');
  if (!password) { $('#adminPassword').focus(); throw new Error('Enter the admin password.'); }
  await api('/admin', { username: nickname, password });
  admin = true;
  location.href = '/admin.html';
});
if ($('#adminLoginForm')) $('#adminLoginForm').onsubmit = run(async e => {
  e.preventDefault();
  await api('/admin', {
    username: e.target.elements.username.value,
    password: e.target.elements.password.value
  });
  admin = true;
  $('#adminLogin').hidden = true;
  $('#adminPanel').hidden = false;
  await refreshAdminDashboard();
});
if ($('#life')) $('#life').onsubmit = run(async e => { e.preventDefault(); await api('/admin/lifespan', { minutes: +e.target.minutes.value }); say('Lifespan saved.', 'success'); });
if ($('#adminRefresh')) $('#adminRefresh').onclick = run(refreshAdminDashboard);
setInterval(() => {
  if (admin && !roomPage && $('#adminPanel') && !$('#adminPanel').hidden) run(refreshAdminDashboard)();
}, 30000);
const themeNames = new Map([
  ['neon', 'Neon'], ['dusk', 'Dusk'], ['forest', 'Forest'], ['petal', 'Petal Mist'],
  ['sage', 'Sage Bloom'], ['linen', 'Lavender Linen'], ['crimson', 'Crimson Rose'],
  ['harvest', 'Harvest Gold'], ['rosewood', 'Rosewood'], ['coastal', 'Coastal Sky'],
  ['amethyst', 'Amethyst Haze'], ['chaos', 'Chaos'], ['aurora', 'Aurora'],
  ['sunset', 'Sunset'], ['mauve-glow', 'Mauve Glow'], ['luigi', 'Luigi']
]);
const chaosOnlyThemes = new Set(['aurora', 'sunset', 'mauve-glow', 'luigi']);
function syncChaosOnlyThemes() {
  document.querySelectorAll('[data-chaos-only]').forEach(option => { option.hidden = !chaosActive; });
  $('#themeCount').textContent = `${themeNames.size - (chaosActive ? 0 : chaosOnlyThemes.size)} themes`;
}
const setTheme = t => {
  const selected = themeNames.has(t) && (chaosActive || !chaosOnlyThemes.has(t)) ? t : 'neon';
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
  if (chaosActive) {
    const theme = e.target.value;
    run(async () => {
      await api(`/rooms/${code}/chaos`, { action: 'theme', theme });
      setTheme(theme);
      say(`${themeNames.get(theme)} is now active for everyone until Chaos Mode stops.`, 'success');
      await refresh();
    })();
    return;
  }
  if (chaosOnlyThemes.has(e.target.value)) return;
  setTheme(e.target.value);
  try { localStorage.theme = e.target.value; } catch {}
};
try { setTheme(localStorage.theme || 'neon'); } catch { setTheme('neon'); }
syncChaosOnlyThemes();
window.onhashchange = e => { if (discard()) run(route)(); else history.replaceState(null, '', e.oldURL); };
window.addEventListener('load', run(async () => {
  const c = await api('/config');
  admin = c.admin;
  if ($('#adminPanel')) $('#adminPanel').hidden = !admin;
  if ($('#adminLogin')) $('#adminLogin').hidden = admin;
  if (roomPage) setWorkspaceLayout(workspaceLayout);
  if ($('#captcha')) widget = window.turnstile?.render('#captcha', { sitekey: c.sitekey });
  await route();
  if (admin && !roomPage) await run(refreshAdminDashboard)();
}));
