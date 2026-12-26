package er.sim

import java.util.SplittableRandom

/**
 * Deterministic value-noise continent generator.
 *
 * Pipeline per hex:
 *  1. Radial falloff from map center — pulls the edges toward ocean.
 *  2. 3-octave value noise (hand-rolled: integer lattice hashed with
 *     SplittableRandom(seed xor cellHash), bilinear interpolation) added to
 *     the falloff. Above threshold => land.
 *  3. On land, elevation bands from a second, independent noise channel:
 *     highest -> MOUNTAIN, high -> HILLS, mid -> FOREST patches (via a third,
 *     small-scale noise channel), rest -> PLAINS.
 *
 * No entities are placed; tick is always 0. Every value derives from `seed`
 * and hex coordinates only — no wall-clock or PRNG-without-seed calls.
 */
object MapGen {

    // Channel salts keep the three noise fields independent even though they
    // all derive from the same world seed.
    private const val LAND_SALT = -7046029254386353131L      // 0x9E3779B97F4A7C15
    private const val ELEVATION_SALT = -4417276706812531889L // 0xC2B2AE3D27D4EB4F
    private const val FOREST_SALT = 1609587929392839161L     // 0x165667B19E3779F9
    private const val RIDGE_SALT = 6364136223846793005L      // round 7: ridge starts and widening
    private const val CITY_SALT = -3750763034362895579L      // round 7: city placement shuffle

    /** How many times a ridge re-draws its start looking for room away from the ranges already
     *  laid. Bounded rather than exhaustive: on a crowded continent SOME overlap is honest, and a
     *  search that could not fail would loop forever on a map with no room left. */
    private const val START_SPREAD_ATTEMPTS = 24

    /** How many times one ridge may resume from fresh ground after boxing itself in. */
    private const val RIDGE_RESTARTS = 4

    fun generate(seed: Long, width: Int, height: Int, t: Tuning = Tuning()): WorldState =
        generateWithRivers(seed, width, height, t).first

    /**
     * The world plus the rivers as drawn (round-8 Task 2).
     *
     * The edge plane records where the water is but not which river put it there, and the
     * properties worth asserting — a course that reaches somewhere, a length worth planning
     * around, a bridge within reach along every stretch — are about the courses. This is the seam
     * the generation tests read them through; [generate] is what everything else calls.
     */
    fun generateWithRivers(
        seed: Long,
        width: Int,
        height: Int,
        t: Tuning = Tuning(),
    ): Pair<WorldState, List<Rivers.River>> {
        val s = WorldState.empty(width, height, seed)
        val elevations = DoubleArray(width * height)

        val cx = (width - 1) / 2.0
        val cy = (height - 1) / 2.0
        // Elliptical falloff normalized per-axis by half the map extent, so
        // every point on the map boundary (not just the corners) reaches
        // dist >= 1.0 and therefore falloff <= 0 -- edges are always ocean.
        val halfWidth = width / 2.0
        val halfHeight = height / 2.0

        for (y in 0 until height) {
            for (x in 0 until width) {
                val id = Hexes.id(x, y, width)

                val ndx = (x - cx) / halfWidth
                val ndy = (y - cy) / halfHeight
                val dist = kotlin.math.hypot(ndx, ndy) // 0 at center, >=1 at the boundary
                val falloff = 1.0 - dist // 1 at center, <=0 at/beyond the boundary

                val landNoise = octaveNoise(seed xor LAND_SALT, x, y, octaves = 3, baseFrequency = 0.06)
                val landValue = falloff * 0.75 + landNoise * 0.5 - 0.35

                if (landValue <= LAND_THRESHOLD) {
                    s.terrain[id] = Terrain.WATER.toByte()
                    continue
                }

                val elevationNoise = elevationAt(seed, x, y)
                // Blend in how far above the land threshold we are so land
                // near the continent's core tends to sit higher.
                val elevation = elevationNoise * 0.7 + (landValue - LAND_THRESHOLD) * 0.6

                s.terrain[id] = when {
                    elevation >= MOUNTAIN_THRESHOLD -> Terrain.MOUNTAIN.toByte()
                    elevation >= HILLS_THRESHOLD -> Terrain.HILLS.toByte()
                    else -> {
                        val forestNoise = octaveNoise(seed xor FOREST_SALT, x, y, octaves = 2, baseFrequency = 0.12)
                        if (forestNoise >= FOREST_THRESHOLD) Terrain.FOREST.toByte() else Terrain.PLAINS.toByte()
                    }
                }
                elevations[id] = elevation
            }
        }

        carveRidges(s, seed, t, elevations)
        placeCities(s, seed, t)
        // After the cities: a river is drawn over terrain that is already final, and a city placed
        // afterwards could not tell a bank from an island.
        val rivers = Rivers.carve(s, seed, t, elevations)
        return s to rivers
    }

