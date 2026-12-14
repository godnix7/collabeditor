# CodeRoom's Python debugger. Runs the program under sys.settrace, stops at breakpoints and steps,
# reports where it stopped as a marked line on stderr, and reads commands from .coderoom/cmd-<n> files.
import json, os, runpy, sys, threading, time, types

ROOT = os.getcwd()
TARGET = os.path.abspath(sys.argv[1])
HOME = os.path.join(ROOT, ".coderoom")
breaks = {}
mode = "run"
depth_ref = 0
count = 0


def set_breaks(data):
    breaks.clear()
    for path, lines in data.items():
        breaks[os.path.abspath(path)] = set(lines)


def emit(event):
    sys.stdout.flush()
    sys.stderr.write("\x1eDBG " + json.dumps(event) + "\n")
    sys.stderr.flush()


def next_command():
    global count
    path = os.path.join(HOME, "cmd-%d" % count)
    while not os.path.exists(path):
        time.sleep(0.03)
    with open(path) as f:
        text = f.read().strip()
    os.remove(path)
    count += 1
    return text


def mine(frame):
    name = frame.f_code.co_filename
    return name.startswith(ROOT) and not name.startswith(HOME)


def rel(name):
    return os.path.relpath(name, ROOT).replace(os.sep, "/")


def show(value):
    try:
        text = repr(value)
    except Exception:
        text = "<unprintable>"
    return text if len(text) <= 200 else text[:197] + "..."


def depth(frame):
    n = 0
    while frame:
        if mine(frame):
            n += 1
        frame = frame.f_back
    return n


def variables(frame):
    skip = (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, type)
    out = []
    for name, value in list(frame.f_locals.items())[:100]:
        if name.startswith("__") or isinstance(value, skip):
            continue
        out.append({"name": name, "value": show(value), "type": type(value).__name__})
    return out


def pause(frame, reason):
    global mode, depth_ref
    stack = []
    f = frame
    while f:
        if mine(f):
            stack.append({"file": rel(f.f_code.co_filename), "line": f.f_lineno, "name": "(module)" if f.f_code.co_name == "<module>" else f.f_code.co_name})
        f = f.f_back
    emit({"event": "paused", "reason": reason, "stack": stack, "variables": variables(frame)})
    while True:
        command = next_command()
        if command.startswith("b "):
            set_breaks(json.loads(command[2:]))
            continue
        if command == "q":
            sys.stdout.flush()
            os._exit(1)
        mode = {"c": "run", "s": "step", "n": "next", "o": "out"}.get(command, "run")
        depth_ref = depth(frame)
        emit({"event": "resumed"})
        return


def local(frame, event, arg):
    if event == "line":
        lines = breaks.get(frame.f_code.co_filename)
        if lines and frame.f_lineno in lines:
            pause(frame, "breakpoint")
        elif mode == "step":
            pause(frame, "step")
        elif mode == "next" and depth(frame) <= depth_ref:
            pause(frame, "step")
        elif mode == "out" and depth(frame) < depth_ref:
            pause(frame, "step")
    return local


def trace(frame, event, arg):
    return local if mine(frame) else None


set_breaks(json.loads(os.environ.get("CR_BREAKPOINTS") or "{}"))
sys.argv = [TARGET]
sys.path[0] = os.path.dirname(TARGET)
threading.settrace(trace)
sys.settrace(trace)
runpy.run_path(TARGET, run_name="__main__")
