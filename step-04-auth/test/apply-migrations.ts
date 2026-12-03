import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

// Every test file starts with Better Auth's tables in the test D1 database.
// Already-applied migrations are skipped, so this is safe to run repeatedly.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
