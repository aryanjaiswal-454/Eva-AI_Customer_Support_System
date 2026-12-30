const $ = (selector) => document.querySelector(selector);
const chat = $('#chat'), events = $('#events'), approval = $('#approval');
const approvalAccessNote = $('#approval-access-note');
const input = $('#question'), send = $('#send'), yes = $('#yes'), no = $('#no'), newCase = $('#new');
const reviewerForm = $('#reviewer-login'), reviewerInput = $('#reviewer-key');
const reviewerLed = $('#reviewer-led'), reviewerStatusText = $('#reviewer-status-text');

let thread = null;
let busy = false;
let pending = false; // waiting for a reviewer decision
let pendingApproval = null;
let reviewerKey = '';
const SESSION_KEY = 'eva-support-session';

function saveSession() {
  const messages = [...chat.querySelectorAll('.bubble[data-persist="true"]')].map((el) => ({
    text: el.textContent,
    role: el.classList.contains('user') ? 'user' : 'ai',
  }));
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ thread, messages, pendingApproval }));
  } catch (err) {
    console.warn('Could not save the chat session', err);
  }
}

function restoreSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (!saved || !Array.isArray(saved.messages)) return;
    thread = typeof saved.thread === 'string' ? saved.thread : null;
    chat.replaceChildren();
    saved.messages.forEach((message) => bubble(message.text, message.role, false));
    if (saved.pendingApproval && typeof saved.pendingApproval === 'object') {
      pendingApproval = saved.pendingApproval;
      pending = true;
      $('#approvalText').textContent =
        `Order ${pendingApproval.order_id} · $${Number(pendingApproval.amount).toFixed(2)} · ${pendingApproval.reason}`;
      approval.classList.remove('hidden');
    }
  } catch (err) {
    console.warn('Could not restore the chat session', err);
    sessionStorage.removeItem(SESSION_KEY);
  }
}

function setReviewerStatus(connected, text) {
  reviewerLed.dataset.state = connected ? 'connected' : 'disconnected';
  reviewerLed.setAttribute('aria-label', connected ? 'Connected' : 'Disconnected');
  reviewerStatusText.textContent = text;
}

function updateControls() {
  input.disabled = send.disabled = busy || pending;
  yes.disabled = no.disabled = busy;
  newCase.disabled = busy;
}

function bubble(text, cls, persist = true) {
  const div = document.createElement('div');
  div.className = 'bubble ' + cls;
  div.dataset.persist = String(persist);
  div.textContent = text;
  chat.append(div);
  chat.scrollTop = chat.scrollHeight;
  if (persist) saveSession();
  return div;
}

function reviewerHeaders() {
  return reviewerKey ? { Authorization: 'Basic ' + btoa('reviewer:' + reviewerKey) } : {};
}

async function post(url, data, reviewer = false) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(reviewer ? reviewerHeaders() : {}) },
    body: JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (reviewer && res.status === 401) {
      reviewerKey = '';
      setReviewerStatus(false, 'Reviewer key was rejected. Enter it again.');
      updateControls();
    }
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Request failed');
  }
  return body;
}

async function refresh() {
  const current = thread;
  if (!current) return;
  if (!reviewerKey) {
    events.textContent = 'Connect reviewer access to load the agent trace.';
    return;
  }
  try {
    const res = await fetch('/api/events/' + encodeURIComponent(current), {
      headers: reviewerHeaders(),
    });
    if (res.status === 401 && reviewerKey) {
      reviewerKey = '';
      setReviewerStatus(false, 'Reviewer key was rejected. Enter it again.');
      updateControls();
      return;
    }
    if (!res.ok) return;
    const rows = await res.json();
    if (current !== thread) return; // a new case was started meanwhile
    events.replaceChildren(...rows.map((row) => {
      const div = document.createElement('div');
      div.className = 'event';
      const title = document.createElement('b');
      title.textContent = row.kind.replaceAll('_', ' ');
      const detail = document.createElement('small');
      detail.textContent = typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail);
      div.append(title, detail);
      return div;
    }));
    events.scrollTop = events.scrollHeight;
  } catch (err) {
    console.warn('Could not load the trace', err);
  }
}

function render(result) {
  thread = result.thread_id;
  pending = result.status === 'approval_required';
  pendingApproval = pending ? result.approval : null;
  approval.classList.toggle('hidden', !pending);
  if (pending) {
    approvalAccessNote.textContent = '';
    approvalAccessNote.classList.add('hidden');
    const a = result.approval;
    $('#approvalText').textContent =
      `Order ${a.order_id} · $${Number(a.amount).toFixed(2)} · ${a.reason}`;
    bubble('A human reviewer must approve this refund.', 'ai');
  } else {
    bubble(result.answer, 'ai');
  }
  saveSession();
}

// Runs one request at a time and shows a waiting message.
async function run(request) {
  if (busy) return;
  busy = true;
  updateControls();
  const typing = bubble('Working...', 'ai', false);
  try {
    const result = await request();
    typing.remove();
    render(result);
  } catch (err) {
    typing.remove();
    bubble('Error: ' + err.message, 'ai');
  } finally {
    busy = false;
    updateControls();
    if (!pending) input.focus();
    refresh();
  }
}

$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  const question = input.value.trim();
  if (!question || busy || pending) return;
  input.value = '';
  bubble(question, 'user');
  run(() => post('/api/chat', { question, thread_id: thread }));
});

const decide = (approved) => {
  if (!reviewerKey) {
    approvalAccessNote.textContent =
      'Reviewer access key required. Enter ADMIN_API_KEY and connect reviewer before approving or rejecting this refund.';
    approvalAccessNote.classList.remove('hidden');
    setReviewerStatus(false, 'Enter the reviewer access key to decide this request.');
    reviewerInput.focus();
    return;
  }
  approvalAccessNote.textContent = '';
  approvalAccessNote.classList.add('hidden');
  return run(() => post('/api/approve', { thread_id: thread, approved }, true));
};
yes.onclick = () => decide(true);
no.onclick = () => decide(false);

reviewerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  reviewerKey = reviewerInput.value;
  reviewerInput.value = '';
  if (!reviewerKey) {
    setReviewerStatus(false, 'Enter the reviewer access key to enable approvals and traces.');
    updateControls();
    return;
  }
  try {
    const response = await fetch('/api/orders', { headers: reviewerHeaders() });
    if (!response.ok) throw new Error('Reviewer key was rejected.');
    setReviewerStatus(true, 'Reviewer access connected for this page session.');
    approvalAccessNote.textContent = '';
    approvalAccessNote.classList.add('hidden');
  } catch (err) {
    reviewerKey = '';
    setReviewerStatus(false, err.message || 'Could not verify reviewer access.');
  }
  updateControls();
  await refresh();
});

newCase.onclick = () => {
  thread = null;
  pending = false;
  pendingApproval = null;
  sessionStorage.removeItem(SESSION_KEY);
  approval.classList.add('hidden');
  chat.replaceChildren();
  events.textContent = 'Agent events will appear here.';
  bubble('New case started. Enter an order number.', 'ai');
  updateControls();
  input.focus();
};

restoreSession();
updateControls();
