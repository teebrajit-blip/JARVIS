// ── Element refs ──────────────────────────────────────────────────────────────
const form        = document.querySelector('#chat-form');
const input       = document.querySelector('#message-input');
const messages    = document.querySelector('#messages');
const sendButton  = document.querySelector('#send-button');
const modeLabel   = document.querySelector('#mode-label');
const stopBtn     = document.querySelector('#stop-btn');
const refreshBtn  = document.querySelector('#refresh-activity');
const activityList = document.querySelector('#activity-list');

// Confirmation modal
const overlay     = document.querySelector('#confirm-overlay');
const dialog      = document.querySelector('#confirm-dialog');
const confirmIcon  = document.querySelector('#confirm-icon');
const confirmTitle = document.querySelector('#confirm-title');
const cdAction    = document.querySelector('#cd-action');
const cdTarget    = document.querySelector('#cd-target');
const cdReason    = document.querySelector('#cd-reason');
const cdLevel     = document.querySelector('#cd-level');
const btnAllow    = document.querySelector('#confirm-allow');
const btnDeny     = document.querySelector('#confirm-deny');

// Nav
const navItems    = document.querySelectorAll('.nav-item[data-view]');
const viewChat    = document.querySelector('#view-chat');
const viewActivity = document.querySelector('#view-activity');

const history = [];
let activePendingId = null;


// ── View switching ─────────────────────────────────────────────────────────────
function switchView(view) {
  viewChat.classList.toggle('hidden', view !== 'chat');
  viewActivity.classList.toggle('hidden', view !== 'activity');
  navItems.forEach(btn => btn.classList.toggle('active', btn.dataset.view === view));
  if (view === 'activity') loadActivity();
}

navItems.forEach(btn => {
  if (!btn.disabled) {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  }
});


// ── Chat helpers ───────────────────────────────────────────────────────────────
function addMessage(role, content) {
  const article = document.createElement('article');
  article.className = `message ${role}-message`;
  article.innerHTML = `
    <div class="avatar">${role === 'assistant' ? 'A' : 'YOU'}</div>
    <div><p class="message-label">${role === 'assistant' ? 'AERIS' : 'YOU'} <span>NOW</span></p><p></p></div>`;
  article.querySelector('p:last-child').textContent = content;
  messages.appendChild(article);
  article.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

function addSystemNote(text, cls = '') {
  const p = document.createElement('p');
  p.className = `system-note ${cls}`;
  p.textContent = text;
  messages.appendChild(p);
  p.scrollIntoView({ behavior: 'smooth', block: 'end' });
}


// ── Confirmation modal ────────────────────────────────────────────────────────
const LEVEL_CONFIG = {
  RESTRICTED: { icon: '🔴', title: '⚠️ DANGEROUS ACTION', badge: 'badge-danger',  btnClass: 'btn-allow-danger' },
  CONFIRM:    { icon: '🟡', title: '⚠️ AERIS CONFIRMATION', badge: 'badge-warning', btnClass: 'btn-allow' },
  SAFE:       { icon: '🟢', title: 'AERIS ACTION',          badge: 'badge-safe',    btnClass: 'btn-allow' },
};

function ACTION_LABEL(type) {
  return type.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase());
}

function showConfirmDialog(pending) {
  activePendingId = pending.id;
  const cfg = LEVEL_CONFIG[pending.level] || LEVEL_CONFIG.CONFIRM;

  confirmIcon.textContent  = cfg.icon;
  confirmTitle.textContent = cfg.title;
  cdAction.textContent     = ACTION_LABEL(pending.action_type);
  cdTarget.textContent     = pending.target;
  cdReason.textContent     = pending.reason;

  cdLevel.textContent  = pending.level;
  cdLevel.className    = `confirm-badge ${cfg.badge}`;
  dialog.className     = `confirm-dialog dialog-${pending.level.toLowerCase()}`;

  // Swap button class for danger vs normal
  btnAllow.className = cfg.btnClass;

  overlay.classList.remove('hidden');
  btnDeny.focus();
}

function hideConfirmDialog() {
  overlay.classList.add('hidden');
  activePendingId = null;
}

