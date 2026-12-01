"""项目级 TRAE hook。只存储本地办公室所需的会话元数据。"""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

STATUSES = {"SessionStart": "idle", "UserPromptSubmit": "working", "Stop": "idle"}


def record():
    raw = sys.stdin.buffer.read(4 * 1024 * 1024 + 1)
    if len(raw) > 4 * 1024 * 1024:
        return
    event = json.loads(raw)
    status = STATUSES.get(event.get("hook_event_name"))
    session = event.get("session_id")
    cwd = event.get("cwd")
    if (not status or not isinstance(session, str)
            or not re.fullmatch(r"[\w-]{1,128}", session, re.ASCII)
            or not isinstance(cwd, str) or not os.path.isabs(cwd)):
        return
    env = os.environ.get("OFFICECREW_TRAE_EVENTS")
    root = Path(os.path.expanduser(env)) if env else Path.home() / ".officecrew" / "trae-events"
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    key = hashlib.sha256(session.encode()).hexdigest()
    with tempfile.NamedTemporaryFile(mode="w", dir=root, delete=False) as out:
        temporary = Path(out.name)
        try:
            json.dump({"session": session, "cwd": cwd, "status": status,
                       "updatedAt": int(time.time() * 1000)}, out)
            out.close()
            temporary.replace(root / (key + ".json"))
        finally:
            temporary.unlink(missing_ok=True)


try:
    record()
except (OSError, ValueError, AttributeError):
    pass  # 监控失败不得影响 TRAE。
