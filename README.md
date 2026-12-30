# Eva AI Customer Support

A small, stateful customer support agentic workflow built with FastAPI and LangGraph. An LLM supervisor selects one support action from a fixed tool list; LangGraph then follows a fixed route through deterministic lookup and approval nodes. Brief greetings receive a short prompt asking what support is needed; unrelated casual and unsupported requests receive a fixed refusal. Customers see confirmation that a refund request is pending; reviewers use an authenticated queue to approve or reject it.

> **Demo scope:** the included orders and policies are synthetic. Approving a refund only changes a PostgreSQL row; this project does not connect to a payment processor. Production use requires customer authentication, authorization, and operational hardening.

## Features

- LangGraph routes requests through supervisor, order, policy, approval, and answer nodes. The supervisor makes one LLM tool-selection decision; downstream nodes follow fixed workflow edges.
- Routing understands short, informal support wording such as “Refund policy?”; answers remain grounded in order or policy evidence.
- PostgreSQL stores orders, messages, events, customer facts, refund requests, and LangGraph checkpoints.
- Amazon Bedrock powers LLM-based supervisor tool selection and grounded chat responses (Nova Lite by default), plus Titan Text Embeddings V2 vectors.
- Pinecone stores policy vectors and per-conversation semantic memories in separate namespaces.
- Deterministic checks and NeMo Guardrails block selected unsafe input.
- HTTP Basic authentication protects reviewer endpoints using `ADMIN_API_KEY`.
- The pending refund queue and review controls remain hidden until reviewer access is verified. Pending submissions for one order are grouped into one queue card, and a decision resolves all pending cases for that order.
- A new case cannot add another pending refund submission for an order that is already awaiting review.
- The reviewer console uses separate Refund requests and Agent trace tabs, each with the full panel width and its own scroll area. Refund decision buttons stay compact.
- Docker and GitHub Actions configuration support an AWS ECR and self-hosted EC2 deployment path.

## Architecture

```mermaid
flowchart LR
    U[Browser] --> API[FastAPI]
    API --> G[LangGraph workflow]
    G --> PG[(PostgreSQL<br/>orders, history, checkpoints)]
    G --> BR[AWS Bedrock<br/>chat and embeddings]
    BR --> PC[(Pinecone<br/>policy and thread memory)]
    G --> HITL[Reviewer approval]
    API --> R[Rius observability, optional]
```

See [PROJECT_EXPLANATION.md](PROJECT_EXPLANATION.md) for the component and request-flow walkthrough.

## Requirements

- Python 3.14 (see `.python-version` and `pyproject.toml`)
- PostgreSQL with a database URL reachable by the application
- AWS credentials with access to the configured Bedrock chat and embedding models
- Pinecone API key and a serverless deployment region supported by your Pinecone account
- Optional Rius API key for external observability

The default embedding dimension is 1024. The configured Pinecone index must use that dimension.

## Configure and run locally

1. Sync the locked dependencies with `uv`. It reads `.python-version` and creates or uses `.venv` with Python 3.14.

   ```powershell
   uv sync --frozen
   ```

2. Copy `.env.example` to `.env`, fill in your local values, and keep real credentials out of Git.

   ```dotenv
   DATABASE_URL=postgresql://user:password@localhost:5432/eva_ai_customer_support
   AWS_REGION=us-east-1
   AWS_ACCESS_KEY_ID=your-access-key
   AWS_SECRET_ACCESS_KEY=your-secret-key
   # AWS_SESSION_TOKEN=...  # only for temporary credentials
   BEDROCK_CHAT_MODEL=amazon.nova-lite-v1:0
   BEDROCK_EMBED_MODEL=amazon.titan-embed-text-v2:0
   PINECONE_API_KEY=your-pinecone-key
   PINECONE_INDEX=eva-vectordb
   PINECONE_CLOUD=aws
   PINECONE_REGION=us-east-1
   ENABLE_NEMO=true
   ADMIN_API_KEY=replace-with-a-long-random-reviewer-secret
   RIUS_API_KEY=
   RIUS_SERVICE_NAME=eva
   RIUS_CAPTURE_CONTENT=false
   ```

   `.env.example` lists the supported settings and can be copied directly as the starting point.

   AWS access key and secret can be omitted when the runtime has an AWS credential provider configured. `PINECONE_INDEX_NAME` is also accepted for compatibility with the deployment workflow. `ENABLE_NEMO` defaults to `true`; the NeMo input rail uses Bedrock too.