    /**
     * Scatters the map's named places (round-7 spec §2).
     *
     * After the ridges, because a city may not sit in the mountains and the ridge pass is what
     * decides where those are — placing first would put prizes inside walls that were not there
     * yet.
     *
     * Candidates are inland, walkable ground: plains, forest or hills, traversable in THIS tuning,
     * and at least `citySpacing` from open water. The coast rule is the spec's "bias inland, so
     * cities are found by pushing in, not by walking the shore" — without it every city sits on
     * the first coastline a starting blanket touches and discovery costs nobody anything.
     *
     * Greedy over a seeded shuffle: shuffle so the map is not scanned in raster order (which would
     * march the cities across the north), greedy so spacing is a guarantee rather than an average.
     * Ids are 1-based placement order, which is also the order the snapshot writes them in.
     */
    private fun placeCities(s: WorldState, seed: Long, t: Tuning) {
        val coast = coastDistance(s)
        val candidates = (0 until s.size).filter { hex ->
            val terrain = s.terrain[hex].toInt()
            (terrain == Terrain.PLAINS || terrain == Terrain.FOREST || terrain == Terrain.HILLS) &&
                Traversal.isTraversable(s, t, hex) &&
                coast[hex] >= t.citySpacing
        }.toMutableList()
        if (candidates.isEmpty()) return

        val land = (0 until s.size).count { s.terrain[it].toInt() != Terrain.WATER }
        val wanted = land * t.citiesPer10kLand / 10_000
        if (wanted <= 0) return

        // Fisher-Yates from one seeded source: SplittableRandom over the candidate list, so the
        // order is a pure function of (seed, terrain) and two runs place the same cities.
        val rng = SplittableRandom(seed xor CITY_SALT)
        for (i in candidates.size - 1 downTo 1) {
            val j = rng.nextInt(i + 1)
            val tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp
        }

        val taken = HashSet<String>()
        for (hex in candidates) {
            if (s.cities.size >= wanted) break
            if (s.cities.any { Hexes.distance(it.hex, hex, s.width) < t.citySpacing }) continue

            // Uniqueness is the CALLER's rule (see CityNames): the generator is not injective, so
            // a taken name is redrawn from a far-away index until one is free. Two cities sharing
            // a name would make every later sentence about either ambiguous.
            val index = s.cities.size
            var k = 0
            var name = CityNames.generate(seed, index)
            while (!taken.add(name)) {
                k++
                name = CityNames.generate(seed, index + 1000 * k)
            }
            s.cities += City(id = s.cities.size + 1, name = name, hex = hex)
        }
    }

    /** BFS hops from every hex to the nearest water — how far inland a candidate really is. */
    private fun coastDistance(s: WorldState): IntArray {
        val dist = IntArray(s.size) { -1 }
        val queue = IntArray(s.size)
        var head = 0
        var tail = 0
        for (i in 0 until s.size) {
            if (s.terrain[i].toInt() == Terrain.WATER) {
                dist[i] = 0
                queue[tail++] = i
            }
        }
        val neighbors = IntArray(6)
        while (head < tail) {
            val hex = queue[head++]
            val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
            for (i in 0 until n) {
                val nb = neighbors[i]
                if (dist[nb] != -1) continue
                dist[nb] = dist[hex] + 1
                queue[tail++] = nb
            }
        }
        // A map with no water at all leaves every hex at -1; treat that as "as inland as it gets"
        // rather than as "on the coast", which would place no cities on a landlocked test map.
        for (i in 0 until s.size) if (dist[i] == -1) dist[i] = Int.MAX_VALUE
        return dist
    }

