# Project Explanation

## Purpose and scope

This repository implements a focused customer-support demo for a fictional online store. A customer can ask about a seeded order, ask a question answered from seeded policies, ask about support details in the conversation, or request a refund. Eva interprets brief and informal support questions by likely meaning, while keeping factual answers tied to order or policy evidence. Brief greetings receive a short support-focused reply; unrelated requests receive a fixed refusal. Requests are routed through a LangGraph state machine. Refund decisions pause for a reviewer and are persisted. This is a workflow demonstration, not a complete commerce platform: records are synthetic, there is no payment provider, and there is no customer identity or order ownership system.

## How to describe the architecture

Eva is an **agentic workflow with LLM tool-calling routing and human approval**. The Bedrock supervisor makes one bounded tool-selection decision. LangGraph then follows fixed edges through specialized nodes; the supervisor does not inspect each tool result and plan another step. The order and approval nodes use deterministic application code. The policy and memory searches use embeddings for retrieval. General policy and support-memory answers use a generative LLM plus a second LLM call that checks whether the claims are supported by the supplied evidence. The refund-eligibility FAQ returns its matching retrieved policy passage directly. The verifier decides whether to pass a generated answer or return the fixed refusal, but it does not choose another workflow action. These nodes are named `*_agent` in the source, but they are not independent autonomous agents, so “multi-agent system” would overstate the design.

## High-level structure

```text
Browser (HTML, CSS, JavaScript)
        │ JSON over HTTP
        ▼
FastAPI (app/main.py)
   ├── input validation and NeMo input rail
   ├── reviewer-protected inspection and approval routes
   └── LangGraph workflow (app/agents/workflow.py)
       ├── PostgreSQL: orders, messages, events, facts, refund requests, checkpoints
       ├── Amazon Bedrock: chat completion and embeddings
       └── Pinecone: policy retrieval and thread-scoped semantic facts
```

## Files and responsibilities

### Application and configuration

- `app/main.py` creates the FastAPI app, serves the static interface, initializes database and services at startup, and exposes HTTP routes. It also starts Rius when an API key is configured. LangGraph checkpoints use the same PostgreSQL URL as the application data.
- `app/config.py` loads settings from environment variables and `.env`. Model names, AWS region, Pinecone settings, Rius settings, NeMo enablement, and reviewer API key are defined here. Pinecone index configuration accepts `PINECONE_INDEX` and `PINECONE_INDEX_NAME`.
- `app/db.py` owns PostgreSQL access and initialization. It creates tables, imports sample JSON data, and provides functions for messages, events, facts, policy source records, order reads, and refund request state transitions.

### Agent workflow

The `State` in `app/agents/workflow.py` carries the question, thread ID, detected intent, order, retrieved policy, decision, known facts, semantic memories, and answer.

1. **Supervisor** loads saved support facts and asks the configured Bedrock chat model to select one bounded action: look up an order, request human-reviewed refund processing, search policy, search support memory, greet, or refuse unsupported input. It validates any returned order ID, then searches Pinecone memory only when selected. It logs the chosen action.
2. **Router** sends order status and refund intents to `order_agent`, policy questions to `policy_agent`, and other requests directly to `answer_agent`.
3. **Order agent** reads the matching seeded order from PostgreSQL.
4. **Policy agent** embeds the question using Bedrock and retrieves up to four policy passages from the `company-policy` Pinecone namespace.
5. **Approval agent** is reached for a refund when an order exists. It avoids reprocessing an already-refunded order and routes delivered orders to a separate manual return review message. For an eligible undelivered sample order, it creates or reuses a pending request and calls LangGraph `interrupt`. PostgreSQL locks the order row while creating a request, so another case cannot create a second pending request for that order. A repeat request in a new case receives an already-pending response instead.
6. **Answer agent** uses Bedrock to phrase policy and support-memory answers from supplied evidence. Its prompt accepts natural, brief, or informal wording; a separate grounding check still rejects unsupported claims. General or unsupported requests receive a fixed refusal. Order status and refund results use deterministic text based on database state. The workflow records an answer event.

