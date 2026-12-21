#!/bin/bash
cd "$(dirname "$0")/../.."
# Required (no defaults on purpose): QA_DB_URL_BASE e.g. postgresql://user:pass@localhost:5432  QA_AUTH_SECRET (any random string)
export DATABASE_URL="${QA_DB_URL_BASE:?set QA_DB_URL_BASE}/${QA_DB:-nexora_p9_browser}" AUTH_SECRET="${QA_AUTH_SECRET:?set QA_AUTH_SECRET}" NEXT_PUBLIC_APP_URL=https://nexora-qa.example.com AUTH_TRUST_HOST=true NODE_ENV=production PRISMA_SCHEMA_ENGINE_BINARY=${PRISMA_SCHEMA_ENGINE_BINARY:-/tmp/schema-engine-stub}
service postgresql status >/dev/null 2>&1 || service postgresql start >/dev/null 2>&1
for f in /tmp/nx.pid /tmp/tls.pid; do [ -f $f ] && kill $(cat $f) 2>/dev/null; done; sleep 1
setsid nohup node node_modules/next/dist/bin/next start -p 3100 > /tmp/server.log 2>&1 < /dev/null & echo $! > /tmp/nx.pid
setsid nohup node scripts/phase9-qa/tls-proxy.mjs > /tmp/tls.log 2>&1 < /dev/null & echo $! > /tmp/tls.pid
for i in $(seq 1 30); do curl -sk -o /dev/null https://localhost:3443/robots.txt && break; sleep 1; done
