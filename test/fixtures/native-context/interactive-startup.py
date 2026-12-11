"""Start hprof in a real PTY until Pi records its changelog version; never send a prompt."""
import json
import os
import pty
import select
import signal
import sys
import time

managed, runtime = sys.argv[1:3]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(sys.argv[3], sys.argv[3:], os.environ)

marker = None
output = bytearray()
status = None
try:
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try:
                output.extend(os.read(fd, 65536))
            except OSError:
                break
        for location, file in [("runtime", runtime), ("managed", managed)]:
            try:
                with open(file, encoding="utf-8") as stream:
                    if json.load(stream).get("lastChangelogVersion"):
                        marker = location
                        break
            except (OSError, ValueError):
                pass
        if marker:
            break
finally:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            break
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try:
                output.extend(os.read(fd, 65536))
            except OSError:
                pass
    else:
        os.killpg(pid, signal.SIGKILL)
        _, status = os.waitpid(pid, 0)
    os.close(fd)

if marker is None:
    sys.stderr.write(output.decode("utf-8", errors="replace"))
    sys.exit("Pi never recorded its startup marker")
print(json.dumps({"markerLocation": marker, "status": status}))
