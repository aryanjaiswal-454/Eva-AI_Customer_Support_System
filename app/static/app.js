const $ = (selector) => document.querySelector(selector);
const chat = $('#chat'), events = $('#events'), approval = $('#approval');
const input = $('#question'), send = $('#send'), yes = $('#yes'), no = $('#no'), newCase = $('#new');

let thread = null;
let busy = false;
let pending = false; // waiting for a reviewer decision

function updateControls() {
  input.disabled = send.disabled = busy || pending;
  yes.disabled = no.disabled = newCase.disabled = busy;
}

function bubble(text, cls) {
  const div = document.createElement('div');
  div.className = 'bubble ' + cls;
  div.textContent = text;
  chat.append(div);
  chat.scrollTop = chat.scrollHeight;
  return div;
}

async function post(url, data) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Request failed');
  }
  return body;
}

async function refresh() {
  const current = thread;
  if (!current) return;
  try {
    const res = await fetch('/api/events/' + encodeURIComponent(current));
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

const decide = (approved) => run(() => post('/api/approve', { thread_id: thread, approved }));
yes.onclick = () => decide(true);
no.onclick = () => decide(false);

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