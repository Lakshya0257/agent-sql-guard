import { Pool } from "pg";
import { createSqlGuard } from "agent-sql-guard";

const guard = createSqlGuard({
  pool: new Pool({ connectionString: process.env.DATABASE_URL }),
  secret: process.env.AGENT_SQL_SECRET!,
  globalTables: ["posts", { table: "users", columns: ["id", "username", "bio", "avatar_url"] }],
  scopedTables: [
    { table: "saved_posts", userColumn: "user_id" },
    { table: "notifications", userColumn: "user_id" },
  ],
});

await guard.setup();

const loggedInUserId = "11111111-1111-1111-1111-111111111111";

const { rows, truncated } = await guard.query(loggedInUserId, `SELECT text FROM notifications ORDER BY id DESC LIMIT 5`);
console.log(rows, truncated);

console.log(guard.describe());
