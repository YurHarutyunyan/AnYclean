---
name: deploy-server
description: Deploy the AnYclean server to production (api.maven-corp.site), go back to an older version, or show which version is live. Use when asked to deploy, update or roll back the server.
---

- Deploy the current commit: `bash scripts/deploy-server.sh` (code changes must be committed first, one commit per item). It runs the server tests, backs up /opt/havaqarar (keeps 5), sends the code, rebuilds with docker compose and checks /health.
- Another version: `bash scripts/deploy-server.sh <commit or tag>`. Going back past a database change: the new columns/tables stay (migrations only go forward), so check `server/src/db.ts` history first.
- Which version is live: `bash scripts/deploy-server.sh --status`.
- If the health check fails, it prints the log command; show the user the logs and the way back.
- If the app also changed, run the /testflight skill after the server is up.
