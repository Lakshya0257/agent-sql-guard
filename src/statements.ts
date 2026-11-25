import type { ResolvedConfig, ResolvedTable, ScopeRule } from "./config";
import { qualified, quoteIdentifier } from "./identifiers";

export const USER_SETTING = "agent_sql_guard.user_id";
export const SIGNATURE_SETTING = "agent_sql_guard.user_signature";

export const names = (config: ResolvedConfig) => ({
  role: quoteIdentifier(config.role),
  secretTable: qualified(config.schema, `${config.role}_secret`),
  userFunction: qualified(config.schema, `${config.role}_user`),
  tenantsFunction: qualified(config.schema, `${config.role}_tenants`),
  policy: quoteIdentifier(`${config.role}_scope`),
});

const usingExpression = (config: ResolvedConfig, scope: ScopeRule) => {
  const n = names(config);
  switch (scope.kind) {
    case "tenant":
      return `${quoteIdentifier(scope.column)} IN (SELECT ${n.tenantsFunction}())`;
    case "user":
      return `${quoteIdentifier(scope.column)}::text = ${n.userFunction}()`;
    case "parent":
      return `${quoteIdentifier(scope.column)} IN (SELECT ${quoteIdentifier(scope.key)} FROM ${qualified(config.schema, scope.table)})`;
    case "custom":
      return scope.using
        .replaceAll("{{userId}}", `${n.userFunction}()`)
        .replaceAll("{{tenantIds}}", `(SELECT ${n.tenantsFunction}())`);
  }
};

const grantSelect = (config: ResolvedConfig, item: ResolvedTable) => {
  const table = qualified(config.schema, item.table);
  const role = names(config).role;
  return item.columns
    ? `GRANT SELECT (${item.columns.map(quoteIdentifier).join(", ")}) ON ${table} TO ${role}`
    : `GRANT SELECT ON ${table} TO ${role}`;
};

const signatureCheck = (secret: string, user: string) =>
  `encode(sha256(convert_to(${secret} || ':' || encode(sha256(convert_to(${secret} || ':' || ${user}, 'UTF8')), 'hex'), 'UTF8')), 'hex')`;

export const buildSetupStatements = (config: ResolvedConfig): string[] => {
  const n = names(config);
  const schema = quoteIdentifier(config.schema);

  const statements = [
    `DO $guard$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${config.role}') THEN
        CREATE ROLE ${n.role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION;
      END IF;
    END $guard$`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${n.role}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM ${n.role}`,
    `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schema} FROM ${n.role}`,
    `GRANT USAGE ON SCHEMA ${schema} TO ${n.role}`,
    `CREATE TABLE IF NOT EXISTS ${n.secretTable} (secret text NOT NULL)`,
    `REVOKE ALL ON ${n.secretTable} FROM PUBLIC`,
    `CREATE OR REPLACE FUNCTION ${n.userFunction}() RETURNS text
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $guard$
        SELECT c.u
        FROM ${n.secretTable} k,
             (SELECT current_setting('${USER_SETTING}', true) AS u, current_setting('${SIGNATURE_SETTING}', true) AS s) c
        WHERE c.u IS NOT NULL AND c.u <> '' AND c.s = ${signatureCheck("k.secret", "c.u")}
        LIMIT 1
      $guard$`,
    `REVOKE ALL ON FUNCTION ${n.userFunction}() FROM PUBLIC`,
    `GRANT EXECUTE ON FUNCTION ${n.userFunction}() TO ${n.role}`,
  ];

  if (config.tenants) {
    const body = config.tenants.replaceAll("{{userId}}", `${n.userFunction}()`);
    statements.push(
      `CREATE OR REPLACE FUNCTION ${n.tenantsFunction}() RETURNS SETOF ${config.tenantIdType}
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ${schema}, pg_catalog AS $guard$
          ${body}
        $guard$`,
      `REVOKE ALL ON FUNCTION ${n.tenantsFunction}() FROM PUBLIC`,
      `GRANT EXECUTE ON FUNCTION ${n.tenantsFunction}() TO ${n.role}`,
    );
  }

  if (config.blockSetConfig) {
    statements.push(
      `REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC`,
      `GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO CURRENT_USER`,
    );
  }

  for (const item of config.globalTables) {
    statements.push(grantSelect(config, item));
  }

  for (const item of config.scopedTables) {
    const table = qualified(config.schema, item.table);
    statements.push(
      grantSelect(config, item),
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
      `DROP POLICY IF EXISTS ${n.policy} ON ${table}`,
      `CREATE POLICY ${n.policy} ON ${table} AS PERMISSIVE FOR SELECT TO ${n.role} USING (${usingExpression(config, item.scope!)})`,
    );
  }

  return statements;
};