3. Start the API and open `http://127.0.0.1:8000`.

   ```powershell
   uv run uvicorn app.main:app --reload
   ```

At startup, the service creates its PostgreSQL tables, seeds the sample order and policy records if they do not already exist, prepares the Pinecone index, and upserts policy vectors. Existing seeded records are not overwritten by later JSON changes because seeding uses `ON CONFLICT DO NOTHING`.

## Docker

Build and run the app with environment variables supplied by your local secret manager or deployment platform:

```powershell
docker build -t eva-ai-customer-support .
docker run --rm -p 8000:8000 --env-file .env eva-ai-customer-support
```

The image starts `uvicorn app.main:app` on port 8000. It does not contain `.env` or test files.

## API overview

| Method and path | Purpose | Access |
|---|---|---|
| `GET /` | Serve the chat interface | Public |
| `POST /api/chat` | Start or continue a conversation | Public |
| `POST /api/approve` | Resume a pending refund decision | Reviewer Basic Auth |
| `GET /api/refund-requests` | List pending refund requests grouped by order | Reviewer Basic Auth |
| `GET /api/events/{thread_id}` | Read the agent event trace | Reviewer Basic Auth |
| `GET /api/orders` | Inspect sample orders | Reviewer Basic Auth |
| `GET /api/refund-requests/{thread_id}` | Inspect refund review records | Reviewer Basic Auth |
| `GET /api/memory/{thread_id}` | Inspect extracted facts | Reviewer Basic Auth |
| `GET /api/history/{thread_id}` | Read a conversation history | Reviewer Basic Auth |
| `GET /api/knowledge` | List policy document identifiers and titles | Public |
| `GET /api/health` | Basic application readiness indicator | Public |

Reviewer authentication uses HTTP Basic username `reviewer` and password from `ADMIN_API_KEY`. The page has a reviewer access key field; after connecting, it reveals the pending refund queue and trace panel. The key stays in page memory for authenticated queue, event, and approval requests and is cleared when the page reloads. Customers receive a pending-review confirmation without seeing approve/reject controls. Repeated pending requests for the same order are grouped, and one reviewer decision resolves the grouped submissions. Keep this shared secret in the local environment or deployment secret store, and use TLS outside localhost.

Chat request example:

```json
{
  "question": "Where is ORD-1002?",
  "thread_id": null
}
```

The response includes a generated `thread_id`, a `status`, and an `answer`. For a refund awaiting review, it also includes an `approval` payload used by the reviewer queue. Send the returned `thread_id` on subsequent messages in the same case.

## Checks

Run the offline evaluation checks with:

```powershell
uv run python -m pytest
```

The labeled set is in `evals/cases.json`. Run the live LLM evaluation with:

```powershell
uv run python -m evals.run_evals
```

The live evaluation calls the configured Bedrock chat model for routing and grounded-answer cases, so it needs AWS credentials and model access and may incur model cost. Its JSON report includes routing accuracy by category, supported-answer acceptance, unsupported-claim escape rate on unanswerable probes, prompt-injection block rate, and the human-review pause check. The prompt-injection and approval-pause checks run locally; CI runs only offline checks.

An earlier development run scored 14/14 routing cases, 3/3 prompt-injection blocks, and 4/4 grounding cases, with 0 unsupported-answer escapes across 3 unanswerable probes. The approval-pause check passed. The routing set now includes a short “Refund policy?” example; rerun the live evaluation to refresh the baseline. These small synthetic results are not a general accuracy or hallucination guarantee.

GitHub Actions performs a Python syntax compilation check, builds and pushes the container to ECR, then deploys it through a self-hosted runner labeled `eva-ec2`. Update the runner's GitHub label to `eva-ec2` for this deployment job. See [`.github/workflows/cicd.yaml`](.github/workflows/cicd.yaml) and [FIXES.md](FIXES.md) for deployment requirements and known workflow constraints.

## Repository map

```text
app/                    FastAPI app, workflow, integrations, frontend assets
data/                   Synthetic orders and policy source documents
docs/                   Existing architecture diagrams and project notes
evals/                  Labeled cases, live evaluator, and offline checks
rails/                  NeMo Guardrails configuration and input flow
Dockerfile              Python 3.14 container image
PROJECT_EXPLANATION.md  Detailed behavior and data-flow guide
FIXES.md                Changes made and remaining issues
```

## License

Distributed under the terms in [LICENSE](LICENSE).