LangGraph's PostgreSQL checkpointer lets a pending workflow resume after the reviewer calls `/api/approve`. The queue shows one card per order. If older data already contains multiple pending cases for one order, a single reviewer decision resumes or resolves every pending case for that order. The API returns the resolved thread IDs and saves the final response in message history.

### Integrations

- `app/services/aws_client.py` constructs the Bedrock Runtime client from explicit AWS keys or the standard AWS credential chain. If only one of access key and secret key is configured, it raises an error.
- `app/services/llm.py` caches a `ChatBedrock` client and converts system/user prompts into a model response.
- `app/services/memory.py` creates or validates the configured 1024-dimensional Pinecone serverless index. Bedrock Titan embeddings power policy search and memory writes. Policy vectors use namespace `company-policy`; personal facts use `customer-memory`, with a Pinecone metadata filter on `thread_id`.
- `app/services/facts.py` extracts a small set of support-related user statements (name, notification preference, and order ID). It also detects support-memory questions. Extraction is deterministic and is not a general-purpose personal data parser.
- `app/services/guardrails.py` applies local regular-expression checks, then optionally invokes the NeMo input rail. The NeMo result is used as a block decision; generated NeMo replies are not returned as the support answer.
- `evals/cases.json` contains labeled examples for routing, answer grounding, prompt injection, and refund-review pauses. `evals/run_evals.py` runs live Bedrock cases and emits accuracy and refusal metrics; `evals/test_evaluations.py` checks offline safeguards and the approval pause without using cloud services.

### Frontend

- `app/templates/index.html` defines the customer chat, reviewer sign-in, and reviewer-only queue and trace sections.
- `app/static/app.js` displays customer refund-request confirmations, reveals the reviewer console only after key verification, and submits queue decisions to the approval API.
- `app/static/style.css` styles the responsive light-mode interface. The reviewer console shows the full-width request queue and execution trace on separate tabs, each with its own scroll area; the queue no longer expands the page as requests accumulate.

The browser includes a reviewer access key field. Once connected, it reveals the pending refund queue and trace tabs, sends HTTP Basic credentials with queue, event, and approval calls, and keeps the key in page memory until reload. Queue cards are grouped by order; selecting one opens its execution trace. The reviewer credential is shared rather than tied to individual staff identities.

## Data and persistence

`data/orders.json` has one hundred synthetic orders. At first startup each order is inserted only when its ID is absent. `data/policies.json` has eight synthetic policy documents, also inserted only when absent. PostgreSQL tables are:

| Table | Role |
|---|---|
| `orders` | Demo order status, amount, delivered and refunded flags |
| `events` | Workflow and error event details keyed by thread |
| `messages` | User and assistant conversation messages |
| `refund_requests` | Pending and completed reviewer decisions; the active queue groups pending rows by order |
| `memory_facts` | Explicit extracted key/value facts per thread |
| `knowledge_documents` | Source policy text used to seed Pinecone |
| LangGraph checkpoint tables | Persisted workflow state and interrupted runs |

PostgreSQL is authoritative for order status, refund state, facts, messages, and source policies. Pinecone is a retrieval index: policy vectors are seeded at startup, and facts are embedded into a namespace scoped by thread ID. Updating the JSON source does not update existing PostgreSQL rows because initialization uses `ON CONFLICT DO NOTHING`; existing documents are nevertheless upserted into Pinecone from the current database contents at startup.

## Request lifecycle

### Order status

`POST /api/chat` validates the question, extracts and saves explicit facts, saves the user message, and invokes the workflow under its thread ID. The Bedrock supervisor selects a support action from the provided tool schemas. The order node reads PostgreSQL and the answer node formats the status and amount. The completed assistant response is saved to messages.

### Policy question

The policy node embeds the question, searches Pinecone, and passes retrieved text to the chat model with instructions to answer only from those passages. If no passages are returned, the application gives a fixed not-found answer.

### Memory question

Extracted facts are written to PostgreSQL and Pinecone before the workflow begins. The supervisor reads PostgreSQL facts and performs a thread-filtered Pinecone search only when it selects support-memory lookup. The answer agent also includes recent saved conversation messages. The model is instructed not to invent missing facts.

