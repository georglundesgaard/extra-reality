package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class MapGenTest {
    @Test fun `same seed reproduces the same continent`() {
        val a = MapGen.generate(42L, 200, 140)
        val b = MapGen.generate(42L, 200, 140)
        assertContentEquals(a.terrain, b.terrain)
    }

    @Test fun `land fraction is plausible and edges are ocean`() {
        val s = MapGen.generate(42L, 200, 140)
        val land = s.terrain.count { it.toInt() != Terrain.WATER }
        assertTrue(land in (s.size * 25 / 100)..(s.size * 65 / 100),
                   "land fraction ${land * 100 / s.size}%")
        for (x in 0 until 200) {
            assertTrue(s.terrain[Hexes.id(x, 0, 200)].toInt() == Terrain.WATER)
            assertTrue(s.terrain[Hexes.id(x, 139, 200)].toInt() == Terrain.WATER)
        }
    }

    @Test fun `all terrain types occur on a large map`() {
        val s = MapGen.generate(7L, 400, 280)
        val present = s.terrain.map { it.toInt() }.toSet()
        assertTrue(present.containsAll(setOf(0, 1, 2, 3, 4)))
    }

    // --- Round 7 Task 1: ridges and passes -------------------------------------------------
    //
    // The spec's shape (§1): mountains form RANGES with passes, not blobs, so a front has a
    // reason to sit somewhere. Asserted over a batch of seeds rather than one, because a
    // generator that happens to please seed 42 is not a generator.

    /** Round-7 tuning: mountains impassable (Task 2's default, stated here so Task 1 stands alone). */
    private val ridged = Tuning(terrainMoveCost = intArrayOf(-1, 1, 2, 2, -1))

    private fun worlds(): List<Triple<Long, Int, Int>> =
        (1L..20L).map { Triple(it, 200, 140) } + listOf(1337L, 20260907L, 42L).map { Triple(it, 500, 350) }

    private fun mountainHexes(s: WorldState): List<Int> =
        (0 until s.size).filter { s.terrain[it].toInt() == Terrain.MOUNTAIN }

    @Test fun `mountains form ranges, never lone blobs`() {
        val out = IntArray(6)
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            val mountains = mountainHexes(s)
            for (m in mountains) {
                val n = Hexes.neighbors(m, w, h, out)
                val touching = (0 until n).count { s.terrain[out[it]].toInt() == Terrain.MOUNTAIN }
                assertTrue(touching >= 1, "seed $seed ${w}x$h: lone mountain at $m")
            }
            // One-to-two hexes wide along each ridge walk, so the total tracks ridges x length.
            val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
            val ridges = maxOf(1, land * ridged.ridgesPer10kLand / 10_000)
            val nominal = ridges * ridged.ridgeLength * 1.5
            assertTrue(
                mountains.size >= (0.5 * nominal).toInt() && mountains.size <= (1.5 * nominal).toInt(),
                "seed $seed ${w}x$h: ${mountains.size} mountains outside [${(0.5 * nominal).toInt()}, ${(1.5 * nominal).toInt()}]",
            )
        }
    }

    @Test fun `every mountain has a pass within reach`() {
        val out = IntArray(6)
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            // BFS over mountain+hills from every "pass" hex at once: a HILLS hex touching a
            // mountain is a way through the wall. Multi-source, so the distance recorded at each
            // mountain is the distance to its NEAREST pass.
            val dist = IntArray(s.size) { -1 }
            val queue = IntArray(s.size)
            var tail = 0
            for (i in 0 until s.size) {
                if (s.terrain[i].toInt() != Terrain.HILLS) continue
                val n = Hexes.neighbors(i, w, h, out)
                if ((0 until n).none { s.terrain[out[it]].toInt() == Terrain.MOUNTAIN }) continue
                dist[i] = 0
                queue[tail++] = i
            }
            var head = 0
            while (head < tail) {
                val hex = queue[head++]
                val n = Hexes.neighbors(hex, w, h, out)
                for (i in 0 until n) {
                    val nb = out[i]
                    val terrain = s.terrain[nb].toInt()
                    if (dist[nb] != -1) continue
                    if (terrain != Terrain.MOUNTAIN && terrain != Terrain.HILLS) continue
                    dist[nb] = dist[hex] + 1
                    queue[tail++] = nb
                }
            }
            for (m in mountainHexes(s)) {
                assertTrue(
                    dist[m] in 0..ridged.passSpacing,
                    "seed $seed ${w}x$h: mountain $m is ${dist[m]} from the nearest pass",
                )
            }
        }
    }

    // Spec §1 step 3: a pass every passSpacing hexes AND wherever a ridge touches the coast. The
    // coast road is the one route a narrow continent has, and the traversability repair does not
    // protect it — the repair opens whatever gap is widest, which may be miles inland. Reviewed on
    // PR #657: 16 of 27 shore-adjacent mountain runs had no door at the water.
    @Test fun `every run of mountain along the shore has a door at the water`() {
        val out = IntArray(6)
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            fun onShore(hex: Int): Boolean {
                val n = Hexes.neighbors(hex, w, h, out)
                return (0 until n).any { s.terrain[out[it]].toInt() == Terrain.WATER }
            }

            // Connected runs of shore-adjacent mountain, walked over mountain neighbours.
            val seen = BooleanArray(s.size)
            val queue = IntArray(s.size)
            for (start in 0 until s.size) {
                if (seen[start] || s.terrain[start].toInt() != Terrain.MOUNTAIN || !onShore(start)) continue
                var head = 0
                var tail = 0
                seen[start] = true
                queue[tail++] = start
                var hasDoor = false
                val run = ArrayList<Int>()
                while (head < tail) {
                    val hex = queue[head++]
                    run.add(hex)
                    // Copied out of the shared buffer first: onShore() below writes into `out`,
                    // so iterating it directly reads whichever hex was inspected last. That bug
                    // reported a door-less wall on seed 10 that had a perfectly good door.
                    val n = Hexes.neighbors(hex, w, h, out)
                    val around = IntArray(n) { out[it] }
                    for (nb in around) {
                        // A door: hills on the shore, touching this wall.
                        if (s.terrain[nb].toInt() == Terrain.HILLS && onShore(nb)) hasDoor = true
                        if (seen[nb] || s.terrain[nb].toInt() != Terrain.MOUNTAIN || !onShore(nb)) continue
                        seen[nb] = true
                        queue[tail++] = nb
                    }
                }
                assertTrue(hasDoor, "seed $seed ${w}x$h: shore wall of ${run.size} hexes at $start has no door")
            }
        }
    }

    @Test fun `every landmass stays one traversable region`() {
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            // Landmasses the OLD way — "not water" — so the comparison is between "how many
            // islands are there" and "how many places can an army get stuck".
            val landmasses = floodCount(s) { it != Terrain.WATER }
            val regions = Traversal.sizes(Traversal.regions(s, ridged)).count { it > 0 }
            assertTrue(regions == landmasses, "seed $seed ${w}x$h: $regions regions over $landmasses landmasses")
        }
    }

    @Test fun `ridges are deterministic`() {
        for ((seed, w, h) in worlds()) {
            assertContentEquals(
                MapGen.generate(seed, w, h, ridged).terrain,
                MapGen.generate(seed, w, h, ridged).terrain,
                "seed $seed ${w}x$h",
            )
        }
    }

    /** Connected components over hexes whose terrain satisfies `keep`. */
    private fun floodCount(s: WorldState, keep: (Int) -> Boolean): Int {
        val seen = BooleanArray(s.size)
        val queue = IntArray(s.size)
        val out = IntArray(6)
        var components = 0
        for (start in 0 until s.size) {
            if (seen[start] || !keep(s.terrain[start].toInt())) continue
            components++
            seen[start] = true
            var head = 0
            var tail = 0
            queue[tail++] = start
            while (head < tail) {
                val hex = queue[head++]
                val n = Hexes.neighbors(hex, s.width, s.height, out)
                for (i in 0 until n) {
                    val nb = out[i]
                    if (seen[nb] || !keep(s.terrain[nb].toInt())) continue
                    seen[nb] = true
                    queue[tail++] = nb
                }
            }
        }
        return components
    }
    // --- Round 7 Task 3: cities ------------------------------------------------------------
    //
    // Spec §2: cities are the prize hexes, hidden until found. Placement has to be worth finding
    // — inland, spaced, on ground an army can reach — and it has to be the same on every run of a
    // seed, because "same seed, same Karsk in the same place" is what makes a map a place.

    /** BFS distance from every hex to the nearest WATER, for the coast-distance rule. */
    private fun coastDistance(s: WorldState): IntArray {
        val dist = IntArray(s.size) { -1 }
        val queue = IntArray(s.size)
        var head = 0
        var tail = 0
        for (i in 0 until s.size) if (s.terrain[i].toInt() == Terrain.WATER) { dist[i] = 0; queue[tail++] = i }
        val out = IntArray(6)
        while (head < tail) {
            val hex = queue[head++]
            val n = Hexes.neighbors(hex, s.width, s.height, out)
            for (i in 0 until n) {
                val nb = out[i]
                if (dist[nb] != -1) continue
                dist[nb] = dist[hex] + 1
                queue[tail++] = nb
            }
        }
        return dist
    }

    /**
     * The density is a CAP, and the spacing is a guarantee — so the count is "as many as the
     * tuning asks for, or as many as the map has room for, whichever is smaller".
     *
     * The plan asked for `land * citiesPer10kLand / 10_000` ±1 on every world in the batch, and
     * that is unreachable on the 200x140 maps: at `citySpacing` 18 both between cities and from
     * the coast, a small continent's inland region physically holds about seven of them (measured:
     * seed 1 fits 7 of 10, seed 7 fits 5 of 9). The production-sized 500x350 maps hit the density
     * exactly (65/65, 66/66), which is asserted below. So the honest test of the ALGORITHM is that
     * it never exceeds the target and never stops early — a shortfall must be the map's, not the
     * greedy walk's, which is what the maximality check pins.
     */
    @Test fun `cities are placed up to the tuned density, and never more`() {
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
            val want = land * ridged.citiesPer10kLand / 10_000
            assertTrue(s.cities.size <= want, "seed $seed ${w}x$h: ${s.cities.size} cities exceeds the target $want")

            if (w >= 500) {
                assertEquals(want, s.cities.size, "seed $seed ${w}x$h: a full-size map should hold the tuned density")
            }
        }
    }

    @Test fun `a map short of the density is full, not lazily packed`() {
        val coastByWorld = HashMap<Long, IntArray>()
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
            val want = land * ridged.citiesPer10kLand / 10_000
            if (s.cities.size >= want) continue

            val coast = coastByWorld.getOrPut(seed) { coastDistance(s) }
            for (hex in 0 until s.size) {
                val terrain = s.terrain[hex].toInt()
                val candidate = (terrain == Terrain.PLAINS || terrain == Terrain.FOREST || terrain == Terrain.HILLS) &&
                    Traversal.isTraversable(s, ridged, hex) && coast[hex] >= ridged.citySpacing
                if (!candidate) continue
                assertTrue(
                    s.cities.any { Hexes.distance(it.hex, hex, w) < ridged.citySpacing },
                    "seed $seed ${w}x$h: hex $hex could still have taken a city (${s.cities.size} of $want placed)"
                )
            }
        }
    }

    @Test fun `no city stands on water or in the mountains`() {
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            for (c in s.cities) {
                val terrain = s.terrain[c.hex].toInt()
                assertTrue(
                    terrain == Terrain.PLAINS || terrain == Terrain.FOREST || terrain == Terrain.HILLS,
                    "seed $seed: city ${c.name} on terrain $terrain at ${c.hex}"
                )
            }
        }
    }

    @Test fun `cities keep their distance from each other and from the coast`() {
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            val coast = coastDistance(s)
            for (a in s.cities) {
                assertTrue(
                    coast[a.hex] >= ridged.citySpacing,
                    "seed $seed: ${a.name} is ${coast[a.hex]} hexes from water, wanted ${ridged.citySpacing}"
                )
                for (b in s.cities) {
                    if (a.id >= b.id) continue
                    val d = Hexes.distance(a.hex, b.hex, w)
                    assertTrue(d >= ridged.citySpacing, "seed $seed: ${a.name} and ${b.name} are $d apart")
                }
            }
        }
    }

    @Test fun `every city on a map has its own name, and an army could walk to it`() {
        for ((seed, w, h) in worlds()) {
            val s = MapGen.generate(seed, w, h, ridged)
            assertEquals(s.cities.size, s.cities.map { it.name }.toSet().size, "seed $seed: duplicate city name")
            assertEquals(s.cities.size, s.cities.map { it.id }.toSet().size, "seed $seed: duplicate city id")
            assertEquals((1..s.cities.size).toList(), s.cities.map { it.id }, "seed $seed: ids are not 1-based placement order")
            for (c in s.cities) {
                assertTrue(Traversal.isTraversable(s, ridged, c.hex), "seed $seed: ${c.name} sits where no army can stand")
                assertFalse(c.discovered, "seed $seed: ${c.name} starts discovered")
            }
        }
    }

    @Test fun `the same seed puts the same cities in the same places`() {
        for ((seed, w, h) in worlds().take(6)) {
            val a = MapGen.generate(seed, w, h, ridged)
            val b = MapGen.generate(seed, w, h, ridged)
            assertEquals(
                a.cities.map { Triple(it.id, it.name, it.hex) },
                b.cities.map { Triple(it.id, it.name, it.hex) },
                "seed $seed ${w}x$h"
            )
        }
    }

}
