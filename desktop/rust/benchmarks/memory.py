"""Read the macOS physical footprint (including compressed pages) per process.

Modern WebKit processes are XPC services parented by launchd. Include only
helpers owned by this app, using responsibility or a unique launch delta.
"""
import ctypes
import os
import subprocess
import sys
import json

lib = ctypes.CDLL(None, use_errno=True)
if len(sys.argv)>1 and sys.argv[1]=="--sample":
    import time
    import select
    ids = list(map(int, sys.argv[2:]))
    info = (ctypes.c_uint64*64)()
    get_info = lib.proc_pid_rusage
    get_info.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
    get_info.restype = ctypes.c_int
    print("ready", flush=True)
    total = peak = count = missing = 0
    parts = []
    stopping = False
    while True:
        sizes = [info[9] for pid in ids if get_info(pid,4,ctypes.byref(info)) == 0]
        if len(sizes) == len(ids):
            total += sum(sizes)
            if sum(sizes) > peak:
                peak = sum(sizes)
                parts = sizes
            count += 1
        else:
            missing += 1
        if stopping:
            print(json.dumps(dict(mean=total/max(count,1),peak=peak,count=count,parts=parts,missing=missing)),flush=True)
            raise SystemExit
        # Include the last, possibly sub-10 ms interval of work.
        stopping = bool(select.select([sys.stdin], [], [], 0.010)[0])
rows = {}
for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,comm="], text=True).splitlines():
    pid, ppid, exe = line.strip().split(None, 2)
    rows[int(pid)] = (int(ppid), os.path.basename(exe))
if len(sys.argv) == 1:
    print(json.dumps(list(rows)))
    raise SystemExit
root = int(sys.argv[1])
before = set(json.loads(sys.stdin.read()))
resp = lib.responsibility_get_pid_responsible_for_pid
resp.argtypes = [ctypes.c_int]
resp.restype = ctypes.c_int
get_info = lib.proc_pid_rusage
get_info.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
get_info.restype = ctypes.c_int
timebase = (ctypes.c_uint32*2)()
assert lib.mach_timebase_info(ctypes.byref(timebase)) == 0
factor = timebase[0]/timebase[1]
found = []
new_webkit = {}
for pid, (parent, name) in rows.items():
    if pid in before and pid != root:
        continue
    owner = resp(pid)
    tree = pid
    seen = set()
    while tree in rows and tree != root and tree not in seen:
        seen.add(tree)
        tree = rows[tree][0]
    direct = tree == root
    xpc = name.startswith("com.apple.WebKit.")
    if not direct and not xpc:
        continue
    info = (ctypes.c_uint64 * 64)()
    if get_info(pid, 4, ctypes.byref(info)) != 0:
        if direct:
            raise OSError(ctypes.get_errno(), "proc_pid_rusage")
        continue
    item = dict(pid=pid, name=name, responsible=owner, parent=parent,
                physical=info[9], resident=info[8], cpu_ns=round((info[2]+info[3])*factor))
    if direct:
        found.append(item)
    else:
        new_webkit.setdefault(name, []).append(item)
if "typer-studio" in rows[root][1].lower():
    for name, items in new_webkit.items():
        # A shell-launched app and its XPC processes can share the host's
        # responsible pid. In that case use the launch delta and require a
        # single new instance of each WebKit role for this sample.
        owned = [p for p in items if p["responsible"] in (root, resp(root))]
        if len(owned) == 1:
            found.extend(owned)
        elif owned:
            for p in owned:
                p["uncertain"] = True
                found.append(p)
print(json.dumps(dict(processes=found, physical=sum(p["physical"] for p in found),
                      resident=sum(p["resident"] for p in found),cpu_ns=sum(p["cpu_ns"] for p in found))))
