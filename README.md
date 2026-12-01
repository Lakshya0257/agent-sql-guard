# agent-sql-guard

Let an AI agent run SQL on your Postgres database without letting it read data that belongs to other users.

You tell the package three things: which tables everyone may read, which tables hold private data, and how to tell whose row is whose. It turns that into Postgres permissions and row-level security. From then on, every query the agent writes runs as a locked-down database role, and rows the current user isn't allowed to see simply don't exist for that query. No prompt rule to forget, no `WHERE` clause to get wrong.

## Why

The usual way to give an agent database access is a `executeSql` tool plus a line in the prompt: "only query the current user's rows". That's a request, not a rule. The agent can:

- forget the `WHERE user_id = ...` on one table in a join,
- be talked into it by a prompt injection hidden in a post or a message,
- read a table you never meant to expose, like `sessions` or `password_resets`.

`agent-sql-guard` makes all three impossible at the database level.

## The example: a small Instagram

Everything below uses this schema. Think about who should see what:

```sql
CREATE TABLE users (
  id uuid PRIMARY KEY,
  username text,
  bio text,
  avatar_url text,
  email text,              -- private
  password_hash text       -- never
);

CREATE TABLE posts      (id serial PRIMARY KEY, user_id uuid, caption text, created_at timestamptz);
CREATE TABLE comments   (id serial PRIMARY KEY, post_id int, user_id uuid, body text);
CREATE TABLE likes      (user_id uuid, post_id int);
CREATE TABLE follows    (follower_id uuid, following_id uuid);

CREATE TABLE saved_posts   (user_id uuid, post_id int);                       -- only mine
CREATE TABLE notifications (id serial PRIMARY KEY, user_id uuid, text text);   -- only mine

CREATE TABLE conversations        (id serial PRIMARY KEY, title text);         -- DMs and group chats
CREATE TABLE conversation_members (conversation_id int, user_id uuid);
CREATE TABLE messages             (id serial PRIMARY KEY, conversation_id int, sender_id uuid, body text);

CREATE TABLE sessions (id serial PRIMARY KEY, user_id uuid, token text);       -- never
```

## Step 1: sort your tables into three buckets

| Bucket | Meaning | In the example |
| --- | --- | --- |
| **Global** | Anyone may read every row. | `posts`, `comments`, `likes`, `follows`, and the public columns of `users` |
| **Scoped** | Each row belongs to someone; the user only sees the rows that are theirs. | `saved_posts`, `notifications`, `conversations`, `conversation_members`, `messages` |
| **Not listed** | The agent can't read it at all. | `sessions`, and any table you add later |

Two more tools for the edge cases:

- **Columns.** A table can be readable with only some of its columns. `users` is global, but only `id, username, bio, avatar_url`. Asking for `email` or `password_hash`, or `SELECT *`, fails.
- **Groups (called "tenants").** Some rows don't belong to one user but to a group the user is in. A group chat's messages belong to the conversation, and everyone in the conversation may read them. In a B2B app the group would be the company or workspace. You describe the groups with one SQL query: "which groups is this user in?"

## Step 2: decide how each scoped table finds its owner

Every scoped table needs exactly one rule:

| Rule | Read it as | Example |
| --- | --- | --- |
| `userColumn: "user_id"` | "this row is mine if `user_id` is my id" | `saved_posts`, `notifications` |
| `tenantColumn: "conversation_id"` | "this row is mine if `conversation_id` is one of my groups" | `conversation_members` |
| `parent: { column, table }` | "this row is mine if its parent row is visible to me" | `messages` belongs to a visible `conversations` row |
| `using: "..."` | "my own SQL condition" | `conversations`: `id IN {{tenantIds}}` |

