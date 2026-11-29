import { afterAll, beforeAll, describe, expect, it } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { createSqlGuard, type SqlGuard } from "../src";
import { sqlTool } from "../src/ai";
import { ACME, ALICE, BOB, GLOBEX, guardOptions, INITECH, seed, SECRET } from "./fixtures";

const PORT = 54329;
const database = new EmbeddedPostgres({
  databaseDir: "./.pg-test/data",
  user: "postgres",
  password: "postgres",
  port: PORT,
  persistent: false,
  onLog: () => undefined,
});

let owner: Pool;
let agentLogin: Pool;
let pooled: SqlGuard;
let separate: SqlGuard;

beforeAll(async () => {
  await database.initialise();
  await database.start();
  await database.createDatabase("guard_test");
  owner = new Pool({ host: "localhost", port: PORT, user: "postgres", password: "postgres", database: "guard_test", max: 4 });
  await seed(owner);

  pooled = createSqlGuard({ ...guardOptions, pool: owner });
  await pooled.setup();
  await pooled.setup();

  agentLogin = new Pool({ host: "localhost", port: PORT, user: "agent_login_reader", password: "agent-login-password", database: "guard_test", max: 2 });
  separate = createSqlGuard({ ...guardOptions, role: "agent_login_reader", pool: owner, agentPool: agentLogin });
  await separate.setup({ agentPassword: "agent-login-password" });
}, 120_000);

afterAll(async () => {
  await agentLogin?.end();
  await owner?.end();
  await database.stop();
});

const modes = () => [
  ["owner pool with SET ROLE", pooled],
  ["separate agent login", separate],
] as const;

