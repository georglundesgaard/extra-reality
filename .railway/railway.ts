import { defineRailway, github, postgres, preserve, project, service, volume } from "railway/iac";

// Extra Reality on Railway. Imported with `railway config pull` and extended with
// the build/deploy settings that previously lived in railway.json (config-as-code,
// deprecated 2026-12-01).
//
// ONE project ("Extra Reality"), TWO environments, selected by XR_IAC_ENV (Georg's
// ruling 2026-08-31, superseding round-6 Task 8's separate-project layout): "dev" is
// the original environment (PR environments fork from IT and inherit ITS variables);
// "production" is the launch environment, created CLEAN — never with `--duplicate dev`,
// which would copy ER_SEED_TEST_USERS' plaintext credentials in (the production spec's
// hazard 1). Verified 2026-08-31 on CLI 5.43.1: environments have independent service
// sets and `railway config plan/apply` scopes to the LINKED environment (a production
// plan proposes no changes to dev's xr-dashboard), which is what makes one project safe.
//
// XR_IAC_ENV is REQUIRED — an unset value throws instead of guessing, because the guess
// is what an apply destroys things with: this replaces the old `(ctx.environment ?? "dev")`
// dashboard gate, which was inert (ctx.environment arrives empty in CLI 5.43.1 — still
// true as of 5.43.1, re-probed 2026-08-31; when a CLI ships a populated ctx.environment,
// add a mismatch guard against XR_IAC_ENV here). Until then the review gate is the plan
// header itself: it prints the linked project AND environment — read them before apply.
//
// Every apply is Georg's step. Plan with:
//   XR_IAC_ENV=dev        railway config plan   (linked to environment "dev")
//   XR_IAC_ENV=production railway config plan   (linked to environment "production")
export default defineRailway(() => {
  const env = process.env.XR_IAC_ENV;
  if (env === undefined || env === "") {
    throw new Error(
      "XR_IAC_ENV is not set — refusing to guess which environment this config targets. " +
        'Run `XR_IAC_ENV=dev railway config plan` (linked to environment "dev") or ' +
        '`XR_IAC_ENV=production railway config plan` (linked to environment "production").'
    );
  }
  if (env === "production") return productionProject();
  if (env !== "dev") {
    throw new Error(`XR_IAC_ENV="${env}" is not a known environment — use "dev" or "production".`);
  }
  return devProject();
});

/** The Dockerfile's COPY set — deploy only when a build input changes (#226: docs pushes from
 *  the agent fleet raced two tick schedulers). Shared verbatim by both projects. */
const GAME_WATCH_PATTERNS = [
  "sim/**",
  "server/**",
  "client/**",
  "deploy/Dockerfile",
  "gradle/**",
  "gradlew",
  "gradlew.bat",
  "build.gradle.kts",
  "settings.gradle.kts",
  "gradle.properties",
];

