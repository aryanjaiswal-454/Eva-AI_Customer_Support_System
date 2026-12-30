"""PostgreSQL is the transactional source of truth; seed data is idempotent."""
import json, uuid
from pathlib import Path
from psycopg_pool import ConnectionPool
from psycopg.rows import dict_row
from app.config import settings


DATA=Path(__file__).resolve().parents[1]/'data'
_pool: ConnectionPool | None = None


def open_pool():
    global _pool
    if not settings.database_url:
        raise RuntimeError('DATABASE_URL is required')
    if _pool is None:
        _pool = ConnectionPool(
            conninfo=settings.database_url,
            min_size=1,
            max_size=10,
            kwargs={'row_factory': dict_row},
            open=True,
        )
        _pool.wait(timeout=10)


def close_pool():
    global _pool
    pool, _pool = _pool, None
    if pool is not None:
        pool.close()


def connect():
    if _pool is None:
        open_pool()
    return _pool.connection()


def init():
    with connect() as c:
        c.execute('CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,customer TEXT,status TEXT,amount NUMERIC(12,2),delivered BOOLEAN DEFAULT FALSE,refunded BOOLEAN DEFAULT FALSE)')
        c.execute('CREATE TABLE IF NOT EXISTS events(id UUID PRIMARY KEY,thread_id TEXT,kind TEXT,detail JSONB,created_at TIMESTAMPTZ DEFAULT now())')
        c.execute('CREATE TABLE IF NOT EXISTS messages(id UUID PRIMARY KEY,thread_id TEXT,role TEXT,content TEXT,created_at TIMESTAMPTZ DEFAULT now())')
        c.execute('CREATE TABLE IF NOT EXISTS refund_requests(id UUID PRIMARY KEY,thread_id TEXT NOT NULL,order_id TEXT NOT NULL,decision TEXT NOT NULL,amount NUMERIC(12,2) NOT NULL,created_at TIMESTAMPTZ DEFAULT now(),decided_at TIMESTAMPTZ)')
        c.execute('CREATE TABLE IF NOT EXISTS memory_facts(thread_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(thread_id,key))')
        c.execute('CREATE TABLE IF NOT EXISTS knowledge_documents(id TEXT PRIMARY KEY,title TEXT,body TEXT,created_at TIMESTAMPTZ DEFAULT now())')
        for o in json.loads((DATA/'orders.json').read_text()):
            c.execute('INSERT INTO orders(id,customer,status,amount,delivered,refunded) VALUES(%s,%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING',(o['id'],o['customer'],o['status'],o['amount'],o['delivered'],o['refunded']))
        for d in json.loads((DATA/'policies.json').read_text()):
            c.execute('INSERT INTO knowledge_documents(id,title,body) VALUES(%s,%s,%s) ON CONFLICT (id) DO NOTHING',(d['id'],d['title'],d['text']))


def event(thread,kind,detail):
    with connect() as c:c.execute('INSERT INTO events(id,thread_id,kind,detail) VALUES(%s,%s,%s,%s::jsonb)',(uuid.uuid4(),thread,kind,json.dumps(detail,default=str)))


def message(thread,role,content):
    with connect() as c:c.execute('INSERT INTO messages(id,thread_id,role,content) VALUES(%s,%s,%s,%s)',(uuid.uuid4(),thread,role,content))


def history(thread,limit=12):
    with connect() as c:return list(reversed(c.execute('SELECT role,content FROM messages WHERE thread_id=%s ORDER BY created_at DESC,id DESC LIMIT %s',(thread,limit)).fetchall()))


def policies():
    with connect() as c:return c.execute('SELECT id,title,body FROM knowledge_documents ORDER BY id').fetchall()


def get_order(order_id):
    with connect() as c:
        row=c.execute('SELECT * FROM orders WHERE id=%s',(order_id,)).fetchone()
        if row:row['amount']=float(row['amount'])
        return row

    
def refund(order_id):
    with connect() as c:return bool(c.execute("UPDATE orders SET refunded=TRUE,status='Refund approved' WHERE id=%s AND refunded=FALSE RETURNING id",(order_id,)).fetchone())



