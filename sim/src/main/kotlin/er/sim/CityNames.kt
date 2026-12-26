package er.sim

/**
 * Deterministic city names (round-7 spec §2: "Same seed, same Karsk in the same place").
 *
 * A name is part of the map, so it falls out of the seed exactly the way a hex does — two runs of
 * one seed must agree about the world, and a name drawn from an unseeded PRNG would break that
 * more visibly than any coordinate.
 *
 * Syllables rather than a word list: a fixed list long enough to name every city on a 500x350 map
 * would be a data file to maintain and translate, while onset/vowel/coda tables give thousands of
 * pronounceable combinations from thirty-odd letters. Two or three syllables, so the names read
 * as places and stay short enough for a marker label.
 *
 * The generator is deliberately NOT injective — with fixed tables it cannot be — so uniqueness is
 * the caller's rule: MapGen retries at `index + 1000 * k` until a free name comes back. Putting
 * it there rather than here keeps this a pure function of (seed, index), which is what makes it
 * testable and what makes a map reproducible.
 */
object CityNames {
    private val ONSETS = listOf(
        "b", "br", "d", "dr", "f", "g", "gr", "h", "k", "kr", "l", "m", "n", "p", "r", "s",
        "sk", "st", "t", "tr", "v", "y", "th", "kv", "sv"
    )
    private val VOWELS = listOf("a", "e", "i", "o", "u", "y", "au", "ei", "ou")
    private val CODAS = listOf("", "", "n", "r", "s", "l", "rk", "sk", "nd", "ld", "rn", "st", "m", "v")

    /** A salt of this module's own, so names do not track the terrain channels of the same seed. */
    private const val NAME_SALT = 5735816763073854953L // 0x4F9C2E1A7B3D5E69

    /**
     * The name for `index` on a map generated from `seed` — 4 to 10 letters, capitalised.
     *
     * Every draw comes from one `SplittableRandom(seed xor NAME_SALT xor index)`, so the result
     * depends on nothing but its two arguments: no iteration order, no wall clock, no shared
     * state between calls.
     */
    fun generate(seed: Long, index: Int): String {
        val rng = java.util.SplittableRandom(seed xor NAME_SALT xor index.toLong())
        // Two syllables usually, three sometimes: enough variety to fill a map, short enough to
        // sit under a marker.
        val syllables = if (rng.nextInt(4) == 0) 3 else 2

        var name: String
        // Bounded retry rather than clamping: a name is a whole word, and trimming one to fit
        // would produce the half-syllables ("Karsk" -> "Kars") the tables exist to avoid. Four
        // draws are ample — the tables cannot produce a 3-letter or an 11-letter name often.
        var attempt = 0
        do {
            name = buildString {
                for (i in 0 until syllables) {
                    append(ONSETS[rng.nextInt(ONSETS.size)])
                    append(VOWELS[rng.nextInt(VOWELS.size)])
                    // Only the last syllable takes a coda, so the middle stays open and speakable.
                    if (i == syllables - 1) append(CODAS[rng.nextInt(CODAS.size)])
                }
            }
            attempt++
        } while (name.length !in 4..10 && attempt < 8)

        // The tables can still, rarely, exhaust eight draws; pad from the vowel table rather than
        // return something outside the contract this function's callers (and its tests) rely on.
        while (name.length < 4) name += VOWELS[0]
        if (name.length > 10) name = name.take(10)

        return name.replaceFirstChar { it.uppercaseChar() }
    }
}
