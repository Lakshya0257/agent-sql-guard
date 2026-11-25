import { assertIdentifier, assertTypeName, SqlGuardConfigError } from "./identifiers";
import type { GlobalTable, ScopedTable, SqlGuardOptions } from "./types";

export type ScopeRule =
  | { kind: "tenant"; column: string }
  | { kind: "user"; column: string }
  | { kind: "parent"; column: string; table: string; key: string }
  | { kind: "custom"; using: string };

export interface ResolvedTable {
  table: string;
  columns?: string[];
  scope?: ScopeRule;
}

export interface ResolvedConfig {
  role: string;
  schema: string;
  tenants?: string;
  tenantIdType: string;
  globalTables: ResolvedTable[];
  scopedTables: ResolvedTable[];
  statementTimeoutMs: number;
  maxRows: number;
  blockSetConfig: boolean;
  separateAgentConnection: boolean;
}

const DEFAULT_ROLE = "agent_sql_reader";

const resolveColumns = (table: string, columns?: string[]) => {
  if (!columns) return undefined;
  if (columns.length === 0) throw new SqlGuardConfigError(`Table "${table}" has an empty columns list. Leave it out to allow every column.`);
  return columns.map((column) => assertIdentifier(column, `Column of ${table}`));
};

const resolveScope = (entry: ScopedTable): ScopeRule => {
  const rules = [
    "tenantColumn" in entry && entry.tenantColumn !== undefined,
    "userColumn" in entry && entry.userColumn !== undefined,
    "parent" in entry && entry.parent !== undefined,
    "using" in entry && entry.using !== undefined,
  ].filter(Boolean).length;
  if (rules !== 1) {
    throw new SqlGuardConfigError(`Scoped table "${entry.table}" needs exactly one of tenantColumn, userColumn, parent or using.`);
  }
  if ("tenantColumn" in entry) return { kind: "tenant", column: assertIdentifier(entry.tenantColumn, `tenantColumn of ${entry.table}`) };
  if ("userColumn" in entry) return { kind: "user", column: assertIdentifier(entry.userColumn, `userColumn of ${entry.table}`) };
  if ("parent" in entry) {
    return {
      kind: "parent",
      column: assertIdentifier(entry.parent.column, `parent.column of ${entry.table}`),
      table: assertIdentifier(entry.parent.table, `parent.table of ${entry.table}`),
      key: assertIdentifier(entry.parent.key ?? "id", `parent.key of ${entry.table}`),
    };
  }
  if (!entry.using.trim()) throw new SqlGuardConfigError(`Scoped table "${entry.table}" has an empty using expression.`);
  return { kind: "custom", using: entry.using };
};

export const resolveConfig = (options: SqlGuardOptions): ResolvedConfig => {
  if (!options.pool) throw new SqlGuardConfigError("pool is required.");
  if (typeof options.secret !== "string" || options.secret.length < 32) {
    throw new SqlGuardConfigError("secret must be a string of at least 32 characters. Keep it out of the database and the agent's reach.");
  }

  const role = assertIdentifier(options.role ?? DEFAULT_ROLE, "role");
  const schema = assertIdentifier(options.schema ?? "public", "schema");
  const tenantIdType = assertTypeName(options.tenantIdType ?? "uuid");

  const seen = new Set<string>();
  const claim = (table: string) => {
    if (seen.has(table)) throw new SqlGuardConfigError(`Table "${table}" is listed more than once.`);
    seen.add(table);
  };

  const globalTables = (options.globalTables ?? []).map((entry): ResolvedTable => {
    const item: GlobalTable = typeof entry === "string" ? { table: entry } : entry;
    const table = assertIdentifier(item.table, "Global table");
    claim(table);
    return { table, columns: resolveColumns(table, item.columns) };
  });

  const scopedTables = (options.scopedTables ?? []).map((entry): ResolvedTable => {
    const table = assertIdentifier(entry.table, "Scoped table");
    claim(table);
    return { table, columns: resolveColumns(table, entry.columns), scope: resolveScope(entry) };
  });

  for (const item of scopedTables) {
    if (item.scope?.kind === "tenant" && !options.tenants) {
      throw new SqlGuardConfigError(`Table "${item.table}" is scoped by tenantColumn, so the tenants query is required.`);
    }
    if (item.scope?.kind === "parent" && !seen.has(item.scope.table)) {
      throw new SqlGuardConfigError(`Table "${item.table}" is scoped through "${item.scope.table}", which must be listed as a global or scoped table too.`);
    }
  }

  if (options.tenants !== undefined && !options.tenants.includes("{{userId}}")) {
    throw new SqlGuardConfigError("tenants must use {{userId}} where the current user's id goes.");
  }

  const statementTimeoutMs = Math.floor(options.statementTimeoutMs ?? 15000);
  const maxRows = Math.floor(options.maxRows ?? 1000);
  if (!(statementTimeoutMs >= 100)) throw new SqlGuardConfigError("statementTimeoutMs must be at least 100.");
  if (!(maxRows >= 1)) throw new SqlGuardConfigError("maxRows must be at least 1.");

  if (options.blockSetConfig === false && !options.agentPool) {
    throw new SqlGuardConfigError(
      "blockSetConfig can only be turned off together with agentPool. Over the owner pool, set_config would let the agent switch back to the owner role.",
    );
  }

  return {
    role,
    schema,
    tenants: options.tenants,
    tenantIdType,
    globalTables,
    scopedTables,
    statementTimeoutMs,
    maxRows,
    blockSetConfig: options.blockSetConfig ?? true,
    separateAgentConnection: Boolean(options.agentPool),
  };
};