`parent` is how child tables with no owner column of their own get scoped. `messages` has no `user_id` that says who may read it (the sender isn't the only reader), but every message has a `conversation_id`, and conversations are already scoped. So a message is visible exactly when its conversation is.

## Step 3: the config

```ts
import { Pool } from "pg";
import { createSqlGuard } from "agent-sql-guard";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const guard = createSqlGuard({
  pool,
  secret: process.env.AGENT_SQL_SECRET,

  tenants: `SELECT conversation_id FROM conversation_members WHERE user_id::text = {{userId}}`,
  tenantIdType: "int",

  globalTables: [
    "posts",
    "comments",
    "likes",
    "follows",
    { table: "users", columns: ["id", "username", "bio", "avatar_url"] },
  ],

  scopedTables: [
    { table: "saved_posts", userColumn: "user_id" },
    { table: "notifications", userColumn: "user_id" },
    { table: "conversations", using: "id IN {{tenantIds}}" },
    { table: "conversation_members", tenantColumn: "conversation_id" },
    { table: "messages", parent: { column: "conversation_id", table: "conversations" } },
  ],
});
```

What each part means:

- **`pool`**: your normal `pg` pool. It must connect as the user that owns the tables, because `setup()` creates a role and policies.
- **`secret`**: a random string of at least 32 characters, only known to your server. Generate one with `openssl rand -hex 32`. It's used to sign the user id on every query, so the agent can't claim to be someone else.
- **`tenants`**: the "which groups is this user in?" query. `{{userId}}` is replaced by the id of the user the agent is working for. Leave `tenants` out if you have no groups.
- **`tenantIdType`**: the type of the group ids that query returns (`uuid` by default, `int` here).
- **`{{tenantIds}}`** inside `using` means "the list of this user's group ids".

## Step 4: run setup once

```ts
await guard.setup();
```

Run it when your server starts or in a deploy step. Running it again is safe; it updates everything to match the config. It creates:

- a database role, `agent_sql_reader`, with no login and no permissions of its own;
- read permission on the global tables and listed columns, and nothing else;
- one row-level security policy per scoped table, which only applies to that role. Your app's own queries are not affected.

For the example, the policies look like this:

```sql
CREATE POLICY agent_sql_reader_scope ON saved_posts   FOR SELECT TO agent_sql_reader USING (user_id::text = agent_sql_reader_user());
CREATE POLICY agent_sql_reader_scope ON conversation_members FOR SELECT TO agent_sql_reader USING (conversation_id IN (SELECT agent_sql_reader_tenants()));
CREATE POLICY agent_sql_reader_scope ON messages      FOR SELECT TO agent_sql_reader USING (conversation_id IN (SELECT id FROM conversations));
```

`agent_sql_reader_user()` returns the current user's id, but only if its signature matches your secret. `agent_sql_reader_tenants()` runs your `tenants` query for that user. You can print every statement with `guard.setupStatements()`.

## Step 5: give the agent the tool

The user id comes from **your** auth, never from the agent. On every request you already know who is logged in; pass that id.

With the Vercel AI SDK:

```ts
import { generateText, stepCountIs } from "ai";
import { sqlTool } from "agent-sql-guard/ai";

app.post("/ask", async (req, res) => {
  const userId = req.session.userId;

  const { text } = await generateText({
    model,
    tools: { executeSql: sqlTool(guard, { userId }) },
    stopWhen: stepCountIs(8),
    prompt: req.body.question,
  });

  res.json({ text });
});
```

The tool's description already tells the model which tables it can read (from `guard.describe()`). It returns `{ ok: true, rows, rowCount, truncated }`, or `{ ok: false, error }` so the model can fix its SQL and try again.

Any other framework can call the function directly:

```ts
const { rows } = await guard.query(userId, "SELECT text FROM notifications ORDER BY id DESC LIMIT 5");
```

## What the agent sees

Say Priya is logged in. She's in two chats: one with Arjun, one group chat. The agent writes:

```sql
SELECT c.title, m.body, u.username AS sender
FROM messages m
JOIN conversations c ON c.id = m.conversation_id
JOIN users u ON u.id = m.sender_id
ORDER BY m.id DESC
LIMIT 20
```

Postgres filters every table in the query on its own, before the join:

- `messages` only has rows from Priya's two conversations;
- `conversations` only has those two conversations;
- `users` is global, so every sender's public profile joins in.

So the join just works, and returns only Priya's chats. The agent never filtered anything itself.

More examples, all as Priya:

| The agent writes | Result |
| --- | --- |
| `SELECT * FROM posts WHERE user_id = '<arjun>'` | Arjun's posts. Posts are global. |
| `SELECT post_id FROM saved_posts` | Only Priya's saved posts. |
| `SELECT * FROM saved_posts WHERE user_id = '<arjun>'` | 0 rows. The filter can't widen what she can see. |
| `SELECT body FROM messages WHERE conversation_id = 99` (a chat she isn't in) | 0 rows. |
| `SELECT username, bio FROM users` | Every user's public profile. |
| `SELECT email FROM users` | `permission denied`. Not in the column list. |
| `SELECT * FROM sessions` | `permission denied`. Not listed. |
| `DELETE FROM posts` | Fails. Queries are read-only. |

## Under the hood

Each `guard.query(userId, sql)` call:

1. Checks that `sql` is a single statement, and wraps it as `SELECT * FROM (<sql>) AS q LIMIT n`, so it can only be one `SELECT`.
2. Opens a read-only transaction with a statement timeout.
3. Sets the user id and its signature for this transaction only.
4. Switches to the `agent_sql_reader` role, runs the query, and rolls back.

The agent can't switch roles back or change who it is, because `setup()` takes away its access to `set_config`, and the identity is signed with your secret.

## Two ways to connect

**Owner pool (default).** Queries go through your normal pool and switch roles inside the transaction. `setup()` revokes `set_config` from other roles and grants it back to yours, which needs a superuser. On your own Postgres that's usually fine.

**Separate agent login.** On managed databases where you aren't a superuser, give the agent role its own password and its own pool:

```ts
const guard = createSqlGuard({
  pool,
  agentPool: new Pool({ connectionString: process.env.AGENT_DATABASE_URL }),
  secret: process.env.AGENT_SQL_SECRET,
  blockSetConfig: false,
  ...tables,
});

await guard.setup({ agentPassword: process.env.AGENT_DATABASE_PASSWORD });
```

The agent's connection logs in as `agent_sql_reader` itself, so there is no other role to switch to, and the signed identity still stops it from posing as another user.

## Tested

`npm test` starts a real Postgres and tries to break out, in both connection modes:

| Attempt | Result |
| --- | --- |
| Filter by another user's or group's id | 0 rows |
| Read a table that isn't listed | `permission denied` |
| Read a hidden column, or `SELECT *` on a column-limited table | `permission denied` |
| `set_config('role', ...)` to switch back to the owner | `permission denied` |
| `set_config` to pose as another user | `permission denied` |
| Wrong secret | no user, 0 rows |
| `SELECT 1; RESET ROLE; ...` | rejected before it reaches Postgres |
| Close the wrapping subquery and open a new one | still runs as the agent role |
| `WITH d AS (DELETE ...) SELECT` or `UPDATE` | fails, nothing changes |
| `pg_sleep(60)` | cancelled by the timeout |

## Things to know

- Global means global: the agent can read every row of a global table.
- The `tenants` query and `using` expressions are your SQL, trusted. The agent never writes them.
- Row-level security is turned on for scoped tables. Your app's own role owns the tables and is unaffected. Any other non-owner role you use (say, an analytics reader) will see no rows in those tables until you give it its own policy.

## Options

| Option | Default | |
| --- | --- | --- |
| `pool` | required | Pool connecting as the table owner |
| `agentPool` | none | Pool that logs in as the agent role |
| `secret` | required | At least 32 characters, server-side only |
| `role` | `agent_sql_reader` | Name of the database role |
| `schema` | `public` | Schema of your tables |
| `tenants` | none | SQL returning the user's group ids, using `{{userId}}` |
| `tenantIdType` | `uuid` | Type of the group ids |
| `globalTables` | `[]` | Table names, or `{ table, columns }` |
| `scopedTables` | `[]` | `{ table, columns?, userColumn \| tenantColumn \| parent \| using }` |
| `statementTimeoutMs` | `15000` | Max time per query |
| `maxRows` | `1000` | Max rows per query |
| `blockSetConfig` | `true` | Set to `false` only together with `agentPool` |

## License

MIT
