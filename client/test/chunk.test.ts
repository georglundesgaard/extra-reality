import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, chunkId, decodeChunk, edgeBetween, expandDirty, neighborsOddR } from "../src/chunk";

function sample(): ArrayBuffer {
  const buf = new ArrayBuffer(12 + CHUNK_SIZE * CHUNK_SIZE * 3);
  const dv = new DataView(buf);
  dv.setInt32(0, 2); dv.setInt32(4, 1); dv.setInt32(8, 99);
  const local = (3 * CHUNK_SIZE + 5) * 3 + 12;   // hex (5,3) in-chunk
  new Uint8Array(buf).set([3, 4, 200], local);   // hills, empire 4, control 200
  return buf;
}

describe("decodeChunk", () => {
  it("decodes header and planes", () => {
    const c = decodeChunk(sample());
    expect([c.cx, c.cy, c.tick]).toEqual([2, 1, 99]);
    const i = 3 * CHUNK_SIZE + 5;
    expect(c.terrain[i]).toBe(3);
    expect(c.owner[i]).toBe(4);
    expect(c.control[i]).toBe(200);
    expect(c.terrain.length).toBe(CHUNK_SIZE * CHUNK_SIZE);
  });
  it("throws on truncated buffer", () => {
    expect(() => decodeChunk(new ArrayBuffer(100))).toThrow();
  });
  it("chunkId matches server layout", () => {
    expect(chunkId(1, 2, 19)).toBe(2 * 19 + 1);
  });
});

// Same expectations as sim/src/test/kotlin/er/sim/HexesTest.kt on a 10x8 grid.
describe("neighborsOddR", () => {
  const w = 10;
  const h = 8;
  const id = (x: number, y: number): number => y * w + x;

  it("even row: NW/NE use x-1,x", () => {
    const neighbors = new Set(neighborsOddR(id(4, 2), w, h));
    expect(neighbors).toEqual(
      new Set([
        id(3, 2), id(5, 2), // W, E
        id(3, 1), id(4, 1), // NW, NE
        id(3, 3), id(4, 3) // SW, SE
      ])
    );
  });

  it("odd row: NW/NE use x,x+1", () => {
    const neighbors = new Set(neighborsOddR(id(4, 3), w, h));
    expect(neighbors).toEqual(
      new Set([
        id(3, 3), id(5, 3), // W, E
        id(4, 2), id(5, 2), // NW, NE
        id(4, 4), id(5, 4) // SW, SE
      ])
    );
  });

  it("corner hex clips out-of-bounds neighbors", () => {
    const neighbors = neighborsOddR(id(0, 0), w, h);
    expect(neighbors.length).toBe(2); // E and SE only
  });
});

describe("expandDirty", () => {
  // 4x3 chunk grid.
  const chunksX = 4;
  const chunksY = 3;

  it("interior chunk: id + all 8 neighbors (9 total)", () => {
    const interior = chunkId(1, 1, chunksX); // (1,1) has neighbors on every side
    const result = expandDirty(interior, chunksX, chunksY);
    expect(new Set(result)).toEqual(
      new Set([
        chunkId(0, 0, chunksX), chunkId(1, 0, chunksX), chunkId(2, 0, chunksX),
        chunkId(0, 1, chunksX), chunkId(1, 1, chunksX), chunkId(2, 1, chunksX),
        chunkId(0, 2, chunksX), chunkId(1, 2, chunksX), chunkId(2, 2, chunksX)
      ])
    );
    expect(result.length).toBe(9);
  });

  it("corner chunk: id + 3 neighbors (4 total)", () => {
    const corner = chunkId(0, 0, chunksX);
    const result = expandDirty(corner, chunksX, chunksY);
    expect(new Set(result)).toEqual(
      new Set([
        chunkId(0, 0, chunksX), chunkId(1, 0, chunksX),
        chunkId(0, 1, chunksX), chunkId(1, 1, chunksX)
      ])
    );
    expect(result.length).toBe(4);
  });

  it("edge chunk: id + 5 neighbors (6 total)", () => {
    const edge = chunkId(1, 0, chunksX); // top edge, not a corner
    const result = expandDirty(edge, chunksX, chunksY);
    expect(new Set(result)).toEqual(
      new Set([
        chunkId(0, 0, chunksX), chunkId(1, 0, chunksX), chunkId(2, 0, chunksX),
        chunkId(0, 1, chunksX), chunkId(1, 1, chunksX), chunkId(2, 1, chunksX)
      ])
    );
    expect(result.length).toBe(6);
  });
});

