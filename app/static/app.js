const $ = (selector) => document.querySelector(selector);
const chat = $('#chat'), events = $('#events');
const input = $('#question'), send = $('#send'), newCase = $('#new');
const pendingChatNote = $('#pending-chat-note');
const reviewerForm = $('#reviewer-login'), reviewerInput = $('#reviewer-key');
const reviewerConsole = $('#reviewer-console'), reviewerNotice = $('#reviewer-notice');
const reviewerLed = $('#reviewer-led'), reviewerStatusText = $('#reviewer-status-text');
const refundQueue = $('#refund-queue'), refundQueueStatus = $('#refund-queue-status');
const refreshRefunds = $('#refresh-refunds'), reviewerDisconnect = $('#reviewer-disconnect');
const requestsTab = $('#reviewer-requests-tab'), traceTab = $('#reviewer-trace-tab');
const requestsPanel = $('#refund-queue-panel'), tracePanel = $('#trace-panel');

let thread = null;
let busy = false;
let reviewerBusy = false;
let pending = false;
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
    pendingApproval = saved.pendingApproval && typeof saved.pendingApproval === 'object'
      ? saved.pendingApproval : null;
    pending = Boolean(pendingApproval);
    chat.replaceChildren();
    saved.messages.forEach((message) => bubble(message.text, message.role, false));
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
  newCase.disabled = busy;
  pendingChatNote.textContent = pending
    ? 'Refund request sent for review. Start a new case to keep chatting.' : '';
  pendingChatNote.classList.toggle('hidden', !pending);
  refreshRefunds.disabled = reviewerBusy;
  refundQueue.querySelectorAll('button').forEach((button) => {
    button.disabled = reviewerBusy;
  });
}

function showReviewerView(view) {
  const showRequests = view === 'requests';
  requestsTab.classList.toggle('active', showRequests);
  traceTab.classList.toggle('active', !showRequests);
  requestsTab.setAttribute('aria-selected', String(showRequests));
  traceTab.setAttribute('aria-selected', String(!showRequests));
  requestsTab.tabIndex = showRequests ? 0 : -1;
  traceTab.tabIndex = showRequests ? -1 : 0;
  requestsPanel.hidden = !showRequests;
  tracePanel.hidden = showRequests;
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

function disconnectReviewer(text = 'Reviewer access is not connected.') {
  reviewerKey = '';
  reviewerConsole.classList.add('hidden');
  reviewerNotice.textContent = '';
  refundQueue.replaceChildren();
  refundQueueStatus.textContent = 'Connect reviewer access to load pending requests.';
  setReviewerStatus(false, text);
  updateControls();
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
      disconnectReviewer('Reviewer key was rejected. Enter it again.');
    }
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Request failed');
  }
  return body;
}

