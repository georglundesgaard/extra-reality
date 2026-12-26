package er.sim

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals

class OwnerPlaneTest {
    @Test fun `a hex holds any realm id from nobody to the ceiling`() {
        val p = OwnerPlane(6)
        val ids = intArrayOf(0, 1, 200, 257, 40_000, 65_535)
        for (h in ids.indices) p[h] = ids[h]
        assertContentEquals(ids, p.toIntArray())
    }

    @Test fun `an id outside the range is refused`() {
        val p = OwnerPlane(1)
        assertFailsWith<IllegalArgumentException> { p[0] = -1 }
        assertFailsWith<IllegalArgumentException> { p[0] = 65_536 }
    }

    @Test fun `a copy is equal and independent`() {
        val a = OwnerPlane(2).also { it[1] = 40_000 }
        val b = a.copyOf()
        assertEquals(a, b); assertEquals(a.hashCode(), b.hashCode())
        b[1] = 7
        assertEquals(40_000, a[1]); assertNotEquals(a, b)
    }
}
