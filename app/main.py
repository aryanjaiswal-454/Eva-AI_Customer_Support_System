"""FastAPI API: real cloud services, durable conversation, isolated Pinecone memory."""
import logging
import secrets
import threading
import uuid
from pathlib import Path

import rius
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from langgraph.checkpoint.postgres import PostgresSaver
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.agents.workflow import build
from app.constants import REFUSAL, SUPPORT_MEMORY_KEYS
from app.config import settings
from app.db import (init, close_pool, connect, message, event, policies, history, save_fact, facts,
                    get_pending_refund_requests, get_pending_refund_requests_for_order,
                    get_refund_request, decide_refund_request)
from app.services.facts import extract_facts
from app.services.guardrails import validate
from app.services.memory import seed_policies, upsert_fact

BASE = Path(__file__).parent
app = FastAPI(title='Eva AI Customer Support')
app.mount('/static', StaticFiles(directory=BASE/'static'), name='static')
templates = Jinja2Templates(directory=BASE/'templates')
workflow = None
_checkpoint_context = None

# Stops two approvals running at once. Works for a single server process only.
_approval_lock = threading.Lock()
_basic_auth = HTTPBasic(auto_error=False)


def require_reviewer(credentials: HTTPBasicCredentials | None = Depends(_basic_auth)):
    """Require reviewer Basic credentials without triggering a browser login dialog."""
    key = settings.admin_api_key
    valid = (credentials is not None
             and bool(key)
             and credentials.username == 'reviewer'
             and secrets.compare_digest(credentials.password.encode(), key.encode()))
    if not valid:
        raise HTTPException(401, 'Reviewer login required')


reviewer_only = [Depends(require_reviewer)]


@app.on_event('startup')
def startup():
    global workflow, _checkpoint_context
    if not settings.database_url:
        raise RuntimeError('DATABASE_URL is required')
    init()
    if settings.rius_api_key:
        rius.init(api_key=settings.rius_api_key, service_name=settings.rius_service_name,
                  capture_content=settings.rius_capture_content)
    _checkpoint_context = PostgresSaver.from_conn_string(settings.database_url)
    checkpointer = _checkpoint_context.__enter__()
    checkpointer.setup()
    workflow = build(checkpointer)
    # Fail startup loudly if Pinecone/Bedrock ingestion cannot initialize.
    result = seed_policies(policies())
    event('system', 'knowledge_seeded', result)


@app.on_event('shutdown')
def shutdown():
    if _checkpoint_context is not None:
        _checkpoint_context.__exit__(None, None, None)
    close_pool()


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    thread_id: str | None = None


class ApprovalRequest(BaseModel):
    request_id: str | None = None
    thread_id: str | None = None
    approved: bool


def view(thread_id):
    state = workflow.get_state({'configurable': {'thread_id': thread_id}})
    if state.interrupts:
        approval = state.interrupts[0].value
        return {
            'thread_id': thread_id,
            'status': 'approval_required',
            'approval': approval,
            'answer': (f"Your refund request for {approval['order_id']} has been submitted. "
                       'A reviewer will review it; it has not been approved yet. '
                       'Start a new case to keep chatting while you wait.'),
        }
    return {'thread_id': thread_id, 'status': 'completed',
            'answer': state.values.get('answer', 'No response available.')}


@app.get('/')
def home(request: Request):
    return templates.TemplateResponse(request, 'index.html', {})


@app.post('/api/chat')
@rius.observe
def chat(req: ChatRequest):
    thread = req.thread_id or str(uuid.uuid4())
    if req.thread_id:
        old = workflow.get_state({'configurable': {'thread_id': thread}})
        if old.interrupts:
            raise HTTPException(409, 'Resolve pending human approval before sending another message.')
    try:
        validate(req.question)
    except ValueError as e:
        event(thread, 'guardrail_blocked', {'reason': str(e)})
        return {'thread_id': thread, 'status': 'completed', 'answer': REFUSAL}
    try:
        # Explicit facts are persisted in Postgres and Pinecone. Do not swallow vector errors.
        for key, value in extract_facts(req.question).items():
            upsert_fact(thread, key, value)
            save_fact(thread, key, value)
        message(thread, 'user', req.question)
        workflow.invoke({'question': req.question, 'thread_id': thread},
                        config={'configurable': {'thread_id': thread}})
        result = view(thread)
        if result['status'] in ('completed', 'approval_required'):
            message(thread, 'assistant', result['answer'])
        return result
    except Exception as e:
        logging.getLogger(__name__).exception('Chat workflow failed')
        event(thread, 'error', {'error_type': type(e).__name__, 'message': str(e)[:300]})
        raise HTTPException(500, 'Workflow failed; inspect server logs and /api/events/{thread_id}.')