async function loadEvents(threadId = thread) {
  if (!reviewerKey) return;
  if (!threadId) {
    events.textContent = 'Start a customer case to view its agent trace.';
    return;
  }
  try {
    const res = await fetch('/api/events/' + encodeURIComponent(threadId), {
      headers: reviewerHeaders(),
    });
    if (res.status === 401) {
      disconnectReviewer('Reviewer key was rejected. Enter it again.');
      return;
    }
    if (!res.ok) return;
    const rows = await res.json();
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

function renderRefundQueue(requests) {
  refundQueue.replaceChildren();
  if (!requests.length) {
    refundQueueStatus.textContent = 'No refund requests are awaiting review.';
    return;
  }

  const totalRequests = requests.reduce((total, request) => total + Number(request.request_count || 1), 0);
  refundQueueStatus.textContent = `${requests.length} order${requests.length === 1 ? '' : 's'} awaiting review (${totalRequests} request${totalRequests === 1 ? '' : 's'}).`;
  for (const request of requests) {
    const card = document.createElement('article');
    card.className = 'refund-card';

    const title = document.createElement('h4');
    title.textContent = `Refund request | ${request.order_id}`;
    const details = document.createElement('p');
    const requestedAt = request.created_at ? new Date(request.created_at).toLocaleString() : 'Unknown';
    details.textContent = `Order status: ${request.order_status || 'Unknown'} | Amount: $${Number(request.amount).toFixed(2)} | Requested: ${requestedAt}`;
    const caseId = document.createElement('small');
    const groupedCount = Number(request.request_count || 1);
    caseId.textContent = groupedCount > 1
      ? `${groupedCount} requests grouped | Case ${request.thread_id}`
      : `Case ${request.thread_id}`;

    const actions = document.createElement('div');
    actions.className = 'refund-actions';
    const approveButton = document.createElement('button');
    approveButton.type = 'button';
    approveButton.textContent = 'Approve';
    const rejectButton = document.createElement('button');
    rejectButton.type = 'button';
    rejectButton.className = 'secondary';
    rejectButton.textContent = 'Reject';
    approveButton.addEventListener('click', () => reviewRefund(request, true));
    rejectButton.addEventListener('click', () => reviewRefund(request, false));
    actions.append(approveButton, rejectButton);
    card.append(title, details, caseId, actions);
    card.title = 'Select this request to load its execution trace';
    card.addEventListener('click', (event) => {
      if (!event.target.closest('button')) {
        showReviewerView('trace');
        loadEvents(request.thread_id);
      }
    });
    refundQueue.append(card);
  }
  updateControls();
}

async function loadRefundQueue() {
  if (!reviewerKey) return;
  refundQueueStatus.textContent = 'Loading pending requests...';
  try {
    const res = await fetch('/api/refund-requests', { headers: reviewerHeaders() });
    if (res.status === 401) {
      disconnectReviewer('Reviewer key was rejected. Enter it again.');
      return;
    }
    if (!res.ok) throw new Error('Could not load pending refund requests.');
    renderRefundQueue(await res.json());
  } catch (err) {
    refundQueueStatus.textContent = err.message || 'Could not load pending refund requests.';
  }
}

async function reviewRefund(request, approved) {
  if (!reviewerKey || reviewerBusy) return;
  reviewerBusy = true;
  reviewerNotice.textContent = '';
  updateControls();
  try {
    const result = await post('/api/approve', {
      request_id: request.id,
      approved,
    }, true);
    reviewerNotice.textContent = result.answer || 'Refund request decision saved.';
    if ((result.resolved_threads || []).includes(thread) && pending) {
      pending = false;
      pendingApproval = null;
      bubble(result.answer || 'The refund request was resolved.', 'ai');
      saveSession();
    }
    await Promise.all([loadRefundQueue(), loadEvents(request.thread_id)]);
  } catch (err) {
    reviewerNotice.textContent = err.message || 'Could not resolve the refund request.';
  } finally {
    reviewerBusy = false;
    updateControls();
  }
}

function render(result) {
  thread = result.thread_id;
  pending = result.status === 'approval_required';
  pendingApproval = pending ? result.approval : null;
  bubble(result.answer, 'ai');
  saveSession();
  updateControls();
}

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
    if (reviewerKey) {
      loadEvents();
      loadRefundQueue();
    }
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

reviewerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  reviewerKey = reviewerInput.value;
  reviewerInput.value = '';
  reviewerConsole.classList.add('hidden');
  reviewerNotice.textContent = '';
  if (!reviewerKey) {
    disconnectReviewer('Enter the reviewer access key to open the reviewer console.');
    return;
  }
  try {
    const response = await fetch('/api/orders', { headers: reviewerHeaders() });
    if (!response.ok) throw new Error('Reviewer key was rejected.');
    setReviewerStatus(true, 'Reviewer access connected for this page session.');
    showReviewerView('requests');
    reviewerConsole.classList.remove('hidden');
    await Promise.all([loadRefundQueue(), loadEvents()]);
  } catch (err) {
    disconnectReviewer(err.message || 'Could not verify reviewer access.');
  }
  updateControls();
});

refreshRefunds.addEventListener('click', loadRefundQueue);
reviewerDisconnect.addEventListener('click', () => disconnectReviewer());
requestsTab.addEventListener('click', () => showReviewerView('requests'));
traceTab.addEventListener('click', () => showReviewerView('trace'));
for (const tab of [requestsTab, traceTab]) {
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? requestsTab
      : event.key === 'End' ? traceTab
        : tab === requestsTab ? traceTab : requestsTab;
    showReviewerView(next === requestsTab ? 'requests' : 'trace');
    next.focus();
  });
}

newCase.onclick = () => {
  thread = null;
  pending = false;
  pendingApproval = null;
  sessionStorage.removeItem(SESSION_KEY);
  chat.replaceChildren();
  events.textContent = 'Start a customer case to view its agent trace.';
  bubble('New case started. Enter an order number.', 'ai');
  updateControls();
  input.focus();
};

restoreSession();
updateControls();
