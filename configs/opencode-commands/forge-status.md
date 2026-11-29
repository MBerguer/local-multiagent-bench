---
description: Check live status, commits, and progress of a running local-forge session
---
Run a single bash command to inspect the current `local-forge` session in this directory without loading source files into context:

```bash
local-forge status --dir .
echo "--- RUNNING PROCESSES ---"
pgrep -af "local-forge|local_forge.py" || echo "(no active local-forge process)"
echo "--- RECENT PROGRESS ---"
tail -n 20 .forge/progress.md 2>/dev/null || echo "(no progress.md yet)"
echo "--- RECENT COMMITS ---"
git log --oneline -n 10 2>/dev/null || true
```

Summarize the current milestone, completed/split/blocked nodes, and whether the background runner is active in 5 bullet points or fewer.
