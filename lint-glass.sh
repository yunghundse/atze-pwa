#!/bin/bash
# 🔒 Glass-Lint — Design-System-Schutz (ADR-2). Regel als Code, nicht als Doku.
# Verhindert die 2 Fehlerklassen, die clean.html schon mal still kaputt gemacht haben:
#   1) blur(var(--glass-blur*))  -> doppelt verschachteltes CSS, rendert NIE Glas.
#   2) backdrop-filter in Scroll-Listen (Chat-Bubbles etc.) -> iPhone-GPU/Akku-Fresser.
# Exit 1 bei Verstoss -> pre-commit blockt.
set -uo pipefail
F="$(cd "$(dirname "$0")" && pwd)/clean.html"
[ -f "$F" ] || { echo "clean.html nicht gefunden"; exit 0; }
FAIL=0

# 1) verschachteltes blur(var(--glass-blur...))
HITS=$(grep -nE 'blur\(var\(--glass-blur' "$F" || true)
if [ -n "$HITS" ]; then
  echo "❌ Glass-Lint: verschachteltes blur(var(--glass-blur...)) gefunden (rendert kein Glas):"
  echo "$HITS"; FAIL=1
fi

# 2) backdrop-filter direkt auf Chat-Bubble-Klassen (Scroll-Listen)
SCROLL=$(grep -nE '\.(dm-msg|cdm-msg|reco)[^{]*\{[^}]*backdrop-filter' "$F" || true)
if [ -n "$SCROLL" ]; then
  echo "❌ Glass-Lint: backdrop-filter in Scroll-Liste (Chat-Bubble) gefunden (Perf):"
  echo "$SCROLL"; FAIL=1
fi

if [ $FAIL -eq 0 ]; then echo "✅ Glass-Lint sauber."; fi
exit $FAIL