/**
 * Round-8 Task 4: the chunk grows a fourth byte for the edge plane and a version word.
 *
 * Both versions decode for the whole deploy window — a client refreshed before its server is
 * still a client, and a decoder that only understood the new shape would blank the map for
 * everyone between the two deploys.
 */
describe("chunk codec v1 and v2 (round 8)", () => {
  const HEXES = CHUNK_SIZE * CHUNK_SIZE;

  const v1Buffer = (): ArrayBuffer => {
    const buf = new ArrayBuffer(12 + HEXES * 3);
    const dv = new DataView(buf);
    dv.setInt32(0, 2);
    dv.setInt32(4, 1);
    dv.setInt32(8, 77);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < HEXES; i++) {
      bytes[12 + i * 3] = 1;
      bytes[12 + i * 3 + 1] = 3;
      bytes[12 + i * 3 + 2] = 200;
    }
    return buf;
  };

  const v2Buffer = (edgeAt: (i: number) => number): ArrayBuffer => {
    const buf = new ArrayBuffer(16 + HEXES * 4);
    const dv = new DataView(buf);
    dv.setInt32(0, 2);
    dv.setInt32(4, 1);
    dv.setInt32(8, 77);
    dv.setInt32(12, 2);
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < HEXES; i++) {
      bytes[16 + i * 4] = 1;
      bytes[16 + i * 4 + 1] = 3;
      bytes[16 + i * 4 + 2] = 200;
      bytes[16 + i * 4 + 3] = edgeAt(i);
    }
    return buf;
  };

  it("reads a v1 chunk exactly as before, with no edges anywhere", () => {
    const chunk = decodeChunk(v1Buffer());
    expect(chunk.cx).toBe(2);
    expect(chunk.cy).toBe(1);
    expect(chunk.tick).toBe(77);
    expect(chunk.terrain[0]).toBe(1);
    expect(chunk.owner[0]).toBe(3);
    expect(chunk.control[0]).toBe(200);
    expect(chunk.edges.length).toBe(HEXES);
    expect([...chunk.edges].every((e) => e === 0)).toBe(true);
  });

  it("reads a v2 chunk's edge plane", () => {
    const chunk = decodeChunk(v2Buffer((i) => (i === 5 ? 0b010001 : 0)));
    expect(chunk.terrain[0]).toBe(1);
    expect(chunk.control[0]).toBe(200);
    expect(chunk.edges[5]).toBe(0b010001);
    expect(chunk.edges[6]).toBe(0);
  });

  it("refuses a length it cannot explain, naming both shapes it knows", () => {
    const message = (() => {
      try {
        decodeChunk(new ArrayBuffer(999));
        return "";
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(message).toContain("999");
    expect(message).toContain(String(12 + HEXES * 3));
    expect(message).toContain(String(16 + HEXES * 4));
  });
});

/** Mirrors the sim's Hexes.edgeBetween: each hex owns E, SW and SE; the rest are the neighbour's. */
describe("edgeBetween on the client (round 8)", () => {
  const WIDTH = 10;
  const HEIGHT = 10;
  it("reads one edge from whichever side asks, on both row parities", () => {
    // Even row (y=2) and odd row (y=3): the odd-r stagger changes which neighbour is which, and a
    // mirror that got the direction table wrong would answer for a different edge one way round.
    for (const y of [2, 3]) {
      const a = y * WIDTH + 4;
      const b = y * WIDTH + 5; // due east of a, which a owns
      const edges = new Map<number, number>([[a, 0b01]]); // river on a's E slot
      const edgesAt = (hex: number): number | null => edges.get(hex) ?? 0;

      expect(edgeBetween(a, b, WIDTH, HEIGHT, edgesAt)).toBe(1);
      expect(edgeBetween(b, a, WIDTH, HEIGHT, edgesAt)).toBe(1);
    }
  });

  /**
   * Spec §3's tables, written out here rather than imported from the module under test.
   *
   * The test above exercises ONE entry of each: a river on `a`'s E slot, read from both sides.
   * Swapping `OPPOSITE`'s NW/NE (`[1,0,4,5,3,2]`) or `OWNED_SHIFT`'s SW/SE (`[-1,0,-1,-1,4,2]`)
   * left the whole client suite green (review on PR #676), while the sim's EdgePlaneTest catches
   * both — and Task 5's pathfinder routes armies on this function. Importing the constants to
   * check them would let a wrong table agree with itself, so the expected owner and bit offset are
   * restated from the spec, and so is the neighbour arithmetic that finds each hex.
   */
  const DIRECTIONS = ["W", "E", "NW", "NE", "SW", "SE"] as const;
  /** Odd-r offset step to each neighbour: [dx on an even row, dx on an odd row, dy]. */
  const STEP: Record<(typeof DIRECTIONS)[number], readonly [number, number, number]> = {
    W: [-1, -1, 0],
    E: [1, 1, 0],
    NW: [-1, 0, -1],
    NE: [0, 1, -1],
    SW: [-1, 0, 1],
    SE: [0, 1, 1]
  };
  /** Who stores the edge and at which bit offset: a hex owns E (0–1), SW (2–3) and SE (4–5), and
   *  borrows the other three from the neighbour, filed there under the direction pointing back. */
  const SLOT: Record<(typeof DIRECTIONS)[number], { readonly on: "a" | "b"; readonly shift: number }> = {
    E: { on: "a", shift: 0 },
    SW: { on: "a", shift: 2 },
    SE: { on: "a", shift: 4 },
    W: { on: "b", shift: 0 }, // the neighbour's own E
    NE: { on: "b", shift: 2 }, // the neighbour's own SW
    NW: { on: "b", shift: 4 } // the neighbour's own SE
  };

  const neighbourOf = (hex: number, dir: (typeof DIRECTIONS)[number]): number => {
    const x = hex % WIDTH;
    const y = Math.floor(hex / WIDTH);
    const [evenDx, oddDx, dy] = STEP[dir];
    return (y + dy) * WIDTH + x + (y % 2 === 0 ? evenDx : oddDx);
  };

  it("puts each of the six edges in the slot the spec names, on both row parities", () => {
    for (const y of [2, 3]) {
      const a = y * WIDTH + 4;
      for (const dir of DIRECTIONS) {
        const b = neighbourOf(a, dir);
        const slot = SLOT[dir];
        const owner = slot.on === "a" ? a : b;
        const edgesAt = (hex: number): number | null => (hex === owner ? 0b01 << slot.shift : 0);

        expect(edgeBetween(a, b, WIDTH, HEIGHT, edgesAt), `row ${y}, ${dir}, a→b`).toBe(1);
        expect(edgeBetween(b, a, WIDTH, HEIGHT, edgesAt), `row ${y}, ${dir}, b→a`).toBe(1);

        // And nothing else moved: one bit in one slot is one edge, not two. Checked from both
        // hexes, because a table that borrows the wrong direction still answers for a real edge of
        // somebody — it just answers for the wrong one.
        //
        // The pair to skip is the a–b EDGE, identified by the hexes rather than by the direction
        // name: `a`'s W and `b`'s E are two names for the one edge under test, so excluding by
        // name would assert that the edge just set reads as absent from the other side.
        for (const other of DIRECTIONS) {
          const fromA = neighbourOf(a, other);
          const fromB = neighbourOf(b, other);
          if (fromA !== b) {
            expect(edgeBetween(a, fromA, WIDTH, HEIGHT, edgesAt), `row ${y}, ${dir} spilled onto a's ${other}`).toBe(0);
          }
          if (fromB !== a) {
            expect(edgeBetween(b, fromB, WIDTH, HEIGHT, edgesAt), `row ${y}, ${dir} spilled onto b's ${other}`).toBe(0);
          }
        }
      }
    }
  });

  it("answers 'none' for hexes that do not touch", () => {
    const edgesAt = (): number | null => 0;
    expect(edgeBetween(0, 55, WIDTH, HEIGHT, edgesAt)).toBe(0);
  });

  it("answers 'none' when the owning side is not loaded, rather than guessing", () => {
    // A chunk the player has not scrolled to yet says null, and "I do not know" must read as "no
    // wall": a pathfinder that treated unknown as blocked would refuse routes across the seam.
    const a = 2 * WIDTH + 4;
    const b = 2 * WIDTH + 5;
    expect(edgeBetween(a, b, WIDTH, HEIGHT, () => null)).toBe(0);
  });
});
