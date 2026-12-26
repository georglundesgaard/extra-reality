package er.server

import at.favre.lib.crypto.bcrypt.BCrypt
import java.sql.SQLException
import javax.sql.DataSource

/** A row in `accounts`: the login identity, optionally linked to an empire once one exists. */
data class Account(val id: Int, val username: String, val empireId: Int?)

/** An account as the admin listing shows it — identity and state, NEVER the hash. */
data class AccountSummary(
    val id: Int,
    val username: String,
    val empireId: Int?,
    val disabled: Boolean,
    val createdAt: String,
    /** ISO-8601 instant of the most recent successful login, or null if there has never been
     *  one — the distinction Georg's "has this friend shown up yet?" question turns on. */
    val lastLoginAt: String?,
    val loginCount: Int,
)

/** Postgres-unique-violation SQLSTATE, used to turn a duplicate-username insert into a clean error. */
private const val UNIQUE_VIOLATION = "23505"

/** Bcrypt work factor for password hashing. Cost 12 is the current recommended minimum. */
private const val BCRYPT_COST = 12

/**
 * A precomputed cost-12 bcrypt hash of a fixed placeholder password, used only to burn the same
 * amount of CPU time as a real password check when the username lookup misses. Without this,
 * an unknown username returns in ~microseconds (no bcrypt call) while a known username with a
 * wrong password costs a full bcrypt verify (~100ms at cost 12) — that latency gap lets an
 * attacker enumerate valid usernames by timing /auth/login. Generated once offline with
 * `BCrypt.withDefaults().hashToString(12, "invalid-password-placeholder".toCharArray())`;
 * it is never a real account's hash and nothing needs to match it.
 */
private const val DUMMY_HASH = "\$2a\$12\$B9tCHwZanj9LjHIx2MfMrOLJtsEV5ZHTRLD.5/VDm9BtvnwVS1B.K"

class Accounts(private val ds: DataSource) {
    /** Total accounts, soft-deleted included for now — /admin/status's population figure. */
    fun count(): Int {
        ds.connection.use { c ->
            c.prepareStatement("SELECT count(*) FROM accounts").use { ps ->
                ps.executeQuery().use { rs -> rs.next(); return rs.getInt(1) }
            }
        }
    }

    /** Every account, for /admin/accounts. Selects identity and state columns only — the hash
     *  never leaves the verify path. */
    fun list(): List<AccountSummary> {
        ds.connection.use { c ->
            c.prepareStatement(
                "SELECT id, username, empire_id, disabled, created_at, last_login_at, login_count " +
                    "FROM accounts ORDER BY id"
            ).use { ps ->
                ps.executeQuery().use { rs ->
                    val out = mutableListOf<AccountSummary>()
                    while (rs.next()) {
                        out += AccountSummary(
                            id = rs.getInt("id"),
                            username = rs.getString("username"),
                            empireId = rs.getInt("empire_id").takeUnless { rs.wasNull() },
                            disabled = rs.getBoolean("disabled"),
                            createdAt = rs.getTimestamp("created_at").toInstant().toString(),
                            lastLoginAt = rs.getTimestamp("last_login_at")?.toInstant()?.toString(),
                            loginCount = rs.getInt("login_count"),
                        )
                    }
                    return out
                }
            }
        }
    }

    /**
     * Stamps a successful login: `last_login_at = now()`, `login_count += 1`. Called from the
     * successful path of `POST /auth/login` only — a failed attempt must not count, or the admin
     * listing would read as activity that never happened (the throttle already owns failures).
     * A missing username is a no-op rather than an error: the caller has already verified the
     * account, so a miss can only mean it was deleted in the same instant, and the login itself
     * must not fail over bookkeeping.
     */
    fun recordLogin(username: String) {
        ds.connection.use { c ->
            c.prepareStatement(
                "UPDATE accounts SET last_login_at = now(), login_count = login_count + 1 WHERE username = ?"
            ).use { ps ->
                ps.setString(1, username)
                ps.executeUpdate()
            }
        }
    }

    /** Soft-delete / restore. Returns whether the username existed. */
    fun setDisabled(username: String, disabled: Boolean): Boolean {
        ds.connection.use { c ->
            c.prepareStatement("UPDATE accounts SET disabled = ? WHERE username = ?").use { ps ->
                ps.setBoolean(1, disabled)
                ps.setString(2, username)
                return ps.executeUpdate() > 0
            }
        }
    }