### Refund request

The workflow finds the order and retrieves policy text. Undelivered, not-yet-refunded orders enter a human interrupt. The API returns `status: approval_required`, a customer-facing message that the request is pending, and an `approval` payload describing that request. Customers do not see approval controls. If another case requests a refund for an order that already has a pending request, Eva does not create another database row or reviewer card. A reviewer authenticates with Basic username `reviewer` and the `ADMIN_API_KEY` password, views requests grouped by order from `GET /api/refund-requests`, and resolves an order through `/api/approve`. One decision applies to every older pending case for that order. An approval updates the sample order's `refunded` and `status` fields. It does not move money. A delivered order is returned as requiring separate return investigation without a payment action.

## Evaluation

`evals/cases.json` labels 15 routing examples, including the short phrase “Refund policy?”, 3 prompt-injection examples, and 4 grounding examples. The live command `uv run --frozen python -m evals.run_evals` calls Bedrock for routing and answer-grounding cases, then prints route accuracy, supported-answer acceptance, and the rate at which unanswerable probes receive a non-refusal. Its prompt-injection check uses Eva's input validation, and its human-review check invokes the approval node in an in-memory LangGraph with database calls stubbed. CI runs the offline checks without Bedrock calls.

An earlier live run passed all 14 then-current routing cases, all 3 injection blocks, and all 4 grounding cases. None of the 3 unanswerable probes escaped as an answer, and the approval pause passed. The short informal routing case was added afterward and has not yet been included in a live baseline. These small synthetic results do not establish production accuracy or guarantee that Eva never hallucinates.

## HTTP API

| Endpoint | Behavior |
|---|---|
| `GET /` | Returns the web interface |
| `POST /api/chat` | Validates, persists, and routes a customer message |
| `POST /api/approve` | Resolves all pending cases for the selected order; reviewer auth required |
| `GET /api/refund-requests` | Lists pending refund requests grouped by order; reviewer auth required |
| `GET /api/events/{thread_id}` | Reads workflow events; reviewer auth required |
| `GET /api/orders` | Lists synthetic orders; reviewer auth required |
| `GET /api/refund-requests/{thread_id}` | Lists refund requests; reviewer auth required |
| `GET /api/memory/{thread_id}` | Shows extracted facts; reviewer auth required |
| `GET /api/history/{thread_id}` | Shows message history; reviewer auth required |
| `GET /api/knowledge` | Lists policy IDs and titles |
| `GET /api/health` | Reports whether the workflow object initialized |

The health route is a basic application check, not a dependency readiness check. It does not actively verify PostgreSQL, Bedrock, or Pinecone availability after startup.

## Security and reliability boundaries

- Chat and thread creation are public and not tied to an authenticated customer. UUID thread IDs are not a substitute for authorization.
- Reviewer API access uses a shared Basic Auth secret. Store it securely and serve the app over TLS outside localhost.
- The Python approval lock protects a single process only. Concurrent decisions across multiple workers/instances rely on database/workflow behavior, not a distributed application lock.
- Prompt and input checks are defense-in-depth controls, not a guarantee against prompt injection or data disclosure.
- The system stores conversation messages and may store explicit personal facts. Define retention, deletion, consent, and access rules before real customer data is used.
- Refund approval changes the demonstration database only. There is no payment gateway, reconciliation, or refund settlement tracking.
- Rius content capture is configurable. Keep it disabled unless the data handling implications are acceptable.

## Build and deployment

`Dockerfile` builds a Python 3.14 image and runs Uvicorn on port 8000. `.github/workflows/cicd.yaml` compiles Python sources, builds an image tagged with the commit SHA, pushes it to ECR, then deploys it using a self-hosted Linux runner labeled `eva-ec2`. Update the runner's GitHub label to match. The workflow requires AWS/ECR and app secrets in the GitHub `production` environment, plus a configured self-hosted runner with Docker access. Deployment replaces the named container and checks the root URL.

The deployed service still needs the same externally reachable PostgreSQL, Bedrock permissions, Pinecone index settings, and reviewer secret. Details and known deployment limitations are in [FIXES.md](FIXES.md).