    /**
     * Turns the elevation bands' mountain BLOBS into ranges with passes (round-7 spec §1).
     *
     * A blob is a lump of high ground; a range is a line you have to go around, or through a gap.
     * Fronts form at gaps. So every mountain the bands produced is demoted first and the mountains
     * that remain are exactly the ones a ridge walk drew — which is what makes the shape a property
     * of this pass rather than of wherever the noise happened to peak.
     *
     * Every choice comes from `SplittableRandom(seed xor RIDGE_SALT xor i)` or from the elevation
     * field, so two runs of one seed draw the same ranges.
     */
    private fun carveRidges(s: WorldState, seed: Long, t: Tuning, elevations: DoubleArray) {
        for (i in 0 until s.size) {
            if (s.terrain[i].toInt() == Terrain.MOUNTAIN) s.terrain[i] = Terrain.HILLS.toByte()
        }

        val land = (0 until s.size).filter { s.terrain[it].toInt() != Terrain.WATER }
        if (land.isEmpty()) return
        val ridgeCount = maxOf(1, land.size * t.ridgesPer10kLand / 10_000)

        // Ridges start on high ground: the top decile of the elevation field, so a range sits
        // where the continent was already tall rather than across a plain.
        val starts = land.sortedByDescending { elevations[it] }.take(maxOf(1, land.size / 10))
        val neighbors = IntArray(6)

        // Where the ranges have already been laid, so the next one starts somewhere else. Without
        // this every ridge begins in the same top-decile cluster and they draw over each other:
        // measured, five ridges produced barely more mountain than two (148 hexes where the range
        // wanted 337). Spread starts are also the point of ranges — one wall per part of a coast.
        val chosenStarts = ArrayList<Int>(ridgeCount)

        for (i in 0 until ridgeCount) {
            val rng = SplittableRandom(seed xor RIDGE_SALT xor i.toLong())
            var startHex = starts[rng.nextInt(starts.size)]
            for (attempt in 0 until START_SPREAD_ATTEMPTS) {
                if (chosenStarts.none { Hexes.distance(it, startHex, s.width) < t.ridgeLength }) break
                startHex = starts[rng.nextInt(starts.size)]
            }
            chosenStarts.add(startHex)

            var current = startHex
            var previous = -1
            val onThisRidge = HashSet<Int>()
            // A ridge delivers its LENGTH, not its luck: a walk that boxes itself in against its
            // own trail or the coast resumes from fresh high ground with the steps it has left.
            var restarts = 0
            var step = 0
            // Whether the previous step was already beside water, so a door is cut once per
            // contact with the coast rather than at every step of a shore-hugging stretch.
            var wasOnShore = false

            while (step < t.ridgeLength) {
                if (s.terrain[current].toInt() == Terrain.WATER || !onThisRidge.add(current)) {
                    if (restarts++ >= RIDGE_RESTARTS) break
                    current = starts[rng.nextInt(starts.size)]
                    startHex = current
                    previous = -1
                    wasOnShore = false
                    continue
                }

                val n = Hexes.neighbors(current, s.width, s.height, neighbors)
                val onShore = (0 until n).any { s.terrain[neighbors[it]].toInt() == Terrain.WATER }
                // The wall always has a door: every passSpacing-th step is left as hills, and so is
                // the step where the ridge MEETS the coast — a range running into the sea must not
                // seal the coast road, which is the one route an army on a narrow continent has.
                //
                // Every contact, not just the first step (review on PR #657): a ridge that reaches
                // the water at step 7, or leaves the shore and comes back, was walling the sea off
                // with no door. Measured across the 23 test worlds, 16 of 27 shore-adjacent
                // mountain runs had none. The traversability repair keeps the landmass connected
                // but opens whatever gap is widest, which can be miles inland — a different route
                // from the one the spec protects.
                val meetsShore = onShore && !wasOnShore
                val isPass = (step > 0 && step % t.passSpacing == 0) || meetsShore
                wasOnShore = onShore
                if (isPass) {
                    // Set, not merely skipped: a pass has to BE hills, because that is what marks a
                    // gap as a way through rather than as ordinary ground beside a range. Skipping
                    // the paint left the band's own terrain, and gaps of plains are no door at all.
                    s.terrain[current] = Terrain.HILLS.toByte()
                } else {
                    s.terrain[current] = Terrain.MOUNTAIN.toByte()
                    // One-to-two hexes wide: a coin flip per step widens the ridge sideways, so a
                    // range reads as a range rather than a one-hex scratch.
                    if (rng.nextBoolean()) {
                        var widest = -1
                        var widestElevation = Double.NEGATIVE_INFINITY
                        for (k in 0 until n) {
                            val nb = neighbors[k]
                            if (nb == previous || nb in onThisRidge) continue
                            // Already-mountain neighbours are skipped so a widen always WIDENS:
                            // where two ranges brush past each other the flip was otherwise spent
                            // repainting a hex that was already wall.
                            val terrain = s.terrain[nb].toInt()
                            if (terrain == Terrain.WATER || terrain == Terrain.MOUNTAIN) continue
                            if (elevations[nb] > widestElevation) {
                                widestElevation = elevations[nb]
                                widest = nb
                            }
                        }
                        if (widest >= 0) {
                            s.terrain[widest] = Terrain.MOUNTAIN.toByte()
                            // The skirt counts as part of the ridge: without this the walk turns and
                            // treads its own widening, and the steps repaint wall instead of laying
                            // new (measured on seed 4: 100 of 168 steps went that way).
                            onThisRidge.add(widest)
                        }
                    }
                }

                // Follow the high ground, but OUTWARD: a purely greedy climb curls back on itself
                // and boxes the walk in after twenty-odd steps. Preferring candidates no closer to
                // the start than the current hex keeps a range running like a range; when the coast
                // or the ridge itself leaves no outward step, any unused neighbour will do. Ties
                // break on the lower hex id — real doubles never reach it, but it keeps the walk a
                // pure function of its inputs if they ever do.
                var next = -1
                var bestElevation = Double.NEGATIVE_INFINITY
                var fallback = -1
                var fallbackElevation = Double.NEGATIVE_INFINITY
                val fromStart = Hexes.distance(current, startHex, s.width)
                for (k in 0 until n) {
                    val nb = neighbors[k]
                    if (nb in onThisRidge || s.terrain[nb].toInt() == Terrain.WATER) continue
                    if (elevations[nb] > fallbackElevation) {
                        fallbackElevation = elevations[nb]
                        fallback = nb
                    }
                    if (Hexes.distance(nb, startHex, s.width) < fromStart) continue
                    if (elevations[nb] > bestElevation) {
                        bestElevation = elevations[nb]
                        next = nb
                    }
                }
                if (next < 0) next = fallback
                step++
                if (next < 0) {
                    if (restarts++ >= RIDGE_RESTARTS || step >= t.ridgeLength) break
                    current = starts[rng.nextInt(starts.size)]
                    startHex = current
                    previous = -1
                    wasOnShore = false
                    continue
                }
                previous = current
                current = next
            }
        }

        // Repair first, cleanup last: opening a pass demotes a mountain, which can leave the
        // neighbour it was holding hands with alone (seed 20 did exactly that). The reverse order
        // is safe because demoting a lone mountain only ADDS traversable ground — it can merge
        // regions, never split one, so the invariant the repair just established still holds.
        repairTraversability(s, t)
        // The two cleanups can each undo the other: cutting a shore door splits the run it belongs
        // to and can strand the far half, and demoting a lone mountain can split a shore run the
        // same way (seed 10 survived both passes run once). Both only ever demote mountains to
        // hills, so alternating them terminates — bounded by the mountain count regardless.
        var budget = (0 until s.size).count { s.terrain[it].toInt() == Terrain.MOUNTAIN }
        while (budget-- > 0) {
            val cutADoor = openOneShoreDoor(s)
            val droppedLone = dropLoneMountains(s)
            if (!cutADoor && !droppedLone) break
        }
    }

