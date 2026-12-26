package er.server

import kotlin.test.Test
import kotlin.test.assertEquals

class DbTest {
    @Test fun `migrations create the schema`() {
        val ds = TestDb.dataSource
        ds.connection.use { c ->
            val rs = c.createStatement().executeQuery(
                "SELECT count(*) FROM information_schema.tables " +
                "WHERE table_name IN ('accounts','ticks','orders')")
            rs.next(); assertEquals(3, rs.getInt(1))
        }
    }
}