    /** Rotates the password (bcrypt, the same [BCRYPT_COST] as create). Returns whether the
     *  username existed. */
    fun updatePassword(username: String, newPassword: String): Boolean {
        val hash = BCrypt.withDefaults().hashToString(BCRYPT_COST, newPassword.toCharArray())
        ds.connection.use { c ->
            c.prepareStatement("UPDATE accounts SET password_hash = ? WHERE username = ?").use { ps ->
                ps.setString(1, hash)
                ps.setString(2, username)
                return ps.executeUpdate() > 0
            }
        }
    }

    /** The session gate's per-request check: a missing row reads as disabled — a session whose
     *  account is gone must not keep working. */
    fun isDisabled(accountId: Int): Boolean {
        ds.connection.use { c ->
            c.prepareStatement("SELECT disabled FROM accounts WHERE id = ?").use { ps ->
                ps.setInt(1, accountId)
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return true
                    return rs.getBoolean("disabled")
                }
            }
        }
    }

    /** Creates an account with a bcrypt-hashed password, returning its id. */
    fun create(username: String, password: String): Int {
        val hash = BCrypt.withDefaults().hashToString(BCRYPT_COST, password.toCharArray())
        try {
            ds.connection.use { c ->
                c.prepareStatement("INSERT INTO accounts (username, password_hash) VALUES (?, ?) RETURNING id").use { ps ->
                    ps.setString(1, username)
                    ps.setString(2, hash)
                    ps.executeQuery().use { rs ->
                        rs.next()
                        return rs.getInt(1)
                    }
                }
            }
        } catch (e: SQLException) {
            if (e.sqlState == UNIQUE_VIOLATION) {
                throw IllegalArgumentException("username already taken: $username", e)
            }
            throw e
        }
    }

    /**
     * Looks up [username] and checks [password] against its stored hash; null on any mismatch.
     * On a missing username, still runs a bcrypt verify against [DUMMY_HASH] before returning
     * null, so the response time doesn't reveal whether the username exists (see [DUMMY_HASH]).
     */
    fun verify(username: String, password: String): Account? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT id, password_hash, empire_id, disabled FROM accounts WHERE username = ?").use { ps ->
                ps.setString(1, username)
                ps.executeQuery().use { rs ->
                    if (!rs.next()) {
                        BCrypt.verifyer().verify(password.toCharArray(), DUMMY_HASH)
                        return null
                    }
                    val hash = rs.getString("password_hash")
                    if (!BCrypt.verifyer().verify(password.toCharArray(), hash).verified) return null
                    // After the bcrypt work, not before: a disabled account must cost the same
                    // wall-clock as a live one, or the refusal leaks which state the account is in.
                    if (rs.getBoolean("disabled")) return null
                    val empireId = rs.getInt("empire_id").takeUnless { rs.wasNull() }
                    return Account(rs.getInt("id"), username, empireId)
                }
            }
        }
    }

    /**
     * Lookup by id — the self-service password route's bridge from a session (which carries only
     * the account id) to the username [verify] needs. Reachable from HTTP, but with no timing
     * concern of [verify]'s kind: the id comes from an already-authenticated session cookie, not
     * from attacker-chosen input, so response time can reveal nothing about other accounts.
     */
    fun byId(id: Int): Account? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT username, empire_id FROM accounts WHERE id = ?").use { ps ->
                ps.setInt(1, id)
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    val empireId = rs.getInt("empire_id").takeUnless { rs.wasNull() }
                    return Account(id, rs.getString("username"), empireId)
                }
            }
        }
    }

    /**
     * Looks up [username] with no password check — the admin CLI's respawn decision, and (since
     * round 6) the token-gated admin PATCH path. Unlike [verify] there is no timing equalisation
     * here, which is fine exactly as long as every caller stays behind the admin token or the
     * server process itself: username enumeration needs an unauthenticated surface, and this has
     * none. Do not call it from a player-facing route.
     */
    fun byUsername(username: String): Account? {
        ds.connection.use { c ->
            c.prepareStatement("SELECT id, empire_id FROM accounts WHERE username = ?").use { ps ->
                ps.setString(1, username)
                ps.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    val empireId = rs.getInt("empire_id").takeUnless { rs.wasNull() }
                    return Account(rs.getInt("id"), username, empireId)
                }
            }
        }
    }

    /** Links an account to the empire created for it (one-time, once empire creation lands). */
    fun linkEmpire(accountId: Int, empireId: Int) {
        ds.connection.use { c ->
            c.prepareStatement("UPDATE accounts SET empire_id = ? WHERE id = ?").use { ps ->
                ps.setInt(1, empireId)
                ps.setInt(2, accountId)
                ps.executeUpdate()
            }
        }
    }
}
