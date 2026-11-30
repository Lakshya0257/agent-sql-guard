# agent-sql-guard

Give an AI agent read access to your Postgres database, limited by Postgres itself to the rows its user is allowed to see.

Telling an agent "only query the user's own rows" in a prompt is a request, not a rule. One creative `WHERE` clause, a `JOIN` it forgot to filter, or a prompt injection, and it reads another customer's data. `agent-sql-guard` moves the rule into the database: every agent query runs as a locked-down Postgres role with row-level security, so rows outside the user's scope do not exist for it.

```ts
import { createSqlGuard } from "agent-sql-guard";
import { sqlTool } from "agent-sql-guard/ai";

const guard = createSqlGuard({
  pool,
  secret: process.env.AGENT_SQL_SECRET,
  tenants: `SELECT "organizationId" FROM profile WHERE "userId"::text = {{userId}}`,
  globalTables: ["company", "location"],
  scopedTables: [
    { table: "prospect", tenantColumn: "organizationId" },
    { table: "prospect_event", parent: { column: "prospectId", table: "prospect" } },
    { table: "note", userColumn: "userId" },
  ],
});

await guard.setup();

const tools = { executeSql: sqlTool(guard, { userId: session.userId }) };
```

## What you get

- **Global tables**: shared data every user may read in full, like a company directory or reference tables.
- **Scoped tables**: per-tenant or per-user data. Each table is scoped one of four ways:
  - `tenantColumn`: rows whose column is one of the user's tenants (organizations, workspaces, teams).
  - `userColumn`: rows that belong to the user.
  - `parent`: rows whose parent row is visible, for child tables with no tenant column of their own.
  - `using`: your own policy expression, with `{{userId}}` and `{{tenantIds}}` placeholders.
- **Column allowlists**: `columns: ["id", "email"]` hides everything else on that table, like OAuth tokens.
- **Default deny**: any table you did not list, including tables you add later, returns `permission denied`.
- **Users in several tenants** see all of their tenants. Scoping is by user, so the agent can work across them.

## Install

```bash
npm install agent-sql-guard pg
```

For the Vercel AI SDK tool, also have `ai` (v5 or later) and `zod` installed.

## Setup

`setup()` is idempotent. Run it on startup or in a migration, with a pool that connects as the owner of the tables.

It creates:

1. A role (`agent_sql_reader` by default) with no login, no inheritance and no special privileges.
2. `SELECT` grants on the listed tables and columns, and nothing else.
3. Row-level security on each scoped table, with a policy that applies only to that role. Your app keeps using its own role and is not affected.
4. Two `SECURITY DEFINER` functions: one returns the current user if their signed identity checks out, the other returns their tenant ids from your `tenants` query.
5. A table holding your secret, readable only by the owner.

## Querying

```ts
const { rows, rowCount, truncated } = await guard.query(userId, "SELECT name FROM prospect ORDER BY name LIMIT 20");
```

Each query:

- runs in a read-only transaction that is always rolled back;
- has a statement timeout (`statementTimeoutMs`, default 15 seconds) and a row cap (`maxRows`, default 1000);
- is wrapped as `SELECT * FROM (<your sql>) AS q`, so it can only ever be one `SELECT`. Statements with `;` inside them are rejected;
- carries the user id with an HMAC-style signature made from your secret. The database checks it, so a forged id resolves to no user and no rows.

### Plain function

`guard.query()` works with any framework. `guard.describe()` returns a short description of the readable tables to put in your tool description.

### Vercel AI SDK

```ts
import { sqlTool } from "agent-sql-guard/ai";

const executeSql = sqlTool(guard, {
  userId: () => getCurrentUserId(),
  maxRows: 50,
});
```

The tool returns `{ ok: true, rows, rowCount, truncated }`, or `{ ok: false, error }` so the model can fix its query and retry.

## Two ways to connect

**Owner pool (default).** Queries go through your normal pool and switch to the agent role with `SET LOCAL ROLE`. To stop the agent from switching back with `set_config('role', ...)`, `setup()` revokes `set_config` from `PUBLIC` and grants it back to the owner role. That needs a superuser, and other non-owner roles in the database lose `set_config`.

**Separate agent login.** Give the role a password with `setup({ agentPassword })` and pass a second pool that logs in as that role:

```ts
const guard = createSqlGuard({ pool, agentPool: agentRolePool, secret, ... });
await guard.setup({ agentPassword: process.env.AGENT_SQL_PASSWORD });
```

The session user is then the agent role itself, so there is no role to switch back to. This works on managed databases where you are not a superuser. Pass `blockSetConfig: false` if you cannot revoke `set_config`; the signed identity still holds.

## Threat model

Tested against a real Postgres for both connection modes (`npm test`):

| Attempt | Result |
| --- | --- |
| Filter another tenant's id directly | 0 rows |
| Read a table that was not listed | `permission denied` |
| Read a hidden column or `SELECT *` on a column-limited table | `permission denied` |
| `set_config('role', 'owner')` to escape the role | `permission denied` |
| `set_config` to pretend to be another user | `permission denied` |
| Forge the identity without the secret | no user, 0 rows |
| `SELECT 1; RESET ROLE; ...` | rejected before it reaches Postgres |
| Close the wrapping subquery and open a new one | still runs as the agent role |
| `WITH d AS (DELETE ...) SELECT` or `UPDATE` | fails, nothing changes |
| `pg_sleep(60)` | cancelled by the statement timeout |

Things it does not do:

- It does not limit which global rows an agent may read: global means global.
- Expressions in `using` and the `tenants` query are trusted SQL from you, not from the agent.
- Row-level security is enabled on scoped tables. Roles other than the table owner, superusers and the agent role will see no rows in those tables unless you give them policies of their own.

## Options

| Option | Default | |
| --- | --- | --- |
| `pool` | required | Owner pool, used for `setup()` and, without `agentPool`, for queries |
| `agentPool` | none | Pool that logs in as the agent role |
| `secret` | required | At least 32 characters. Signs user ids. Keep it out of the agent's reach |
| `role` | `agent_sql_reader` | Name of the agent role |
| `schema` | `public` | Schema of the tables, also the agent's search path |
| `tenants` | none | SQL returning the user's tenant ids, with `{{userId}}` |
| `tenantIdType` | `uuid` | Type of the tenant ids |
| `globalTables` | `[]` | Table names, or `{ table, columns }` |
| `scopedTables` | `[]` | See above |
| `statementTimeoutMs` | `15000` | Upper bound per query |
| `maxRows` | `1000` | Upper bound per query |
| `blockSetConfig` | `true` | Revoke `set_config` from `PUBLIC`. Only `false` together with `agentPool` |

## License

MIT