    /**
     * Guarantees spec §1's coast rule: every connected run of shore-adjacent mountain has a
     * shore-adjacent hills hex touching it.
     *
     * The walk cuts a door wherever it meets the water, but the door can be sealed afterwards —
     * the sideways widening paints a shore hex the walk deliberately left open, and two ridges
     * meeting at the coast can close each other's. So the rule is enforced here rather than hoped
     * for, the same way the traversability invariant is: find the runs that have no door and open
     * one. Runs beside the sea are exactly where the coast road runs, and the traversability
     * repair will not protect it — that repair opens whichever gap is widest, which can be far
     * inland (review on PR #657 measured 16 of 27 runs walled off).
     *
     * The door goes on the run's LAST hex in id order: an arbitrary but deterministic choice, and
     * the property is about a door existing, not about which hex it is.
     *
     * Safe after the traversability repair for the same reason the lone-mountain cleanup is:
     * demoting a mountain only ever adds traversable ground.
     */
    /**
     * Opens one door and reports whether it had to, so [openShoreDoors] can repeat.
     *
     * Repetition is not belt-and-braces: cutting a door SPLITS the run it belongs to, and the
     * far half can be left with none — seed 10's two-hex wall survived a single pass exactly that
     * way. One walk cannot see the runs its own demotion is about to create.
     */
    private fun openOneShoreDoor(s: WorldState): Boolean {
        val neighbors = IntArray(6)

        fun onShore(hex: Int): Boolean {
            val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
            return (0 until n).any { s.terrain[neighbors[it]].toInt() == Terrain.WATER }
        }

        val seen = BooleanArray(s.size)
        val queue = IntArray(s.size)
        for (start in 0 until s.size) {
            if (seen[start] || s.terrain[start].toInt() != Terrain.MOUNTAIN || !onShore(start)) continue
            var head = 0
            var tail = 0
            seen[start] = true
            queue[tail++] = start
            var hasDoor = false
            var door = start
            while (head < tail) {
                val hex = queue[head++]
                if (hex > door) door = hex
                val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
                val nearby = IntArray(n) { neighbors[it] }
                for (nb in nearby) {
                    if (s.terrain[nb].toInt() == Terrain.HILLS && onShore(nb)) hasDoor = true
                    if (seen[nb] || s.terrain[nb].toInt() != Terrain.MOUNTAIN || !onShore(nb)) continue
                    seen[nb] = true
                    queue[tail++] = nb
                }
            }
            if (!hasDoor) {
                s.terrain[door] = Terrain.HILLS.toByte()
                return true
            }
        }
        return false
    }

