"""Client side of the spike's automation bridge (exit criterion 6).

Standard library only. The Godot client opens the bridge when started with
`--bridge-port=<n>`; this module talks to it from outside the process:

    with Bridge(28110) as b:
        b.call("wait_ready")
        print(b.call("click_hex", col=10, row=12)["selection"])

Run as a script for one command:
    python3 xr_bridge.py 28110 state
    python3 xr_bridge.py 28110 click_hex col=10 row=12
"""
import json
import socket
import sys
import time


class BridgeError(RuntimeError):
    pass


class Bridge:
    def __init__(self, port, host="127.0.0.1", connect_timeout=60.0):
        self.port = port
        self.host = host
        self._next = 0
        self._buf = b""
        deadline = time.monotonic() + connect_timeout
        while True:
            try:
                self.sock = socket.create_connection((host, port), timeout=5.0)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise BridgeError(f"no bridge on {host}:{port}")
                time.sleep(0.05)
        self.sock.settimeout(180.0)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass

    def call(self, cmd, check=True, **params):
        self._next += 1
        req = {"id": self._next, "cmd": cmd, **params}
        self.sock.sendall((json.dumps(req) + "\n").encode())
        while b"\n" not in self._buf:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise BridgeError("bridge closed the connection")
            self._buf += chunk
        line, self._buf = self._buf.split(b"\n", 1)
        res = json.loads(line)
        if check and not res.get("ok"):
            raise BridgeError(f"{cmd}: {res.get('error', res)}")
        return res


def _value(text):
    try:
        return json.loads(text)
    except ValueError:
        return text


if __name__ == "__main__":
    port, cmd = int(sys.argv[1]), sys.argv[2]
    params = dict(a.split("=", 1) for a in sys.argv[3:])
    with Bridge(port) as bridge:
        print(json.dumps(bridge.call(cmd, check=False, **{k: _value(v) for k, v in params.items()}), indent=2))
