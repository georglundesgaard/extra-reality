-- The world generation (issue #328): a random per-database identity for chunk cache keys.
-- Chunk responses are `immutable` and keyed on (tick, cx, cy); a database wipe restarts the tick
-- counter at 1 and re-traverses every number the previous world used, so a returning browser
-- would serve the OLD world's terrain from its own cache without ever revalidating. Seeding a
-- random generation ONCE per database makes two worlds' keys disjoint by construction — the
-- admin restart/regenerate path never needs it (it carries the tick counter over, monotonic),
-- but a wipe-and-reseed bypasses that path, which is exactly what happened on dev.
CREATE TABLE world_gen (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    gen BIGINT NOT NULL
);
INSERT INTO world_gen (id, gen) VALUES (1, floor(random() * 9007199254740991)::bigint);