    /**
     * A mountain with no mountain neighbour is a blob of one — the shape this pass exists to
     * remove. They appear where a pass or a repair took the hex that was holding one, so they are
     * cleaned up at the end rather than prevented during the walk.
     */
    private fun dropLoneMountains(s: WorldState): Boolean {
        val neighbors = IntArray(6)
        val lone = ArrayList<Int>()
        for (i in 0 until s.size) {
            if (s.terrain[i].toInt() != Terrain.MOUNTAIN) continue
            val n = Hexes.neighbors(i, s.width, s.height, neighbors)
            if ((0 until n).none { s.terrain[neighbors[it]].toInt() == Terrain.MOUNTAIN }) lone.add(i)
        }
        for (i in lone) s.terrain[i] = Terrain.HILLS.toByte()
        return lone.isNotEmpty()
    }

    /**
     * The invariant the whole round rests on: an army that lands on a continent can reach all of
     * it. A ridge that walked shore to shore would otherwise cut a landmass in two and quietly
     * recreate #394 — an empire penned into a corner of a world it cannot play.
     *
     * Repair opens the widest gap available: the mountain adjacent to a stranded region with the
     * most traversable neighbours, which is where a pass costs the least range. Recomputed after
     * every demotion, because one gap can rejoin several regions. The loop is bounded by the
     * mountain count; the terminating case is a landmass with no mountains left, which is
     * trivially one region.
     */
    private fun repairTraversability(s: WorldState, t: Tuning) {
        val landmasses = landmassLabels(s)
        val neighbors = IntArray(6)
        var budget = (0 until s.size).count { s.terrain[it].toInt() == Terrain.MOUNTAIN }

        while (budget-- > 0) {
            val regions = Traversal.regions(s, t)
            val perLandmass = HashMap<Int, MutableSet<Int>>()
            for (i in 0 until s.size) {
                val mass = landmasses[i]
                if (mass < 0) continue
                val set = perLandmass.getOrPut(mass) { HashSet() }
                if (regions[i] >= 0) set.add(regions[i])
            }
            val broken = perLandmass.entries.filter { it.value.size != 1 }.minByOrNull { it.key } ?: return

            val mass = broken.key
            val sizes = Traversal.sizes(regions)
            // The region to keep: the largest on this landmass, or none at all when the landmass is
            // solid mountain — then any mountain in it will do to open it up.
            val largest = broken.value.maxByOrNull { sizes[it] }
            var best = -1
            var bestOpenness = -1
            for (i in 0 until s.size) {
                if (landmasses[i] != mass || s.terrain[i].toInt() != Terrain.MOUNTAIN) continue
                val n = Hexes.neighbors(i, s.width, s.height, neighbors)
                val touchesStranded = largest == null || (0 until n).any {
                    val r = regions[neighbors[it]]
                    r >= 0 && r != largest
                }
                if (!touchesStranded) continue
                val openness = (0 until n).count { Traversal.isTraversable(s, t, neighbors[it]) }
                if (openness > bestOpenness) {
                    bestOpenness = openness
                    best = i
                }
            }
            if (best < 0) return
            s.terrain[best] = Terrain.HILLS.toByte()
        }
    }