@app.post('/api/approve', dependencies=reviewer_only)
@rius.observe
def approve(req: ApprovalRequest):
    if not req.request_id and not req.thread_id:
        raise HTTPException(400, 'A refund request ID is required')
    with _approval_lock:
        selected = get_refund_request(request_id=req.request_id, thread_id=req.thread_id)
        if not selected or selected['decision'] != 'pending':
            raise HTTPException(409, 'This refund request is no longer pending')
        pending_requests = get_pending_refund_requests_for_order(selected['order_id'])
        if not pending_requests:
            raise HTTPException(409, 'No pending requests remain for this order')

        resolved_threads = []
        answer = ''
        try:
            # Old duplicate submissions for one order are shown as a single queue
            # card. Resolve every paused case behind that card together.
            for pending_request in pending_requests:
                thread_id = pending_request['thread_id']
                config = {'configurable': {'thread_id': thread_id}}
                state = workflow.get_state(config)
                if state.interrupts:
                    workflow.invoke(Command(resume={'approved': req.approved}), config=config)
                    result = view(thread_id)
                    if result['status'] == 'completed':
                        message(thread_id, 'assistant', result['answer'])
                        if thread_id == selected['thread_id'] or not answer:
                            answer = result['answer']
                else:
                    outcome = decide_refund_request(pending_request['id'], req.approved)
                    event(thread_id, 'approval_decision', {
                        'decision': outcome, 'order_id': selected['order_id'],
                    })
                    answer = answer or (
                        f"Refund request for {selected['order_id']} was "
                        f"{'approved' if req.approved else 'rejected'}."
                    )
                    message(thread_id, 'assistant', answer)
                resolved_threads.append(thread_id)
        except Exception:
            logging.getLogger(__name__).exception('Approval workflow failed')
            raise HTTPException(500, 'Approval failed; inspect server logs.')
    return {
        'thread_id': selected['thread_id'],
        'status': 'completed',
        'answer': answer or f"Refund request for {selected['order_id']} was resolved.",
        'resolved_threads': resolved_threads,
    }


@app.get('/api/events/{thread_id}', dependencies=reviewer_only)
def events(thread_id: str):
    with connect() as c:
        rows = c.execute('SELECT kind,detail,created_at FROM events WHERE thread_id=%s ORDER BY created_at',
                         (thread_id,)).fetchall()
    return [{'kind': r['kind'], 'detail': r['detail'], 'created_at': r['created_at'].isoformat()}
            for r in rows]


@app.get('/api/health')
def health():
    return {'ok': workflow is not None, 'index': settings.pinecone_index,
            'semantic_memory_namespace': 'customer-memory'}


@app.get('/api/knowledge')
def knowledge():
    return {'documents': [{'id': d['id'], 'title': d['title']} for d in policies()], 'source': 'pinecone'}


@app.get('/api/orders', dependencies=reviewer_only)
def orders():
    with connect() as c:
        rows = c.execute('SELECT id,status,amount,refunded FROM orders ORDER BY id').fetchall()
    return {'orders': [dict(r, amount=float(r['amount'])) for r in rows]}


# Reviewer-only until customer authentication and thread ownership checks exist.
@app.get('/api/history/{thread_id}', dependencies=reviewer_only)
def conversation_history(thread_id: str):
    return history(thread_id)


@app.get('/api/memory/{thread_id}', dependencies=reviewer_only)
def memory_info(thread_id: str):
    support_facts = {key: value for key, value in facts(thread_id).items() if key in SUPPORT_MEMORY_KEYS}
    return {'thread_id': thread_id, 'facts': support_facts,
            'namespace': 'customer-memory', 'index': settings.pinecone_index}


@app.get('/api/refund-requests/{thread_id}', dependencies=reviewer_only)
def refund_requests(thread_id: str):
    with connect() as c:
        rows = c.execute('SELECT id,order_id,decision,amount,created_at,decided_at FROM refund_requests '
                         'WHERE thread_id=%s ORDER BY created_at DESC', (thread_id,)).fetchall()
    return [{'id': str(r['id']), 'order_id': r['order_id'], 'decision': r['decision'],
             'amount': float(r['amount']), 'created_at': r['created_at'].isoformat(),
             'decided_at': r['decided_at'].isoformat() if r['decided_at'] else None} for r in rows]


@app.get('/api/refund-requests', dependencies=reviewer_only)
def pending_refund_queue():
    rows = get_pending_refund_requests()
    return [{'id': str(r['id']), 'thread_id': r['thread_id'], 'order_id': r['order_id'],
             'order_status': r['order_status'], 'amount': float(r['amount']),
             'created_at': r['created_at'].isoformat(),
             'request_count': int(r['request_count'])} for r in rows]