def save_fact(thread_id, key, value):
    with connect() as c:
        c.execute('INSERT INTO memory_facts(thread_id,key,value) VALUES(%s,%s,%s) ON CONFLICT(thread_id,key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()', (thread_id,key,value))


def facts(thread_id):
    with connect() as c:
        return {r['key']: r['value'] for r in c.execute('SELECT key,value FROM memory_facts WHERE thread_id=%s',(thread_id,)).fetchall()}


def record_refund_request(thread_id, order_id, amount):
    with connect() as c:
        # Serialize pending-request creation by order so separate chat threads
        # cannot create duplicate reviewer work for the same order.
        order = c.execute('SELECT id FROM orders WHERE id=%s FOR UPDATE', (order_id,)).fetchone()
        if not order: raise ValueError('Order not found')
        existing=c.execute("SELECT id FROM refund_requests WHERE thread_id=%s AND order_id=%s AND decision='pending' ORDER BY created_at LIMIT 1",(thread_id,order_id)).fetchone()
        if existing: return {'id': str(existing['id']), 'thread_id': thread_id}
        existing=c.execute("SELECT id,thread_id FROM refund_requests WHERE order_id=%s AND decision='pending' ORDER BY created_at LIMIT 1",(order_id,)).fetchone()
        if existing: return {'id': str(existing['id']), 'thread_id': existing['thread_id']}
        rid=uuid.uuid4()
        c.execute('INSERT INTO refund_requests(id,thread_id,order_id,decision,amount) VALUES(%s,%s,%s,%s,%s)',(rid,thread_id,order_id,'pending',amount))
        return {'id': str(rid), 'thread_id': thread_id}


def decide_refund_request(request_id, approved):
    # Lock the request row and order row in one transaction. No duplicate approval.
    with connect() as c:
        req=c.execute('SELECT * FROM refund_requests WHERE id=%s FOR UPDATE',(request_id,)).fetchone()
        if not req: raise ValueError('Unknown refund request')
        if req['decision']!='pending': return req['decision']
        order=c.execute('SELECT * FROM orders WHERE id=%s FOR UPDATE',(req['order_id'],)).fetchone()
        if not order: raise ValueError('Order not found')
        if approved and order['refunded']: outcome='already_refunded'
        elif approved and order['delivered']: outcome='needs_return_review'
        elif approved:
            c.execute("UPDATE orders SET refunded=TRUE,status='Refund approved' WHERE id=%s",(req['order_id'],))
            outcome='approved'
        else: outcome='rejected'
        c.execute('UPDATE refund_requests SET decision=%s,decided_at=now() WHERE id=%s',(outcome,request_id))
        return outcome


def get_pending_refund_requests():
    with connect() as c:
        return list(c.execute(
            "SELECT id,thread_id,order_id,amount,created_at,order_status,request_count "
            "FROM (SELECT r.id,r.thread_id,r.order_id,r.amount,r.created_at,"
            "o.status AS order_status,ROW_NUMBER() OVER (PARTITION BY r.order_id ORDER BY r.created_at,r.id) AS row_num,"
            "COUNT(*) OVER (PARTITION BY r.order_id) AS request_count "
            "FROM refund_requests r LEFT JOIN orders o ON o.id=r.order_id "
            "WHERE r.decision='pending') grouped "
            "WHERE row_num=1 ORDER BY created_at ASC,id ASC"
        ).fetchall())


def get_pending_refund_requests_for_order(order_id):
    with connect() as c:
        return list(c.execute(
            "SELECT id,thread_id,order_id FROM refund_requests "
            "WHERE order_id=%s AND decision='pending' ORDER BY created_at ASC,id ASC",
            (order_id,),
        ).fetchall())

def get_refund_request(request_id=None, thread_id=None):
    with connect() as c:
        if request_id:
            return c.execute(
                'SELECT id,thread_id,order_id,decision FROM refund_requests WHERE id=%s',
                (request_id,),
            ).fetchone()
        if thread_id:
            return c.execute(
                "SELECT id,thread_id,order_id,decision FROM refund_requests "
                "WHERE thread_id=%s AND decision='pending' ORDER BY created_at LIMIT 1",
                (thread_id,),
            ).fetchone()
        return None
