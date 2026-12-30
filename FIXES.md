# Fixes and Review Notes

This file records concrete changes made during the repository review and issues that still need product or deployment decisions.

## Changes made

| Area | Change | Reason |
|---|---|---|
| Runtime configuration | Added `ADMIN_API_KEY` to `Settings` and support for both `PINECONE_INDEX` and `PINECONE_INDEX_NAME`. | Reviewer authentication previously accessed a setting that did not exist, and the deployment environment used an index variable name the app did not read. |
| Conversation access | Protected `GET /api/history/{thread_id}` with reviewer authentication. | Message history contains user content and was publicly readable by thread ID. |
| Reviewer interface | Added a reviewer access key field and authenticated event/approval requests in the browser. | The page exposed reviewer actions but previously sent no Basic Auth credentials. |
| Reviewer auth UX | Disabled the HTTP Basic challenge header on unauthenticated API responses. | The browser should show the in-page reviewer key field instead of a native sign-in popup. |
| GitHub Actions | Changed CI Python from 3.11 to 3.14 and corrected the compile targets to existing `app`, `tests`, and `project_structure.py` paths. | The declared runtime is Python 3.14, and the old workflow referenced missing `worker` and `scripts` directories. |
| Deployment secrets | Removed unused required values for S3, embedding dimension, Pinecone readiness timeout, and disabled Rius configuration. Made Rius settings optional for deployment validation. | These values were either unused by the application or optional, so requiring them made deployments fail for unrelated reasons. |
| Container build | Added a Python 3.14 `Dockerfile` and `.dockerignore`. | CI built the repository as a Docker image but no Dockerfile existed. |
| Python packaging | Declared setuptools as the build backend and limited package discovery to `app*`, including frontend assets as package data. | `pip install -e .` failed because setuptools tried to treat `data` and `rails` as top-level Python packages. |
| Strict support responses | Brief greetings receive a short support-focused prompt. Other casual and unsupported input receives a fixed refusal. Policy and support-memory answers use strict prompts plus a separate evidence check; the uncertainty filter no longer treats policy wording such as “may be eligible” as unsupported by itself. Order status and refund outcomes remain deterministic. | Keep replies grounded without rejecting valid conditional policy language. |
| Refund eligibility FAQ | Returns the matching retrieved refund-policy passage directly for broad “which orders can be refunded” questions. | Keep a common policy answer useful when the model answer verifier is overly cautious. |
| Repeated retrieval latency | Reuses the Bedrock runtime client and caches recent exact-text embeddings and policy searches. | Avoid repeated TLS/client setup and repeated Bedrock/Pinecone work for identical questions. |
| PostgreSQL request latency | Reuses a bounded connection pool for database reads and writes instead of opening a new connection for each operation. | Reduce repeated connection setup across facts, events, and chat messages. |
| Order ID recovery | Accepts hyphens, underscores, or spaces in valid four-digit order IDs and gives a format hint for malformed IDs. Unknown valid IDs get a clear not-found response. | Help customers correct an order reference without returning an unrelated generic refusal. |
| Refund eligibility questions | Routes general questions about which orders or items may be refunded to policy retrieval, including common “funded” typo wording. | Answer eligibility questions from policy evidence instead of treating them as a request to refund one specific order. |
| LLM supervisor routing | Replaced regex-only intent selection with a Bedrock tool-choice call using the existing `BEDROCK_CHAT_MODEL` setting and a fixed support tool allowlist. The graph still validates IDs and performs order/refund actions in code. | Understand varied customer phrasing while preserving deterministic data access and human approval. |
| Architecture description | Described Eva as an agentic workflow with LLM tool-calling routing and human approval. Clarified that the supervisor selects one route and downstream nodes follow fixed graph edges. | Avoid implying that the specialized workflow nodes are independent autonomous agents. |
| Support memory scope | Limited extracted and retrieved memory facts to customer-support details and filtered conversation history before use. | Avoid retaining or resurfacing unrelated casual preferences in support answers. |
| Refund follow-up routing | Recognized questions about which order a refund request was made for as conversation-memory questions. | A reference to a prior refund should not open a second human-approval request. |
| Local setup | Added `.env.example` and updated `project_structure.py` so it no longer creates an empty `.env`. | The setup template should be safe to commit, while the real environment file should remain local. |
| Project docs | Replaced the placeholder README and added this explanation and fixes record. | The previous README contained no usable setup, architecture, or project overview. |
| Project branding | Standardized the workflow, app, package, and documentation names on Eva AI Customer Support. | Use the project name consistently. The deployment runner label is now `eva-ec2`. |

## Known issues and boundaries

1. **There is no customer authentication or order ownership check.** The history endpoint is reviewer-only, but `/api/chat` accepts any supplied thread ID and order IDs are sample identifiers. Do not use real customer/order data without identity, ownership, and tenant checks.
2. **Reviewer access uses one shared key.** The browser keeps the entered key in page memory until reload. Add per-reviewer identity, session management, and audit attribution for production use.
3. **Approval locking is process-local.** `_approval_lock` prevents overlapping requests only within one Python process. Multi-worker or multi-instance deployments need distributed concurrency controls and operational idempotency review.
4. **Deployment replaces the running container before starting the new one.** If startup fails after the old container is removed, service is down and automatic rollback is unavailable. A health-gated replacement or blue/green strategy would improve availability.
5. **The health endpoint only checks Python workflow initialization.** It does not recheck database or cloud dependency health after startup.
6. **Seed records are insert-only in PostgreSQL.** Editing `data/orders.json` or `data/policies.json` does not update rows already present in the database. Add migrations or explicit seed update behavior if those files become managed source data.
7. **The UI and API documentation mention human review but there is no payment provider.** Approval only marks a demo order as refunded in PostgreSQL.
8. **The checked-in `.vscode/settings.json` includes a hosted database hostname, database name, and username.** It does not show a password, but it exposes environment metadata. Review whether that machine-specific connection belongs in a public repository and rotate credentials if any were ever stored in the file or repository history.
9. **Tests are duplicated.** `tests/test.py` and `tests/test_facts.py` contain the same cases. This is harmless but creates repeated maintenance and test collection.

## Verification status

Editable packaging was verified successfully with `.venv\Scripts\python.exe -m pip install -e . --no-deps`; `uv sync --frozen` also completed successfully. No test suite or application integration test was run as part of this pass. The cloud-dependent startup path requires the project's PostgreSQL, AWS Bedrock, and Pinecone configuration. ECR/EC2 deployment still depends on valid GitHub `production` secrets and a self-hosted runner configured with the workflow label.

10. **Grounding is not guaranteed.** The second Bedrock call checks policy and support-memory answers against supplied evidence, but an LLM verifier can still make mistakes and adds latency. Order and refund responses are deterministic from the demo database; high assurance requires deterministic rules or extractive answers plus review.