async function resolveConfirmation(decision) {
  if (!activePendingId) return;
  const pendingId = activePendingId;
  const actionType = cdAction.textContent;
  const target = cdTarget.textContent;
  hideConfirmDialog();

  try {
    const res = await fetch('/api/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending_id: pendingId, decision }),
    });
    const data = await res.json();
    addSystemNote(data.message, decision === 'allow' ? 'note-ok' : 'note-cancel');
    
    // Inject the result silently into the history so the AI has context
    if (decision === 'allow' && data.output) {
      history.push({ 
        role: 'user', 
        content: `[System Note: The pending action (${actionType} on '${target}') was APPROVED and executed. Output: ${data.output}]` 
      });
    } else if (decision === 'deny') {
      history.push({
        role: 'user',
        content: `[System Note: The pending action (${actionType} on '${target}') was DENIED by the user.]`
      });
    }
    
  } catch {
    addSystemNote('Could not reach AERIS to resolve the action.', 'note-error');
  }
}

btnAllow.addEventListener('click', () => resolveConfirmation('allow'));
btnDeny.addEventListener('click',  () => resolveConfirmation('deny'));

// Close on overlay background click
overlay.addEventListener('click', e => { if (e.target === overlay) resolveConfirmation('deny'); });

// ESC key cancels
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !overlay.classList.contains('hidden')) resolveConfirmation('deny'); });


// ── STOP AERIS ────────────────────────────────────────────────────────────────
stopBtn.addEventListener('click', async () => {
  hideConfirmDialog();
  try {
    const res = await fetch('/api/cancel', { method: 'POST' });
    const data = await res.json();
    addSystemNote(data.message, 'note-stop');
  } catch {
    addSystemNote('Could not reach AERIS to stop actions.', 'note-error');
  }
});


// ── Send message ──────────────────────────────────────────────────────────────
async function sendMessage(message) {
  sendButton.disabled = true;
  addMessage('user', message);
  input.value = '';

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'AERIS could not respond.');

    history.push({ role: 'user', content: message }, { role: 'assistant', content: data.reply });
    modeLabel.textContent = `${data.mode.toUpperCase()} MODE`;
    addMessage('assistant', data.reply);

    // Show confirmation dialog if the response triggered a pending action
    if (data.pending_action) {
      showConfirmDialog(data.pending_action);
    }
  } catch (error) {
    addMessage('assistant', `Connection issue: ${error.message}`);
  } finally {
    sendButton.disabled = false;
    input.focus();
  }
}

form.addEventListener('submit', e => {
  e.preventDefault();
  const message = input.value.trim();
  if (message) sendMessage(message);
});

input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
});


// ── Activity tab ──────────────────────────────────────────────────────────────
const DECISION_CLASSES = {
  auto_allowed: 'act-safe',
  allowed:      'act-allowed',
  denied:       'act-denied',
  blocked:      'act-blocked',
  pending:      'act-pending',
  cancelled:    'act-cancelled',
};

function formatTs(iso) {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch { return iso; }
}

function renderActivity(entries) {
  if (!entries.length) {
    activityList.innerHTML = '<p class="activity-empty">No activity recorded yet.</p>';
    return;
  }
  activityList.innerHTML = entries.map(e => `
    <div class="activity-row ${DECISION_CLASSES[e.decision] || ''}">
      <span class="act-icon">${e.level_icon || '⚪'}</span>
      <span class="act-time">${formatTs(e.ts)}</span>
      <span class="act-action">${ACTION_LABEL(e.action)}</span>
      <span class="act-target mono">${e.target}</span>
      <span class="act-decision">${e.decision_label || e.decision}</span>
    </div>`).join('');
}

async function loadActivity() {
  activityList.innerHTML = '<p class="activity-empty">Loading…</p>';
  try {
    const res = await fetch('/api/activity?limit=50');
    const data = await res.json();
    renderActivity(data);
  } catch {
    activityList.innerHTML = '<p class="activity-empty">Could not load activity log.</p>';
  }
}

refreshBtn.addEventListener('click', loadActivity);
