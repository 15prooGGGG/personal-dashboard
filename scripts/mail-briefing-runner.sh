#!/usr/bin/env bash
# ===========================================================================
# Mail-Briefing-Runner – „Was muss ich tun?“ für den Postfach-Tab.
#
# Wird von scripts/ai-coach-runner.sh im selben Cron-Takt (alle 2 Minuten)
# aufgerufen – kein eigener Cron-Eintrag. Fragt das Dashboard mit dem
# Runner-Token (DASHBOARD_RUNNER_TOKEN aus der .env), ob eine Runde fällig ist
# (täglich ab 06:30 oder Knopf im Postfach-Tab). Wenn nicht: sofort fertig.
# Wenn ja: `claude -p` OHNE Werkzeuge im leeren Ordner – Claude bekommt nur
# Absender, Betreff und Vorschau der wichtigen Mails und gibt JSON zurück.
# Senden kann Claude nichts.
#
# Kosten: keine extra (Claude-Abo, API-Key wird bewusst entfernt).
# Von Hand:   scripts/mail-briefing-runner.sh       (nur wenn fällig)
#             scripts/mail-briefing-runner.sh now   (Fehlerpause ignorieren)
# ===========================================================================
set -euo pipefail

export PATH="$HOME/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL

# Langlebiger Login für Cron-Läufe (claude setup-token, ~1 Jahr gültig):
# Token steht in ~/.config/claude-runner.env (chmod 600) als
# CLAUDE_CODE_OAUTH_TOKEN=… – fehlt die Datei, gilt die normale Anmeldung.
RUNNER_ENV="${CLAUDE_RUNNER_ENV:-$HOME/.config/claude-runner.env}"
if [[ -r "$RUNNER_ENV" ]]; then
  CLAUDE_CODE_OAUTH_TOKEN="$(sed -n 's/^CLAUDE_CODE_OAUTH_TOKEN=//p' "$RUNNER_ENV" | tail -n 1 | tr -d '"\r ')"
  if [[ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]]; then export CLAUDE_CODE_OAUTH_TOKEN; else unset CLAUDE_CODE_OAUTH_TOKEN; fi
fi

ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
BASE="${DASHBOARD_URL:-http://127.0.0.1:3000}"
MODEL="${MAIL_BRIEFING_MODEL:-sonnet}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/mail-briefing"
mkdir -p "$STATE"

exec 8>"$STATE/lock"
flock -n 8 || exit 0

# Nach einem Fehler 30 min Pause, statt alle 2 min erneut zu scheitern.
if [[ "${1:-}" != "now" && -f "$STATE/failed" ]] && (( $(date +%s) - $(stat -c %Y "$STATE/failed") < 1800 )); then
  exit 0
fi

TOKEN="$(sed -n 's/^DASHBOARD_RUNNER_TOKEN=//p' "$ROOT/.env" 2>/dev/null | tail -n 1)"
[[ -n "$TOKEN" ]] || exit 0

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cd "$WORK" # leerer Ordner: keine CLAUDE.md, kein Projektkontext
umask 077
# Token per Datei statt Argument – so steht er nicht in der Prozessliste.
printf 'Authorization: Bearer %s\n' "$TOKEN" > auth.hdr

curl -fsS --max-time 120 -H @auth.hdr "$BASE/api/mail/briefing/job" > job.json
DUE="$(python3 -c 'import json; print(json.load(open("job.json")).get("due") or "")')"
[[ -z "$DUE" ]] && exit 0

python3 - <<'PY'
import json
job = json.load(open("job.json"))
open("system.txt", "w").write(job["system"])
open("prompt.txt", "w").write(job["prompt"])
open("schema.json", "w").write(json.dumps(job["schema"]))
PY

# Fehler ans Dashboard melden, damit der Postfach-Tab den Grund zeigt.
report_error() {
  python3 - <<'PY' > err.json || true
import json
try:
    msg = str(json.load(open("out.json")).get("result") or "")
except Exception:
    msg = open("out.json", errors="replace").read()
print(json.dumps({"message": msg[:300] or "claude -p lieferte keine Antwort"}))
PY
  curl -fsS --max-time 30 -H @auth.hdr -H 'Content-Type: application/json' --data @err.json \
    "$BASE/api/mail/briefing/error" > /dev/null || true
}

echo "$(date -Is) Mail-Briefing: $DUE"
if ! claude -p "$(cat prompt.txt)" \
  --system-prompt "$(cat system.txt)" \
  --json-schema "$(cat schema.json)" \
  --output-format json \
  --model "$MODEL" \
  --tools "" \
  --strict-mcp-config \
  --setting-sources "" \
  --disable-slash-commands \
  --exclude-dynamic-system-prompt-sections \
  --no-session-persistence > out.json; then
  echo "$(date -Is) Mail-Briefing: claude fehlgeschlagen: $(head -c 300 out.json)"
  report_error
  touch "$STATE/failed"
  exit 1
fi

python3 - "$MODEL" <<'PY' > result.json || true
import json, sys
out = json.load(open("out.json"))
if out.get("is_error") or not out.get("structured_output"):
    sys.stderr.write("Keine gültige Antwort: %s\n" % str(out.get("result"))[:300])
    sys.exit(1)
model = next(iter(out.get("modelUsage", {})), sys.argv[1])
print(json.dumps({"briefing": out["structured_output"], "model": model}))
PY
[[ -s result.json ]] || { report_error; touch "$STATE/failed"; exit 1; }

curl -fsS --max-time 60 -H @auth.hdr -H 'Content-Type: application/json' --data @result.json \
  "$BASE/api/mail/briefing/result" > /dev/null
rm -f "$STATE/failed"
echo "$(date -Is) Mail-Briefing gespeichert"
