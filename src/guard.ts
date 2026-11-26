import { createHash } from "node:crypto";
import { resolveConfig, type ResolvedConfig } from "./config";
import { quoteIdentifier, SqlGuardConfigError } from "./identifiers";
import { buildSetupStatements, names, SIGNATURE_SETTING, USER_SETTING } from "./statements";
import type { QueryableClient, QueryOptions, QueryResult, SqlGuard, SqlGuardOptions } from "./types";

export class SqlGuardQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlGuardQueryError";
  }
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

export const signUserId = (secret: string, userId: string) => sha256(`${secret}:${sha256(`${secret}:${userId}`)}`);

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const assertUserId = (userId: string) => {
  if (typeof userId !== "string" || userId.length === 0 || userId.length > 256 || /[\\\u0000-\u001f]/.test(userId)) {
    throw new SqlGuardQueryError("userId must be a non-empty string of up to 256 printable characters.");
  }
};

export const prepareSql = (sql: string) => {
  if (typeof sql !== "string") throw new SqlGuardQueryError("sql must be a string.");
  const body = sql.trim().replace(/;+\s*$/, "").trim();
  if (!body) throw new SqlGuardQueryError("Send one SELECT statement.");
  if (body.includes(";")) throw new SqlGuardQueryError("Send exactly one SELECT statement, without semicolons inside it.");
  return body;
};

const withTransaction = async <T>(client: QueryableClient, run: () => Promise<T>, commit: boolean) => {
  await client.query("BEGIN");
  try {
    const result = await run();
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
};

const describeTables = (config: ResolvedConfig) => {
  const line = (table: string, columns?: string[]) => (columns ? `${table} (only: ${columns.join(", ")})` : table);
  const parts = [
    "The database enforces what you can read. Every query runs read-only, as one SELECT, with a time limit.",
    config.globalTables.length
      ? `Shared tables, readable in full: ${config.globalTables.map((t) => line(t.table, t.columns)).join(", ")}.`
      : "",
    config.scopedTables.length
      ? `Tables limited to the current user's own rows: ${config.scopedTables.map((t) => line(t.table, t.columns)).join(", ")}.`
      : "",
    "Any other table returns permission denied. Where only some columns are readable, list them instead of using SELECT *.",
  ];
  return parts.filter(Boolean).join("\n");
};

export const createSqlGuard = (options: SqlGuardOptions): SqlGuard => {
  const config = resolveConfig(options);
  const statements = buildSetupStatements(config);
  const n = names(config);

  const setup: SqlGuard["setup"] = async (setupOptions) => {
    const client = await options.pool.connect();
    try {
      await withTransaction(
        client,
        async () => {
          for (const statement of statements) {
            await client.query(statement);
          }
          await client.query(`DELETE FROM ${n.secretTable}`);
          await client.query(`INSERT INTO ${n.secretTable} (secret) VALUES ($1)`, [options.secret]);
          if (setupOptions?.agentPassword) {
            const [row] = (await client.query(`SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql`, [config.role, setupOptions.agentPassword])).rows;
            await client.query(row.sql);
          }
        },
        true,
      );
    } finally {
      client.release();
    }
  };

  const query: SqlGuard["query"] = async <Row>(userId: string, sql: string, queryOptions?: QueryOptions): Promise<QueryResult<Row>> => {
    assertUserId(userId);
    const body = prepareSql(sql);
    const maxRows = Math.max(1, Math.floor(Math.min(queryOptions?.maxRows ?? config.maxRows, config.maxRows)));
    const timeout = Math.max(100, Math.floor(Math.min(queryOptions?.statementTimeoutMs ?? config.statementTimeoutMs, config.statementTimeoutMs)));
    const signature = signUserId(options.secret, userId);

    const client = await (options.agentPool ?? options.pool).connect();
    try {
      const rows = await withTransaction(
        client,
        async () => {
          await client.query("SET TRANSACTION READ ONLY");
          await client.query(`SET LOCAL statement_timeout = ${timeout}`);
          await client.query(`SET LOCAL search_path = ${quoteIdentifier(config.schema)}`);
          await client.query(`SET LOCAL ${USER_SETTING} = ${literal(userId)}`);
          await client.query(`SET LOCAL ${SIGNATURE_SETTING} = ${literal(signature)}`);
          if (!config.separateAgentConnection) {
            await client.query(`SET LOCAL ROLE ${quoteIdentifier(config.role)}`);
          }
          const result = await client.query(`SELECT * FROM (\n${body}\n) AS agent_sql_guard_query LIMIT ${maxRows + 1}`);
          return result.rows as Row[];
        },
        false,
      );
      const truncated = rows.length > maxRows;
      const limited = truncated ? rows.slice(0, maxRows) : rows;
      return { rows: limited, rowCount: limited.length, truncated };
    } finally {
      client.release();
    }
  };

  return {
    role: config.role,
    schema: config.schema,
    setup,
    setupStatements: () => [...statements],
    query,
    describe: () => describeTables(config),
  };
};

export { SqlGuardConfigError };
