---
description: Resume an existing local-forge session (recovering stale/blocked nodes safely)
---
Run this single bash command to safely resume `local-forge` in the current project directory (uses `.forge/forge.lock` so duplicate processes are automatically prevented):

```bash
nohup local-forge run --dir . --hours 15 --continuous --prevent-sleep --unblock > .forge/run.log 2>&1 < /dev/null &
PID=$!
sleep 2
ps -p "$PID" -o pid,etime,state,command || echo "Process exited (check .forge/run.log)"
local-forge status --dir .
```

Report the active PID and current DAG status in 3 short bullet points.
