package er.sim

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Round-7 spec §2: "Same seed, same Karsk in the same place." A city's name is part of the map,
 * so it has to fall out of the seed exactly the way its position does — a name drawn from an
 * unseeded PRNG would make two runs of one seed disagree about the world, which is the one thing
 * a deterministic generator must never do.
 */
class CityNamesTest {
    @Test fun `the same seed and index always give the same name`() {
        assertEquals(CityNames.generate(7L, 3), CityNames.generate(7L, 3))
        assertEquals(CityNames.generate(20260908L, 41), CityNames.generate(20260908L, 41))
    }

    @Test fun `different seeds name the same index differently`() {
        // Not a law of the generator — two seeds MAY collide — but across a batch the names must
        // clearly track the seed rather than the index alone.
        val differing = (0 until 40).count { CityNames.generate(1L, it) != CityNames.generate(2L, it) }
        assertTrue(differing > 30, "only $differing of 40 names differed between two seeds")
    }

    @Test fun `names read as names — capitalised, 4 to 10 characters, letters only`() {
        for (seed in listOf(1L, 42L, 1337L, 20260908L)) {
            for (index in 0 until 200) {
                val name = CityNames.generate(seed, index)
                assertTrue(name.length in 4..10, "seed $seed index $index: '$name' is ${name.length} chars")
                assertEquals(name.first().uppercaseChar(), name.first(), "seed $seed index $index: '$name' not capitalised")
                assertTrue(name.drop(1).all { it.isLowerCase() }, "seed $seed index $index: '$name' has inner capitals")
                assertTrue(name.all { it.isLetter() }, "seed $seed index $index: '$name' is not all letters")
            }
        }
    }

    /**
     * MapGen's collision rule (the plan's Task 3): a taken name is retried at `index + 1000*k`.
     * The generator does not have to be injective on its own — with two-or-three syllables from
     * fixed tables it cannot be — but that rule has to converge, or two cities on one map end up
     * sharing a name and every later sentence about either is ambiguous.
     */
    @Test fun `the collision rule yields 200 distinct names for one seed`() {
        for (seed in listOf(1L, 42L, 1337L)) {
            val taken = HashSet<String>()
            for (index in 0 until 200) {
                var k = 0
                var name = CityNames.generate(seed, index)
                while (!taken.add(name)) {
                    k++
                    assertTrue(k < 50, "seed $seed index $index: no free name after $k retries")
                    name = CityNames.generate(seed, index + 1000 * k)
                }
            }
            assertEquals(200, taken.size)
        }
    }
}
