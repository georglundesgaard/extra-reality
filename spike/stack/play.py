"""Give the spike's worlds something to show: a few orders per seeded realm.

Each seeded account reinforces its army by a different amount (so army sizes
differ), builds one garrison, and marches its army a few hexes towards the
middle of the map. Orders go through the backend's own `/orders` route; the
tick then does the rest. Standard library only.

    python3 spike/stack/play.py http://127.0.0.1:28102 12
"""
import collections
import http.cookiejar
import json
import struct
import sys
import time
import urllib.request

NAMES = ["Georg", "Opponent", "Aster", "Birch", "Cinder", "Dune", "Ember", "Fjord", "Gale", "Heath", "Iris",
         "Juniper", "Kestrel", "Lumen", "Moss", "Nettle", "Ochre", "Pike", "Quill", "Rook", "Sable", "Tarn",
         "Umber", "Vale"]
EVEN_DX = [-1, 1, -1, 0, -1, 0]
ODD_DX = [-1, 1, 0, 1, 0, 1]
DY = [0, 0, -1, -1, 1, 1]
OWNED_SHIFT = [-1, 0, -1, -1, 2, 4]
OPPOSITE = [1, 0, 5, 4, 3, 2]
MOVE_COST = [-1, 1, 2, 2, -1]


def credentials(i):
    if i == 0:
        return "georg", "seedpw-1"
    if i == 1:
        return "opponent", "seedpw-2222"
    return NAMES[i].lower(), f"seedpw-{i + 1:04d}"


class Session:
    def __init__(self, base):
        self.base = base
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(self, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, headers={"content-type": "application/json"})
        with self.opener.open(req, timeout=30) as res:
            return res.read()


class World:
    def __init__(self, session, meta):
        self.w, self.h = meta["width"], meta["height"]
        self.terrain = bytearray(self.w * self.h)
        self.edges = bytearray(self.w * self.h)
        for cy in range(meta["chunksY"]):
            for cx in range(meta["chunksX"]):
                raw = session.request(f"/world/chunks/{cx}/{cy}")
                assert struct.unpack(">4i", raw[:16])[3] == 2
                for ly in range(64):
                    y = cy * 64 + ly
                    if y >= self.h:
                        break
                    for lx in range(64):
                        x = cx * 64 + lx
                        if x >= self.w:
                            break
                        at = 16 + (ly * 64 + lx) * 4
                        self.terrain[y * self.w + x] = raw[at]
                        self.edges[y * self.w + x] = raw[at + 3]

    def neighbours(self, hex_id):
        x, y = hex_id % self.w, hex_id // self.w
        dxs = ODD_DX if y % 2 else EVEN_DX
        for d in range(6):
            nx, ny = x + dxs[d], y + DY[d]
            if 0 <= nx < self.w and 0 <= ny < self.h:
                yield d, ny * self.w + nx

    def river_between(self, a, d, b):
        if OWNED_SHIFT[d] >= 0:
            return (self.edges[a] >> OWNED_SHIFT[d]) & 3 == 1
        return (self.edges[b] >> OWNED_SHIFT[OPPOSITE[d]]) & 3 == 1

    def walk(self, start, goal, steps):
        """Breadth-first over passable land; the reachable hex nearest `goal` within `steps`."""
        prev = {start: None}
        depth = {start: 0}
        queue = collections.deque([start])
        gx, gy = goal % self.w, goal // self.w
        best, best_d = start, 1e18
        while queue:
            cur = queue.popleft()
            x, y = cur % self.w, cur // self.w
            dist = (x - gx) ** 2 + (y - gy) ** 2
            if dist < best_d:
                best, best_d = cur, dist
            if depth[cur] >= steps:
                continue
            for d, n in self.neighbours(cur):
                if n in prev or MOVE_COST[self.terrain[n]] < 0 or self.river_between(cur, d, n):
                    continue
                prev[n] = cur
                depth[n] = depth[cur] + 1
                queue.append(n)
        path = []
        while best != start:
            path.append(best)
            best = prev[best]
        return path[::-1]


def main():
    base, count = sys.argv[1], int(sys.argv[2])
    world = None
    for i in range(count):
        user, password = credentials(i)
        s = Session(base)
        s.request("/auth/login", {"username": user, "password": password})
        meta = json.loads(s.request("/world/meta"))
        if world is None:
            world = World(s, meta)
        me = meta["me"]
        army = me["armies"][0]
        centre = (world.h // 2) * world.w + world.w // 2
        away = 2 * army["hex"] - centre  # mirrored through the capital: away from the middle
        away = max(0, min(world.w * world.h - 1, away))
        orders = []
        extra = [0, 60, 130, 210, 320, 30][i % 6]
        if extra:
            orders.append({"type": "reinforce", "armyId": army["id"], "amount": extra})
        post = world.walk(army["hex"], away, 12)
        if post:
            orders.append({"type": "garrison", "hex": post[-1], "strength": 40 + 20 * (i % 3)})
        march = world.walk(army["hex"], centre, 10)
        if march:
            orders.append({"type": "move", "armyId": army["id"], "path": march})
        try:
            print(user, json.loads(s.request("/orders", orders)), [o["type"] for o in orders], flush=True)
        except urllib.error.HTTPError as e:
            print(user, "refused", e.code, e.read()[:300], flush=True)
        # The backend allows ten logins a minute from one address.
        time.sleep(6.5)


if __name__ == "__main__":
    main()
