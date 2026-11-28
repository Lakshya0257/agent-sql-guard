import { describe, expect, it } from "vitest";
import { createSqlGuard, prepareSql, SqlGuardConfigError } from "../src";
import { guardOptions } from "./fixtures";

const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };

describe("configuration", () => {
  it("requires a long secret", () => {
    expect(() => createSqlGuard({ ...guardOptions, pool, secret: "short" })).toThrow(SqlGuardConfigError);
  });

  it("rejects identifiers that are not plain", () => {
    expect(() => createSqlGuard({ ...guardOptions, pool, globalTables: ['company"; DROP TABLE x; --'] })).toThrow(/plain identifier/);
    expect(() => createSqlGuard({ ...guardOptions, pool, role: "agent role" })).toThrow(/plain identifier/);
  });

  it("needs exactly one scope rule per table", () => {
    expect(() =>
      createSqlGuard({ ...guardOptions, pool, scopedTables: [{ table: "x", tenantColumn: "a", userColumn: "b" } as never] }),
    ).toThrow(/exactly one/);
  });

  it("needs the tenants query for tenant-scoped tables", () => {
    expect(() => createSqlGuard({ ...guardOptions, pool, tenants: undefined })).toThrow(/tenants query/);
  });

  it("needs the parent table to be listed", () => {
    expect(() =>
      createSqlGuard({ ...guardOptions, pool, scopedTables: [{ table: "child", parent: { column: "parentId", table: "missing" } }] }),
    ).toThrow(/must be listed/);
  });

  it("refuses to turn off the set_config block without a separate agent connection", () => {
    expect(() => createSqlGuard({ ...guardOptions, pool, blockSetConfig: false })).toThrow(/agentPool/);
  });

  it("builds deterministic setup statements", () => {
    const guard = createSqlGuard({ ...guardOptions, pool });
    const statements = guard.setupStatements();
    expect(statements.some((s) => s.includes(`CREATE POLICY "agent_sql_reader_scope" ON "app"."prospect"`))).toBe(true);
    expect(statements.some((s) => s.includes(`GRANT SELECT ("id", "organizationId", "email") ON "app"."mail_account"`))).toBe(true);
    expect(statements.join("\n")).not.toContain(guardOptions.secret);
  });
});

describe("prepareSql", () => {
  it("strips trailing semicolons", () => {
    expect(prepareSql("SELECT 1;  ")).toBe("SELECT 1");
  });

  it("rejects stacked statements", () => {
    expect(() => prepareSql("SELECT 1; SELECT 2")).toThrow(/exactly one/);
  });
});
