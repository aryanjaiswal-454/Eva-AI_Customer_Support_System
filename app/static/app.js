const $ = (selector) => document.querySelector(selector);
const chat = $('#chat'), events = $('#events'), approval = $('#approval');
const input = $('#question'), send = $('#send'), yes = $('#yes'), no = $('#no'), newCase = $('#new');
const reviewerForm = $('#reviewer-login'), reviewerInput = $('#reviewer-key');
const reviewerStatus = $('#reviewer-status');

let thread = null;
let busy = false;
let pending = false; // waiting for a reviewer decision
let reviewerKey = '';

function updateControls() {
  input.disabled = send.disabled = busy || pending;
  yes.disabled = no.disabled = busy || !reviewerKey;
  newCase.disabled = busy;
}

function bubble(text, cls) {
  const div = document.createElement('div');
  div.className = 'bubble ' + cls;
  div.textContent = text;
  chat.append(div);
  chat.scrollTop = chat.scrollHeight;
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
      reviewerStatus.textContent = 'Reviewer key was rejected. Enter it again.';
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
      reviewerStatus.textContent = 'Reviewer key was rejected. Enter it again.';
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
  approval.classList.toggle('hidden', !pending);
  if (pending) {
    const a = result.approval;
    $('#approvalText').textContent =
      `Order ${a.order_id} · $${Number(a.amount).toFixed(2)} · ${a.reason}`;
    bubble('A human reviewer must approve this refund.', 'ai');
  } else {
    bubble(result.answer, 'ai');
  }
}

// Runs one request at a time and shows a waiting message.
async function run(request) {
  if (busy) return;
  busy = true;
  updateControls();
  const typing = bubble('Working on it…', 'ai');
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

const decide = (approved) => run(() => post('/api/approve', { thread_id: thread, approved }, true));
yes.onclick = () => decide(true);
no.onclick = () => decide(false);

reviewerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  reviewerKey = reviewerInput.value;
  reviewerInput.value = '';
  if (!reviewerKey) {
    reviewerStatus.textContent = 'Enter the reviewer access key to enable approvals and traces.';
    updateControls();
    return;
  }
  try {
    const response = await fetch('/api/orders', { headers: reviewerHeaders() });
    if (!response.ok) throw new Error('Reviewer key was rejected.');
    reviewerStatus.textContent = 'Reviewer access connected for this page session.';
  } catch (err) {
    reviewerKey = '';
    reviewerStatus.textContent = err.message || 'Could not verify reviewer access.';
  }
  updateControls();
  await refresh();
});

newCase.onclick = () => {
  thread = null;
  pending = false;
  approval.classList.add('hidden');
  chat.replaceChildren();
  events.textContent = 'Agent events will appear here.';
  bubble('New case started. Enter an order number.', 'ai');
  updateControls();
  input.focus();
};
