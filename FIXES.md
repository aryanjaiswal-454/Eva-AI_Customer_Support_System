# Fixes and Review Notes

This file records concrete changes made during the repository review and issues that still need product or deployment decisions.

## Changes made

| Area | Change | Reason |
|---|---|---|
| Runtime configuration | Added `ADMIN_API_KEY` to `Settings` and support for both `PINECONE_INDEX` and `PINECONE_INDEX_NAME`. | Reviewer authentication previously accessed a setting that did not exist, and the deployment environment used an index variable name the app did not read. |
| Conversation access | Protected `GET /api/history/{thread_id}` with reviewer authentication. | Message history contains user content and was publicly readable by thread ID. |
| Reviewer interface | Added a reviewer access key field and authenticated event/approval requests in the browser. | The page exposed reviewer actions but previously sent no Basic Auth credentials. |
| GitHub Actions | Changed CI Python from 3.11 to 3.14 and corrected the compile targets to existing `app`, `tests`, and `project_structure.py` paths. | The declared runtime is Python 3.14, and the old workflow referenced missing `worker` and `scripts` directories. |
| Deployment secrets | Removed unused required values for S3, embedding dimension, Pinecone readiness timeout, and disabled Rius configuration. Made Rius settings optional for deployment validation. | These values were either unused by the application or optional, so requiring them made deployments fail for unrelated reasons. |
| Container build | Added a Python 3.14 `Dockerfile` and `.dockerignore`. | CI built the repository as a Docker image but no Dockerfile existed. |
| Local setup | Added `.env.example` and updated `project_structure.py` so it no longer creates an empty `.env`. | The setup template should be safe to commit, while the real environment file should remain local. |
| Project docs | Replaced the placeholder README and added this explanation and fixes record. | The previous README contained no usable setup, architecture, or project overview. |
| Project branding | Standardized the workflow, app, package, and documentation names on Eva. | Use the project name consistently. The deployment runner label is now `eva-ec2`. |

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

No test suite or application integration test was run as part of this documentation and fix pass. The cloud-dependent startup path requires the project's PostgreSQL, AWS Bedrock, and Pinecone configuration. The CI workflow now has corrected paths and runtime alignment, but its ECR/EC2 deployment still depends on valid GitHub `production` secrets and a correctly configured self-hosted runner.