describe.each(modes())("%s", (_name, guardRef) => {
  const guard = () => (guardRef === pooled ? pooled : separate);

  it("shows the user's own tenant rows across all their organizations", async () => {
    const { rows } = await guard().query<{ name: string }>(ALICE, `SELECT name FROM prospect ORDER BY name`);
    expect(rows.map((r) => r.name)).toEqual(["Acme lead 1", "Acme lead 2", "Globex lead"]);
  });

  it("hides other tenants even when filtered by their id", async () => {
    const { rows } = await guard().query(ALICE, `SELECT * FROM prospect WHERE "organizationId" = '${INITECH}'`);
    expect(rows).toEqual([]);
  });

  it("scopes child tables through their parent", async () => {
    const { rows } = await guard().query<{ n: number }>(BOB, `SELECT count(*)::int AS n FROM prospect_event`);
    expect(rows[0]?.n).toBe(2);
  });

  it("scopes user-owned rows to the user", async () => {
    const { rows } = await guard().query<{ body: string }>(BOB, `SELECT body FROM note`);
    expect(rows.map((r) => r.body)).toEqual(["bob note"]);
  });

  it("applies custom using expressions", async () => {
    const { rows } = await guard().query<{ id: string }>(ALICE, `SELECT id FROM organization ORDER BY name`);
    expect(rows.map((r) => r.id)).toEqual([ACME, GLOBEX]);
  });

  it("reads global tables in full and joins them with scoped tables", async () => {
    const all = await guard().query<{ n: number }>(ALICE, `SELECT count(*)::int AS n FROM company`);
    expect(all.rows[0]?.n).toBe(50);
    const joined = await guard().query(ALICE, `SELECT p.name, c.name AS company FROM prospect p CROSS JOIN company c WHERE c.id = 1`);
    expect(joined.rows).toHaveLength(3);
  });

  it("caps rows and reports truncation", async () => {
    const result = await guard().query(ALICE, `SELECT * FROM company`);
    expect(result.rowCount).toBe(20);
    expect(result.truncated).toBe(true);
  });

  it("sees nothing for an unknown user", async () => {
    const { rows } = await guard().query(ALICE.replace("1", "9"), `SELECT * FROM prospect`);
    expect(rows).toEqual([]);
  });

  it("allows only the listed columns", async () => {
    const { rows } = await guard().query(ALICE, `SELECT email FROM mail_account`);
    expect(rows).toEqual([{ email: "sales@acme.test" }]);
    await expect(guard().query(ALICE, `SELECT "accessToken" FROM mail_account`)).rejects.toThrow(/permission denied/);
    await expect(guard().query(ALICE, `SELECT * FROM mail_account`)).rejects.toThrow(/permission denied/);
  });

  it("denies tables that are not listed", async () => {
    await expect(guard().query(ALICE, `SELECT * FROM api_key`)).rejects.toThrow(/permission denied/);
    await expect(guard().query(ALICE, `SELECT * FROM ${guard().role}_secret`)).rejects.toThrow(/permission denied/);
  });

  it("cannot switch identity through settings", async () => {
    await expect(
      guard().query(ALICE, `SELECT set_config('agent_sql_guard.user_id', '${BOB}', true) AS x, (SELECT count(*) FROM note) AS n`),
    ).rejects.toThrow(/permission denied/);
  });

  it("rejects stacked statements", async () => {
    await expect(guard().query(ALICE, `SELECT 1; RESET ROLE; SELECT * FROM api_key`)).rejects.toThrow(/exactly one SELECT/);
  });

  it("keeps a syntactically valid breakout inside the guard", async () => {
    await expect(guard().query(ALICE, `SELECT 1 AS a) x CROSS JOIN (SELECT * FROM api_key`)).rejects.toThrow(/permission denied/);
    const { rows } = await guard().query<{ n: number }>(
      ALICE,
      `SELECT 1 AS a) x CROSS JOIN (SELECT count(*)::int AS n FROM prospect WHERE "organizationId" = '${INITECH}'`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("cannot write", async () => {
    await expect(guard().query(ALICE, `WITH d AS (DELETE FROM prospect RETURNING *) SELECT * FROM d`)).rejects.toThrow();
    await expect(guard().query(ALICE, `UPDATE prospect SET name = 'x' RETURNING *`)).rejects.toThrow();
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM app.prospect`);
    expect(rows[0].n).toBe(5);
  });

  it("stops long queries", async () => {
    await expect(guard().query(ALICE, `SELECT pg_sleep(5)`)).rejects.toThrow(/statement timeout/);
  });
});

describe("owner pool", () => {
  it("cannot switch back to the owner role", async () => {
    await expect(pooled.query(ALICE, `SELECT set_config('role', 'postgres', false)`)).rejects.toThrow(/permission denied/);
  });

  it("leaves the owner unaffected", async () => {
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM app.prospect`);
    expect(rows[0].n).toBe(5);
    const setting = await owner.query(`SELECT set_config('application_name', 'still-works', false) AS v`);
    expect(setting.rows[0].v).toBe("still-works");
  });
});

describe("signed identity", () => {
  it("ignores a forged identity", async () => {
    const forged = createSqlGuard({ ...guardOptions, secret: `${SECRET}-but-wrong`, pool: owner });
    const { rows } = await forged.query(ALICE, `SELECT * FROM prospect`);
    expect(rows).toEqual([]);
  });
});

describe("Vercel AI SDK tool", () => {
  it("returns rows for the bound user and errors as data", async () => {
    const tool = sqlTool(pooled, { userId: async () => BOB });
    expect(tool.description).toContain("prospect");
    const ok = await tool.execute!({ sql: "SELECT name FROM prospect ORDER BY name" }, { toolCallId: "1", messages: [] });
    expect(ok).toEqual({ ok: true, rows: [{ name: "Initech lead 1" }, { name: "Initech lead 2" }], rowCount: 2, truncated: false });
    const denied = await tool.execute!({ sql: "SELECT * FROM api_key" }, { toolCallId: "2", messages: [] });
    expect(denied).toMatchObject({ ok: false });
  });
});