    /** Connected components over non-water hexes; -1 for water. Unchanged by ridge repair. */
    private fun landmassLabels(s: WorldState): IntArray {
        val labels = IntArray(s.size) { -1 }
        val queue = IntArray(s.size)
        val neighbors = IntArray(6)
        var next = 0
        for (start in 0 until s.size) {
            if (labels[start] != -1 || s.terrain[start].toInt() == Terrain.WATER) continue
            val label = next++
            labels[start] = label
            var head = 0
            var tail = 0
            queue[tail++] = start
            while (head < tail) {
                val hex = queue[head++]
                val n = Hexes.neighbors(hex, s.width, s.height, neighbors)
                for (i in 0 until n) {
                    val nb = neighbors[i]
                    if (labels[nb] != -1 || s.terrain[nb].toInt() == Terrain.WATER) continue
                    labels[nb] = label
                    queue[tail++] = nb
                }
            }
        }
        return labels
    }

    private const val LAND_THRESHOLD = 0.18
    private const val HILLS_THRESHOLD = 0.55
    private const val MOUNTAIN_THRESHOLD = 0.82
    private const val FOREST_THRESHOLD = 0.55

    /**
     * The elevation noise field at (x, y) — the channel the terrain bands, the ridge walk, task
     * 3's city placement and round 8's rivers all read.
     *
     * A named helper rather than four copies of the same `octaveNoise` call: the field IS the
     * shape of the continent, and two callers sampling it with slightly different octaves or
     * frequency would put cities and rivers on a different mountain range than the one drawn.
     */
    fun elevationAt(seed: Long, x: Int, y: Int): Double =
        octaveNoise(seed xor ELEVATION_SALT, x, y, octaves = 3, baseFrequency = 0.05)

    /** Sum of `octaves` value-noise layers, each doubling frequency and
     *  halving amplitude, normalized to roughly [0, 1]. */
    private fun octaveNoise(
        channelSeed: Long, x: Int, y: Int,
        octaves: Int, baseFrequency: Double,
    ): Double {
        var amplitude = 1.0
        var frequency = baseFrequency
        var sum = 0.0
        var amplitudeSum = 0.0
        for (o in 0 until octaves) {
            sum += valueNoise(channelSeed, x * frequency, y * frequency) * amplitude
            amplitudeSum += amplitude
            amplitude *= 0.5
            frequency *= 2.0
        }
        return sum / amplitudeSum
    }

    /** Bilinear-interpolated value noise over an integer lattice. Lattice
     *  corner values come from hashing (channelSeed, cellX, cellY) through a
     *  freshly seeded SplittableRandom — fully deterministic, no library. */
    private fun valueNoise(channelSeed: Long, fx: Double, fy: Double): Double {
        val x0 = kotlin.math.floor(fx).toInt()
        val y0 = kotlin.math.floor(fy).toInt()
        val x1 = x0 + 1
        val y1 = y0 + 1
        val tx = fx - x0
        val ty = fy - y0

        val v00 = latticeValue(channelSeed, x0, y0)
        val v10 = latticeValue(channelSeed, x1, y0)
        val v01 = latticeValue(channelSeed, x0, y1)
        val v11 = latticeValue(channelSeed, x1, y1)

        val sx = smoothstep(tx)
        val sy = smoothstep(ty)

        val top = v00 + (v10 - v00) * sx
        val bottom = v01 + (v11 - v01) * sx
        return top + (bottom - top) * sy
    }

    private fun smoothstep(t: Double): Double = t * t * (3.0 - 2.0 * t)

    /** Deterministic pseudo-random value in [0, 1) for one lattice corner. */
    private fun latticeValue(channelSeed: Long, cellX: Int, cellY: Int): Double {
        val cellHash = cellCoordHash(cellX, cellY)
        val rng = SplittableRandom(channelSeed xor cellHash)
        return rng.nextDouble()
    }

    /** Combines two ints into one long hash for lattice cell coordinates. */
    private fun cellCoordHash(cellX: Int, cellY: Int): Long =
        (cellX.toLong() and 0xFFFFFFFFL) or ((cellY.toLong() and 0xFFFFFFFFL) shl 32)
}
