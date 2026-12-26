package er.server

/** The checked-in `application.conf` session secret. `PreflightTest` pins this against the live
 *  config, so editing the conf without updating this constant fails a test instead of silently
 *  weakening the production guard. */
internal const val DEV_DEFAULT_SESSION_SECRET = "dev-only-secret-change-me-before-prod"

/**
 * Boot-time refusal for production processes carrying dev-only settings (round-6 Task 1, from
 * the production-environment spec). Called first in `runServe`: a process that would seed
 * plaintext test accounts, sign sessions with the checked-in secret, or send session cookies
 * over plain HTTP must never come up as production — a refusal at boot is loud and cheap, while
 * any of these surviving to serve traffic is a quiet credential leak.
 *
 * Fails closed on the environment name itself (Georg's ruling, PR #252): `ER_ENV` is hand-typed
 * at launch, and a typo like `prod` reading as "not production" would silently disarm every
 * check below — so any value outside `{dev, production}` refuses to boot, naming the accepted
 * values. Within those, a no-op outside `env == "production"`: dev and PR previews legitimately
 * run all three dev-only settings. Throws [IllegalStateException] on the FIRST violation,
 * message shaped `"ER_ENV=production refuses to boot: <what> — <how to fix>"`.
 */
fun preflight(cfg: AppConfig) {
    check(cfg.env == "dev" || cfg.env == "production") {
        "ER_ENV=${cfg.env} refuses to boot: not a recognized environment — accepted values are " +
            "\"dev\" and \"production\". A typo here would silently disarm the production guard."
    }
    if (cfg.env != "production") return
    check(cfg.seedTestUsers.isEmpty()) {
        "ER_ENV=production refuses to boot: ER_SEED_TEST_USERS is set — unset it; seeded test " +
            "accounts carry plaintext credentials and production never auto-creates accounts."
    }
    check(cfg.sessionSecret != DEV_DEFAULT_SESSION_SECRET) {
        "ER_ENV=production refuses to boot: the session secret is application.conf's checked-in " +
            "default — set ER_SESSION_SECRET to a real secret."
    }
    check(cfg.cookieSecure) {
        "ER_ENV=production refuses to boot: session cookies are not marked Secure — set " +
            "ER_COOKIE_SECURE=true (production always sits behind TLS)."
    }
}
