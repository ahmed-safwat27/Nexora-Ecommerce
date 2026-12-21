#!/usr/bin/env bash
# Phase 9 database rehearsal on DISPOSABLE databases only. Never point this at real data.
#   Needs: PostgreSQL 16 client tools, a superuser-capable role in $PGUSER (default nexora_test) with $PGPASSWORD set.
#   Steps: (1) fresh replay of every migration; (2) upgrade from state 15 with legacy address data (Phase 4D rollout);
#          (3) upgrade from the Phase 7 state with support data; (4) the documented Phase 8 rollback + its refusal guard;
#          (5) backup -> restore -> row counts, content hashes and schema parity.
# NOTE: migrations are applied with psql, NOT `prisma migrate deploy` (the official schema engine is not reachable in the
# environment this was authored in). It proves the SQL and the data transformations, not Prisma's migration bookkeeping.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGUSER="${PGUSER:-nexora_test}" PGHOST="${PGHOST:-localhost}"
: "${PGPASSWORD:?set PGPASSWORD}"
P="psql -v ON_ERROR_STOP=1 -q -X"; pass(){ echo "PASS  $*"; }; fail(){ echo "FAIL  $*"; exit 1; }
mk(){ for d in "$@"; do dropdb --if-exists "$d" 2>/dev/null; createdb "$d"; done; }
apply(){ local db=$1 from=$2 to=$3 i=0; for d in $(ls -d prisma/migrations/*/ | sort); do i=$((i+1)); [ $i -lt $from ] && continue; [ $i -gt $to ] && break; $P -d "$db" -f "$d/migration.sql" >/dev/null; done; }
dump(){ pg_dump --schema-only --no-owner --no-privileges --no-comments "$1" | grep -vE '^(--|SET |SELECT pg_catalog|\\)' | grep -v '^$'; }
N=$(ls -d prisma/migrations/*/ | wc -l)

mk p9r_fresh p9r_a p9r_ph7 p9r_b
apply p9r_fresh 1 "$N"; pass "fresh replay of $N migrations"
dump p9r_fresh > /tmp/p9r_fresh.sql

apply p9r_a 1 15
$P -d p9r_a <<'SQL'
INSERT INTO "User"(id,email,name,"updatedAt",address) VALUES
 ('00000000-0000-4000-8000-0000000000a1','u1@example.test','U1',now(),'{"fullName":"Valid One","address":"12 Nile Street","city":"Cairo","postalCode":"11511","country":"EG","phone":"+201000000001"}'),
 ('00000000-0000-4000-8000-0000000000a2','u2@example.test','U2',now(),'{"fullName":"X","address":"1","city":"C","postalCode":"1","country":"E"}'),
 ('00000000-0000-4000-8000-0000000000a3','u3@example.test','U3',now(),NULL);
SQL
before=$(psql -d p9r_a -Atc "select md5(string_agg(id::text||email||coalesce(address::text,'~'),',' order by id)) from \"User\"")
apply p9r_a 16 "$N"
after=$(psql -d p9r_a -Atc "select md5(string_agg(id::text||email||coalesce(address::text,'~'),',' order by id)) from \"User\"")
[ "$before" = "$after" ] && pass "upgrade A: legacy User.address data unchanged" || fail "upgrade A changed User data"
[ "$(psql -d p9r_a -Atc 'select count(*) from "Address"')" = 1 ] && pass "upgrade A: exactly the 1 valid legacy address was backfilled" || fail "backfill count"
psql -d p9r_a -v ON_ERROR_STOP=1 -X -f scripts/address-rollout-check.sql 2>&1 | grep -qE '^\s+0 \|\s+0' && pass "upgrade A: address-rollout-check gate reports 0 / 0" || fail "rollout gate"
[ "$(dump p9r_a | md5sum)" = "$(md5sum < /tmp/p9r_fresh.sql)" ] && pass "upgrade A: schema identical to fresh replay" || fail "schema parity A"

apply p9r_ph7 1 21; apply p9r_b 1 21
$P -d p9r_b <<'SQL'
INSERT INTO "User"(id,email,name,"updatedAt",role) VALUES ('00000000-0000-4000-8000-0000000000e1','c1@example.test','C1',now(),'USER'),('00000000-0000-4000-8000-0000000000e9','adm@example.test','Adm',now(),'ADMIN');
INSERT INTO "SupportConversation"(id,"customerId",status,"lastMessageAt","lastMessagePreview","customerUnreadCount","adminUnreadCount","updatedAt") VALUES ('00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-0000000000e1','OPEN','2026-12-10 12:00','third',0,1,now());
INSERT INTO "SupportMessage"(id,"conversationId","senderId","senderRole",content,"readAt","createdAt") VALUES
 ('00000000-0000-4000-8000-000000000a01','00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-0000000000e1','CUSTOMER','first','2026-12-10 10:05','2026-12-10 10:00'),
 ('00000000-0000-4000-8000-000000000a02','00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-0000000000e9','ADMIN','second','2026-12-10 11:30','2026-12-10 11:00'),
 ('00000000-0000-4000-8000-000000000a03','00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-0000000000e1','CUSTOMER','third',NULL,'2026-12-10 12:00');
SQL
mh(){ psql -d "$1" -Atc "select count(*)||md5(string_agg(id::text||content,',' order by id)) from \"SupportMessage\""; }
mb=$(mh p9r_b); apply p9r_b 22 "$N"; [ "$mb" = "$(mh p9r_b)" ] && pass "upgrade B: support messages unchanged" || fail "messages changed"
[ "$(psql -d p9r_b -Atc 'select "messageSeq"::text||"lastCustomerSeq"::text||"lastAdminSeq"::text||"adminReadSeq"::text from "SupportConversation"')" = "3322" ] && pass "upgrade B: sequence/cursor backfill correct (3,3,2,2)" || fail "cursor backfill"
[ "$(dump p9r_b | md5sum)" = "$(md5sum < /tmp/p9r_fresh.sql)" ] && pass "upgrade B: schema identical to fresh replay" || fail "schema parity B"

dropdb --if-exists p9r_rb; createdb -T p9r_b p9r_rb
$P -d p9r_rb -c "UPDATE \"SupportConversation\" SET status='RESOLVED'"
$P -d p9r_rb -f scripts/phase8-support-rollback.sql >/dev/null 2>&1 && pass "rollback executed" || fail "rollback failed"
[ "$(mh p9r_rb)" = "$mb" ] && pass "rollback: messages preserved" || fail "rollback lost messages"
[ "$(psql -d p9r_rb -Atc 'select status from "SupportConversation"')" = "CLOSED" ] && pass "rollback: RESOLVED mapped to CLOSED" || fail "status mapping"
diff <(dump p9r_ph7) <(dump p9r_rb) | grep -E '^[<>]' | grep -vqiE "CREATE TYPE|^[<>]\s+'[A-Z_]+',?$" && fail "rollback schema differs beyond enum values" || pass "rollback: schema equals the Phase 7 baseline except enum values"
dropdb --if-exists p9r_rb2; createdb -T p9r_b p9r_rb2
$P -d p9r_rb2 -c "INSERT INTO \"SupportConversation\"(id,\"customerId\",status,\"updatedAt\",subject,category) VALUES (gen_random_uuid(),'00000000-0000-4000-8000-0000000000e1','OPEN',now(),'second','OTHER')"
b=$(dump p9r_rb2 | md5sum); $P -d p9r_rb2 -f scripts/phase8-support-rollback.sql >/dev/null 2>&1 && fail "rollback should have refused" || [ "$b" = "$(dump p9r_rb2 | md5sum)" ] && pass "rollback guard: refused a customer with 2 conversations and changed nothing"

pg_dump -Fc --no-owner -f /tmp/p9r.dump p9r_b; dropdb --if-exists p9r_restored; createdb p9r_restored; pg_restore --no-owner --exit-on-error -d p9r_restored /tmp/p9r.dump
cnt(){ psql -d "$1" -Atc "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1" | while read t; do echo "$t=$(psql -d "$1" -Atc "select count(*) from \"$t\"")"; done; }
diff <(cnt p9r_b) <(cnt p9r_restored) >/dev/null && pass "backup/restore: row counts identical in every table" || fail "restore counts"
[ "$(mh p9r_restored)" = "$(mh p9r_b)" ] && pass "backup/restore: content hash identical" || fail "restore content"
for d in p9r_fresh p9r_a p9r_ph7 p9r_b p9r_rb p9r_rb2 p9r_restored; do dropdb --if-exists "$d"; done; rm -f /tmp/p9r.dump /tmp/p9r_fresh.sql
echo "ALL REHEARSAL CHECKS PASSED"