function devProject() {
  const Postgres = postgres("Postgres", { region: "europe-west4-drams3a" });
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "europe-west4-drams3a", sizeMB: 5000 });
  const xr = service("xr", {
    source: github("georglundesgaard/extra-reality", { checkSuites: false }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "deploy/Dockerfile",
      watchPatterns: GAME_WATCH_PATTERNS,
    },
    deploy: {
      // /healthz (issue #236): 200 only when the DB answers; the old "/" served the static
      // index and reported healthy through #226's dead-DB stall.
      healthcheckPath: "/healthz",
      healthcheckTimeout: 300,
      // Restart policy is deliberately not declared: railway.json set ON_FAILURE, but
      // that is Railway's default, which the backend stores as null — declaring it
      // explicitly makes `railway config plan` report a diff that never converges.
    },
    replicas: { "europe-west4-drams3a": 1 },
    env: {
      ER_COOKIE_SECURE: preserve(),
      ER_DB_PASSWORD: preserve(),
      ER_DB_URL: preserve(),
      ER_DB_USER: preserve(),
      ER_PORT: preserve(),
      ER_SEED_TEST_USERS: preserve(),
      ER_SESSION_SECRET: preserve(),
      // Dev admin token (set 2026-09-07 for the #444 reseed) — mounts /admin on dev.
      ER_ADMIN_TOKEN: preserve(),
      // Dev-only JVM flags carrying `-Der.tuning.*` overrides for balance experiments (#463:
      // spawnBlanketRadius=15 since 2026-09-08). Production never sets this.
      JAVA_OPTS: preserve(),
      ER_TICK_MINUTES: preserve(),
      // Dev's own VAPID keypair (#274) — never shared with production's.
      ER_VAPID_PUBLIC_KEY: preserve(),
      ER_VAPID_PRIVATE_KEY: preserve(),
      ER_VAPID_SUBJECT: preserve(),
      ER_WORLD_HEIGHT: preserve(),
      ER_WORLD_SEED: preserve(),
      ER_WORLD_WIDTH: preserve(),
    },
  });

  // The dashboard exists ONLY in dev (Georg's decision, 2026-08-24): it is not gameplay,
  // and its GITHUB_TOKEN should not multiply into forked PR environments or production.
  // The gate is now the XR_IAC_ENV selection itself — this function IS the dev environment,
  // and the production one below simply never declares the service.
  const dashboard = service("xr-dashboard", {
    source: github("georglundesgaard/extra-reality", { rootDirectory: "tools/dashboard", checkSuites: false }),
    // rootDirectory scopes the BUILD, not the deploy trigger — without this,
    // every push to main rebuilt the dashboard too (#226's churn, halved).
    build: { watchPatterns: ["tools/dashboard/**"] },
    healthcheck: "/healthz",
    env: {
      DASHBOARD_PASSWORD: preserve(),
      GITHUB_TOKEN: preserve(),
    },
  });

  return project("Extra Reality", {
    resources: [Postgres, xr, postgresVolume, dashboard],
  });
}

/**
 * The production ENVIRONMENT (round-6 Task 8, re-homed into the one project 2026-08-31):
 * game from the `production` BRANCH — deploys happen by fast-forwarding that branch, never by
 * pushing main — same watch patterns, /healthz (the truthful check, #236), literal
 * ER_ENV=production + ER_COOKIE_SECURE=true so the server's preflight can hold the line,
 * preserve() skeletons for the operator-set secrets. NO dashboard, NO seed users: production
 * has no dev conveniences to leak, and Railway's per-environment service sets mean dev's
 * dashboard simply never exists here.
 */
function productionProject() {
  const Postgres = postgres("Postgres", { region: "europe-west4-drams3a" });
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "europe-west4-drams3a", sizeMB: 5000 });
  const xr = service("xr", {
    source: github("georglundesgaard/extra-reality", { branch: "production", checkSuites: false }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "deploy/Dockerfile",
      watchPatterns: GAME_WATCH_PATTERNS,
    },
    deploy: {
      healthcheckPath: "/healthz",
      healthcheckTimeout: 300,
    },
    replicas: { "europe-west4-drams3a": 1 },
    env: {
      ER_ENV: "production",
      ER_COOKIE_SECURE: "true",
      // World shape and cadence, pinned as literals (Georg's ruling on PR #261): these bite
      // exactly once, at the first production genworld — genworld refuses to re-run once a
      // world exists — so a forgotten env at that moment would freeze the HOCON defaults
      // (1200×840, 180) into the world for good. Literals cannot be forgotten.
      ER_WORLD_WIDTH: "500",
      ER_WORLD_HEIGHT: "350",
      ER_TICK_MINUTES: "180",
      // The seed is operator-set (Georg picks it at launch, before genworld): preserve(), not a
      // literal — a seed committed to the repo would let any reader regenerate the map.
      ER_WORLD_SEED: preserve(),
      // ER_PORT deliberately stays on the HOCON default (8080), per the same ruling.
      ER_DB_PASSWORD: preserve(),
      ER_DB_URL: preserve(),
      ER_DB_USER: preserve(),
      ER_SESSION_SECRET: preserve(),
      ER_ADMIN_TOKEN: preserve(),
      ER_VAPID_PUBLIC_KEY: preserve(),
      ER_VAPID_PRIVATE_KEY: preserve(),
      ER_VAPID_SUBJECT: preserve(),
    },
  });

  return project("Extra Reality", {
    resources: [Postgres, xr, postgresVolume],
  });
}
