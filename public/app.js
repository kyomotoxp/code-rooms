const $ = s => document.querySelector(s);
const panes = new Map(), hiddenSlots = new Set();
let code = '', admin = false, widget, timer, expires, last, activePaneId = null, workspaceLayout = 'grid';

function updateMobileLayout() {
  const mobile = window.matchMedia('(max-width: 700px)').matches;
  document.body.classList.toggle('mobile-layout', mobile);
  document.documentElement.style.setProperty('--app-height', `${window.innerHeight}px`);
}

updateMobileLayout();
window.addEventListener('resize', updateMobileLayout);
window.addEventListener('orientationchange', updateMobileLayout);

const say = t => $('#msg').textContent = t;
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
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };
function button(text, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'quiet'; b.textContent = text; b.onclick = run(onClick);
  return b;
}
const act = async (action, slot = 0) => { await api(`/rooms/${code}/action`, { action, slot }); if (action !== 'leave' && action !== 'delete') await refresh(); };

async function route() {
  clearTimeout(timer); panes.clear(); hiddenSlots.clear(); activePaneId = null; $('#grid').replaceChildren(); say('');
  code = location.hash.slice(1);
  if (code) { try { await refresh(); setSetupStep(3); return poll(); } catch (e) { if (e.status !== 403) say(e.message); } }
  $('#room').hidden = true; $('#lobby').hidden = false;
  setSetupStep(1);
  $('#roomNameField').hidden = Boolean(code);
  $('#setupRoomHint').textContent = code
    ? 'You are joining an existing room. Choose an open room from the list or follow an invite link.'
    : 'Set up a new room, or choose an open room from the list.';
  const list = await api('/rooms');
  $('#rooms').replaceChildren(...list.map(r => {
    const li = document.createElement('li'), name = document.createElement('span');
    li.className = 'room-row';
    name.textContent = `${r.name}, ${r.people} of 4${r.is_private ? ', private' : ''}`;
    li.append(name, button('Choose', () => { location.hash = r.code; $('#entry').nickname.focus(); }));
    return li;
  }));
  if (!list.length) $('#rooms').textContent = 'No open rooms yet. Create the first one.';
}
function poll() {
  timer = setTimeout(async () => {
    try { await refresh(); updateConnection(true); poll(); }
    catch (e) { updateConnection(false); say(e.message); if (e.status === 403 || e.status === 404) location.hash = ''; else poll(); }
  }, 3000);
}
async function refresh() {
  const wanted = code, s = await api('/rooms/' + wanted);
  if (wanted !== code) return;
  updateConnection(true);
  last = s; expires = new Date(s.expires);
  $('#lobby').hidden = true; $('#room').hidden = false;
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
        await api(`/rooms/${code}/save`, { content }); p.saved = content; p.saveStatus.textContent = 'Saved just now'; p.saveStatus.classList.remove('unsaved'); say('Changes saved.');
      });
      p.save.className = ''; tools.append(p.save);
      box.addEventListener('input', () => {
        p.saveStatus.textContent = box.value === p.saved ? 'Saved' : 'Unsaved changes';
        p.saveStatus.classList.toggle('unsaved', box.value !== p.saved);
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
  if (!mine) p.saveStatus.textContent = 'Shared snapshot';
}
function layout() {
  $('#hidden').replaceChildren(...[...hiddenSlots].map(id => button('Show ' + panes.get(id).nick, () => { hiddenSlots.delete(id); layout(); })));
  layoutPanes();
}
setInterval(() => {
  if (!expires || $('#room').hidden) return;
  const s = Math.max(0, Math.floor((expires - Date.now()) / 1000));
  $('#timer').textContent = `Closes in ${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m ${s % 60}s`;
}, 1000);

$('#entry').onsubmit = run(async e => {
  e.preventDefault();
  const f = e.target, captcha = window.turnstile?.getResponse(widget);
  if (!captcha) throw new Error('Wait for the captcha to finish.');
  if (!code && !f.name.value && !f.elements.namedItem('name').value) throw new Error('Give the room a name.');
  const body = { nickname: f.nickname.value.trim(), passcode: f.passcode.value, captcha,
    name: f.elements.namedItem('name').value.trim(), private: f.elements.namedItem('private').checked };
  try {
    const r = await api(code ? `/rooms/${code}/join` : '/rooms', body);
    if (r.code === code) await route(); else location.hash = r.code;
  } finally { window.turnstile.reset(widget); }
});
$('#setupNext').onclick = () => {
  const nickname = $('#entry [name=nickname]');
  if (!nickname.value.trim()) { nickname.focus(); say('Add a nickname to continue.'); return; }
  say(''); setSetupStep(2, true);
};
$('#setupNextRoom').onclick = () => {
  if (!code && !$('#entry [name=name]').value.trim()) {
    $('#entry [name=name]').focus(); say('Give your new room a name to continue.'); return;
  }
  say(''); setSetupStep(3, true);
};
document.querySelectorAll('.setup-back').forEach(b => b.onclick = () => { say(''); setSetupStep(Number(b.dataset.backStep), true); });
$('#layoutModes').addEventListener('click', e => {
  const choice = e.target.closest('[data-layout]');
  if (choice) setWorkspaceLayout(choice.dataset.layout);
});
$('#layoutReset').onclick = () => setWorkspaceLayout('grid');
$('#mobilePrev').onclick = () => moveMobilePane(-1);
$('#mobileNext').onclick = () => moveMobilePane(1);
$('#copy').onclick = run(async () => { await navigator.clipboard.writeText(location.href); say('Invite link copied.'); });
$('#leave').onclick = run(async () => { if (last.me) await act('leave'); location.hash = ''; });
let armed = false;
$('#remove').onclick = run(async () => {
  if (!armed) { armed = true; say('Press Delete room again to confirm.'); setTimeout(() => armed = false, 4000); return; }
  await act('delete'); location.hash = '';
});
$('#adminBtn').onclick = () => {
  if (admin) { location.hash = ''; return; }
  const f = document.createElement('form'), i = document.createElement('input'), b = document.createElement('button');
  i.type = 'password'; i.placeholder = 'Admin password'; i.setAttribute('aria-label', 'Admin password'); b.textContent = 'Sign in';
  f.append(i, b); $('#msg').replaceChildren(f); i.focus();
  f.onsubmit = run(async e => { e.preventDefault(); await api('/admin', { password: i.value }); admin = true; $('#adminPanel').hidden = false; await route(); });
};
$('#life').onsubmit = run(async e => { e.preventDefault(); await api('/admin/lifespan', { minutes: +e.target.minutes.value }); say('Lifespan saved.'); });
const themeNames = new Map([
  ['neon', 'Neon'], ['dusk', 'Dusk'], ['forest', 'Forest'], ['petal', 'Petal Mist'],
  ['sage', 'Sage Bloom'], ['linen', 'Lavender Linen'], ['crimson', 'Crimson Rose']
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
function openThemeMenu() {
  const menu = $('#themeMenu'), toggle = $('#themeToggle');
  if (menu.classList.contains('open')) return;
  menu.hidden = false;
  menu.setAttribute('aria-hidden', 'false');
  toggle.setAttribute('aria-expanded', 'true');
  window.requestAnimationFrame(() => {
    if (toggle.getAttribute('aria-expanded') === 'true') menu.classList.add('open');
  });
  (menu.querySelector('[aria-checked="true"]') || menu.querySelector('.theme-option')).focus();
}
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
  if (e.key === 'ArrowDown') next = (current + 1) % options.length;
  else if (e.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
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
$('#theme').onchange = e => { setTheme(e.target.value); try { localStorage.theme = e.target.value; } catch {} };
try { setTheme(localStorage.theme || 'neon'); } catch { setTheme('neon'); }
window.onhashchange = run(route);
window.addEventListener('load', run(async () => {
  const c = await api('/config');
  admin = c.admin; $('#adminPanel').hidden = !admin;
  setWorkspaceLayout(workspaceLayout);
  widget = window.turnstile?.render('#captcha', { sitekey: c.sitekey });
  await route();
}));
