export const CHUNK_SIZE = 64;

export interface Chunk {
  cx: number;
  cy: number;
  tick: number;
  terrain: Uint8Array;
  owner: Uint8Array;
  control: Uint8Array;
  /** Round 8's edge plane, one byte per hex packing the three edges that hex owns. All zero when
   *  the server that sent this chunk predates the plane — "no rivers" is the honest reading. */
  edges: Uint8Array;
}

/** The v1 chunk: 12-byte header, three bytes a hex. */
const V1_LENGTH = 12 + CHUNK_SIZE * CHUNK_SIZE * 3;
/** The v2 chunk (round 8): a version word in the header, four bytes a hex. */
const V2_LENGTH = 16 + CHUNK_SIZE * CHUNK_SIZE * 4;

/**
 * Decodes a chunk of either shipped version.
 *
 * BOTH, for the whole deploy window: a client refreshed before its server is still a client, and a
 * decoder that understood only the new shape would blank the map for everyone between the two
 * deploys. The length is what distinguishes them — the v1 header has no version word to read, so
 * there is nothing else it could be.
 */
export function decodeChunk(buf: ArrayBuffer): Chunk {
  if (buf.byteLength !== V1_LENGTH && buf.byteLength !== V2_LENGTH) {
    throw new Error(
      `Invalid chunk buffer length: ${buf.byteLength}, expected ${V1_LENGTH} (v1) or ${V2_LENGTH} (v2)`
    );
  }
  const v2 = buf.byteLength === V2_LENGTH;

  const dv = new DataView(buf);
  const cx = dv.getInt32(0, false); // big-endian
  const cy = dv.getInt32(4, false); // big-endian
  const tick = dv.getInt32(8, false); // big-endian

  const terrain = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
  const owner = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
  const control = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
  const edges = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);

  const data = new Uint8Array(buf, v2 ? 16 : 12);
  let dataIdx = 0;
  for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
    terrain[i] = data[dataIdx++];
    owner[i] = data[dataIdx++];
    control[i] = data[dataIdx++];
    if (v2) edges[i] = data[dataIdx++];
  }

  return { cx, cy, tick, terrain, owner, control, edges };
}

// Pointy-top hexes, odd-r offset coordinates. Ported from the sim's
// er.sim.Hexes.neighbors (see sim/src/main/kotlin/er/sim/Hexes.kt) so the
// client can replicate the same adjacency rules for path validation.
const EVEN_ROW_DX = [-1, 1, -1, 0, -1, 0]; // W, E, NW, NE, SW, SE
const ODD_ROW_DX = [-1, 1, 0, 1, 0, 1];
const NEIGHBOR_DY = [0, 0, -1, -1, 1, 1];

/** Bit offset within a hex's edge byte for each direction it owns; -1 for the three it borrows. */
const OWNED_SHIFT = [-1, 0, -1, -1, 2, 4];
/** The direction that points back: W↔E, NW↔SE, NE↔SW. */
const OPPOSITE = [1, 0, 5, 4, 3, 2];

/**
 * The state of the edge `a` and `b` share — `0` none, `1` river, `2` bridge — mirroring the sim's
 * `Hexes.edgeBetween` (round-8 spec §3).
 *
 * `edgesAt` returns a hex's edge byte, or **null when that hex's chunk is not loaded**. Unknown
 * reads as "no wall": a pathfinder that treated not-yet-scrolled-to ground as blocked would refuse
 * routes across a chunk seam for a reason that is about the client's memory, not about the world.
 *
 * Ported rather than shared because the sim is Kotlin — the same reason `neighborsOddR` above is a
 * port. The two tables are the whole of the rule, and both sides' tests pin them.
 */
export function edgeBetween(
  a: number,
  b: number,
  width: number,
  height: number,
  edgesAt: (hex: number) => number | null
): number {
  const x = a % width;
  const y = Math.floor(a / width);
  const dxs = y % 2 === 0 ? EVEN_ROW_DX : ODD_ROW_DX;

  let direction = -1;
  for (let d = 0; d < 6; d++) {
    const nx = x + dxs[d];
    const ny = y + NEIGHBOR_DY[d];
    if (nx >= 0 && nx < width && ny >= 0 && ny < height && ny * width + nx === b) {
      direction = d;
      break;
    }
  }
  if (direction < 0) return 0;

  // `a` owns E, SW and SE outright; the other three belong to the neighbour, filed under the
  // direction pointing back.
  const ownsIt = OWNED_SHIFT[direction] >= 0;
  const owner = ownsIt ? a : b;
  const shift = ownsIt ? OWNED_SHIFT[direction] : OWNED_SHIFT[OPPOSITE[direction]];

  const byte = edgesAt(owner);
  if (byte === null) return 0;
  return (byte >> shift) & 0b11;
}

export function chunkId(cx: number, cy: number, chunksX: number): number {
  return cy * chunksX + cx;
}

/**
 * `id` plus its up-to-8 orthogonal/diagonal neighbors on the `chunksX`x`chunksY` grid of
 * *chunks* (not hexes — contrast neighborsOddR below, which is the odd-r hex-grid neighborhood
 * used for gameplay adjacency). Out-of-bounds neighbors are excluded, so a corner chunk yields 4
 * ids, an edge chunk 6, and an interior chunk 9.
 *
 * Used by map.ts to find every chunk texture that could be affected by chunk `id`'s content
 * changing: far-mode front-darkening (isFrontHex) reads a hex's neighbors, which can sit in an
 * adjacent chunk, so a front moving across a chunk seam can make a *neighboring* chunk's
 * already-baked texture stale even though that neighbor's own data didn't change.
 */
export function expandDirty(id: number, chunksX: number, chunksY: number): number[] {
  const cx = id % chunksX;
  const cy = Math.floor(id / chunksX);

  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx >= 0 && nx < chunksX && ny >= 0 && ny < chunksY) {
        out.push(chunkId(nx, ny, chunksX));
      }
    }
  }
  return out;
}

/** Neighbors of `hex` on a `width`x`height` odd-r grid, clipped to bounds. */
export function neighborsOddR(hex: number, width: number, height: number): number[] {
  const x = hex % width;
  const y = Math.floor(hex / width);
  const dxs = y % 2 === 0 ? EVEN_ROW_DX : ODD_ROW_DX;

  const out: number[] = [];
  for (let d = 0; d < 6; d++) {
    const nx = x + dxs[d];
    const ny = y + NEIGHBOR_DY[d];
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
      out.push(ny * width + nx);
    }
  }
  return out;
}
