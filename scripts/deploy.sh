#!/usr/bin/env bash
# Live-server deploy script — the part that changes.
#
# NOT the entry point. `.github/workflows/deploy.yml` SSHes to the box, which
# runs the forced command `/opt/mealbot/deploy.sh` — an installed copy of
# `scripts/deploy-shim.sh`. That shim pulls origin/main and `exec`s THIS file,
# so what you edit here is what runs on the next deploy, no reinstall needed.
# See deploy-shim.sh for why the split exists (short version: the installed copy
# silently drifted for months and a step added in #391 never executed once).
#
# The fetch below therefore repeats the shim's. Deliberate — it keeps this
# script correct when run by hand, and re-fetching costs about a second.
#
# Ordering is migrate-before-swap: if `alembic upgrade head` fails, the old
# containers keep serving traffic and this script exits non-zero, which shows
# up as a red deploy run in GitHub Actions. A migration that only lost a lock
# race to a live request is retried first (see the migrations step).

set -euo pipefail

cd /opt/mealbot

echo "==> Fetching latest main"
git fetch --prune origin main
git reset --hard origin/main
echo "    now at $(git rev-parse --short HEAD) ($(git log -1 --pretty=%s))"

COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml"

echo "==> Building images"
# No service list: compose builds every service with a build: section. The
# list this used to carry named backend and frontend, so migrate kept an image
# last built under Python 3.11 (the Dockerfile is on 3.14) and ran it with
# today's alembic/ mounted over it. That held until env.py imported a name the
# old app/ lacked (#606), and every deploy after it failed. migrate shares
# backend's Dockerfile and context, so its build reuses backend's layer cache.
$COMPOSE build

echo "==> Running migrations (old stack still serving traffic)"
# Because the old stack still serves, a migration can find a table held by a
# live request. A migration with a lock_timeout (household_02 sets 5 s) then
# gives up and rolls back whole, and so does one that hits a deadlock or the
# server's 30 s statement_timeout. Those three are worth another try once the
# request is gone. A migration that is slow on its own must lift that timeout
# (the banner in backend/alembic/script.py.mako says how), so at deploy a
# statement timeout means a lock wait. The match is on Postgres's own message,
# not the bare words. The longest request holding kitchen tables is a plan
# generation, bounded by the LLM chain budget (150 s, _CHAIN_BUDGET_SECONDS in
# backend/app/llm/client.py), so the waits below add up to that. Any other
# failure stops the deploy at once: a broken migration stays broken however
# often it runs.
#
# It runs the migrate service itself, not `run backend alembic upgrade head`:
# backend depends on migrate, so that form ran the real migration in a
# dependency container whose output never reached this log, and the backend's
# own upgrade that followed was always a no-op. A lock timeout showed up only
# as "service migrate didn't complete successfully", with nothing to match.
migrate_log=$(mktemp)
trap 'rm -f "$migrate_log"' EXIT
for attempt in 1 2 3 4 5; do
  if $COMPOSE run --rm -T migrate 2>&1 | tee "$migrate_log"; then
    break
  fi
  if ! grep -qE 'canceling statement due to (lock|statement) timeout|deadlock detected' "$migrate_log"; then
    exit 1
  fi
  if [ "$attempt" -eq 5 ]; then
    echo "    migrations lost a lock race $attempt times; giving up" >&2
    exit 1
  fi
  echo "    lost a lock race (attempt $attempt); retrying in $((attempt * 15)) s"
  sleep $((attempt * 15))
done

echo "==> Swapping containers"
$COMPOSE up -d --remove-orphans

# The Caddyfile is BIND-MOUNTED, not baked into an image, so editing it changes
# nothing about the caddy service definition — `up -d` leaves that container
# running untouched and Caddy keeps serving the config it parsed at startup. A
# proxy change merged to main would then sit on disk, inert, until someone
# restarted the container by hand (the same silent drift the systemd units have).
# `caddy reload` is a graceful in-process swap: no dropped connections, ~no cost
# when the config is unchanged, and it exits non-zero on a bad config — so under
# `set -e` a broken Caddyfile fails the deploy loudly instead of at 3am.
#
# The config is piped in on STDIN rather than read from the container's
# /etc/caddy/Caddyfile, and that is the whole point. A Linux bind mount of a
# single FILE pins the inode: `git reset --hard` above replaces the file (write
# + rename), so the mount keeps pointing at the ORIGINAL inode and the container
# still sees the pre-pull config. Reloading that path re-applies the old file and
# reports success — which is exactly what happened on the first deploy of #391.
# Reading it host-side sidesteps the mount entirely. (`--adapter caddyfile` is
# required with `-`; there is no filename left to infer it from. The exec still
# runs inside the container so $DOMAIN resolves from the compose environment.)
#
# The one thing stdin costs: with no config PATH, Caddy has nothing to anchor a
# relative path to, so a future directive that names a file (`import`, a TLS cert)
# would resolve against the caddy process's cwd in the container instead of the
# Caddyfile's own directory. Nothing in the Caddyfile does that today. If one
# ever does, give it an absolute container path rather than reverting this.
# -T because this runs over SSH with no TTY.
echo "==> Reloading Caddy (bind-mounted config; the swap above doesn't restart it)"
$COMPOSE exec -T caddy caddy reload --config - --adapter caddyfile < Caddyfile

echo "==> Pruning old images"
docker image prune -f

# Every deploy adds to the build cache and the full cleanup is weekly
# (mealbot-docker-cleanup), so a week with many deploys climbed towards a full
# disk by Saturday. 4 GB holds one whole build (about 3 GB), so the next deploy
# still finds its layers. The deploy is already live here: a failed prune must
# not report it as failed.
echo "==> Capping the build cache"
docker builder prune -af --max-used-space 4GB | tail -n 1 || echo "    build cache not capped; the weekly cleanup still runs" >&2

echo "==> Deploy complete"
