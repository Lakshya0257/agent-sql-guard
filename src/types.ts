export interface QueryableClient {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
  release(error?: Error | boolean): void;
}

export interface ConnectionPool {
  connect(): Promise<QueryableClient>;
}

interface ScopedTableBase {
  table: string;
  columns?: string[];
}

export interface TenantScopedTable extends ScopedTableBase {
  tenantColumn: string;
}

export interface UserScopedTable extends ScopedTableBase {
  userColumn: string;
}

export interface ParentScopedTable extends ScopedTableBase {
  parent: {
    column: string;
    table: string;
    key?: string;
  };
}

export interface CustomScopedTable extends ScopedTableBase {
  using: string;
}

export type ScopedTable = TenantScopedTable | UserScopedTable | ParentScopedTable | CustomScopedTable;

export interface GlobalTable {
  table: string;
  columns?: string[];
}

export interface SqlGuardOptions {
  pool: ConnectionPool;
  agentPool?: ConnectionPool;
  secret: string;
  role?: string;
  schema?: string;
  tenants?: string;
  tenantIdType?: string;
  globalTables?: (string | GlobalTable)[];
  scopedTables?: ScopedTable[];
  statementTimeoutMs?: number;
  maxRows?: number;
  blockSetConfig?: boolean;
}

export interface QueryOptions {
  maxRows?: number;
  statementTimeoutMs?: number;
}

export interface QueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number;
  truncated: boolean;
}

export interface SqlGuard {
  readonly role: string;
  readonly schema: string;
  setup(options?: { agentPassword?: string }): Promise<void>;
  setupStatements(): string[];
  query<Row = Record<string, unknown>>(userId: string, sql: string, options?: QueryOptions): Promise<QueryResult<Row>>;
  describe(): string;
}
