package er.server

import javax.sql.DataSource

/** One device's push subscription, joined with the owning account's empire for dispatch. */
data class PushSubscription(
    val accountId: Int,
    val endpoint: String,
    val p256dh: String,
    val auth: String,
    val empireId: Int?,
)

class PushSubscriptions(private val ds: DataSource) {
    /** Upsert by endpoint: a browser re-subscribing (same endpoint, fresh keys) replaces its row
     *  and may change hands to whichever account is logged in on that device. */
    fun upsert(accountId: Int, endpoint: String, p256dh: String, auth: String) {
        ds.connection.use { c ->
            c.prepareStatement(
                """
                INSERT INTO push_subscriptions (account_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
                ON CONFLICT (endpoint)
                DO UPDATE SET account_id = EXCLUDED.account_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth
                """.trimIndent()
            ).use { ps ->
                ps.setInt(1, accountId)
                ps.setString(2, endpoint)
                ps.setString(3, p256dh)
                ps.setString(4, auth)
                ps.executeUpdate()
            }
        }
    }

    /** Removes one endpoint's row — the unsubscribe path, and the 410-prune path. */
    fun delete(endpoint: String): Boolean {
        ds.connection.use { c ->
            c.prepareStatement("DELETE FROM push_subscriptions WHERE endpoint = ?").use { ps ->
                ps.setString(1, endpoint)
                return ps.executeUpdate() > 0
            }
        }
    }

    /** Every subscription whose account is live, with its empire — the dispatch worklist. */
    fun allDeliverable(): List<PushSubscription> {
        ds.connection.use { c ->
            c.prepareStatement(
                """
                SELECT s.account_id, s.endpoint, s.p256dh, s.auth, a.empire_id
                FROM push_subscriptions s JOIN accounts a ON a.id = s.account_id
                WHERE NOT a.disabled ORDER BY s.id
                """.trimIndent()
            ).use { ps ->
                ps.executeQuery().use { rs ->
                    val out = mutableListOf<PushSubscription>()
                    while (rs.next()) {
                        out += PushSubscription(
                            accountId = rs.getInt("account_id"),
                            endpoint = rs.getString("endpoint"),
                            p256dh = rs.getString("p256dh"),
                            auth = rs.getString("auth"),
                            empireId = rs.getInt("empire_id").takeUnless { rs.wasNull() },
                        )
                    }
                    return out
                }
            }
        }
    }
}
