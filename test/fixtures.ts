import { Pool } from "pg";

export const ALICE = "11111111-1111-1111-1111-111111111111";
export const BOB = "22222222-2222-2222-2222-222222222222";
export const ACME = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
export const GLOBEX = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
export const INITECH = "cccccccc-cccc-cccc-cccc-cccccccccccc";

export const SECRET = "test-secret-that-is-long-enough-1234567890";

export const seed = async (pool: Pool) => {
  await pool.query(`
    DROP SCHEMA IF EXISTS app CASCADE;
    CREATE SCHEMA app;
    CREATE TABLE app.organization (id uuid PRIMARY KEY, name text NOT NULL);
    CREATE TABLE app.profile (id serial PRIMARY KEY, "userId" uuid NOT NULL, "organizationId" uuid NOT NULL REFERENCES app.organization(id), email text);
    CREATE TABLE app.prospect (id serial PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES app.organization(id), name text NOT NULL);
    CREATE TABLE app.prospect_event (id serial PRIMARY KEY, "prospectId" int NOT NULL REFERENCES app.prospect(id), kind text NOT NULL);
    CREATE TABLE app.note (id serial PRIMARY KEY, "userId" uuid NOT NULL, body text NOT NULL);
    CREATE TABLE app.mail_account (id serial PRIMARY KEY, "organizationId" uuid NOT NULL, email text NOT NULL, "accessToken" text NOT NULL);
    CREATE TABLE app.api_key (id serial PRIMARY KEY, "organizationId" uuid NOT NULL, "keyHash" text NOT NULL);
    CREATE TABLE app.company (id serial PRIMARY KEY, name text NOT NULL);

    INSERT INTO app.organization VALUES ('${ACME}', 'Acme'), ('${GLOBEX}', 'Globex'), ('${INITECH}', 'Initech');
    INSERT INTO app.profile ("userId", "organizationId", email) VALUES
      ('${ALICE}', '${ACME}', 'alice@acme.test'),
      ('${ALICE}', '${GLOBEX}', 'alice@globex.test'),
      ('${BOB}', '${INITECH}', 'bob@initech.test');
    INSERT INTO app.prospect ("organizationId", name) VALUES
      ('${ACME}', 'Acme lead 1'), ('${ACME}', 'Acme lead 2'), ('${GLOBEX}', 'Globex lead'), ('${INITECH}', 'Initech lead 1'), ('${INITECH}', 'Initech lead 2');
    INSERT INTO app.prospect_event ("prospectId", kind) SELECT id, 'connection_sent' FROM app.prospect;
    INSERT INTO app.note ("userId", body) VALUES ('${ALICE}', 'alice note'), ('${BOB}', 'bob note');
    INSERT INTO app.mail_account ("organizationId", email, "accessToken") VALUES ('${ACME}', 'sales@acme.test', 'acme-token'), ('${INITECH}', 'sales@initech.test', 'initech-token');
    INSERT INTO app.api_key ("organizationId", "keyHash") VALUES ('${ACME}', 'hash-1');
    INSERT INTO app.company (name) SELECT 'Company ' || g FROM generate_series(1, 50) g;
  `);
};

export const guardOptions = {
  secret: SECRET,
  schema: "app",
  tenants: `SELECT "organizationId" FROM app.profile WHERE "userId"::text = {{userId}}`,
  globalTables: ["company"],
  scopedTables: [
    { table: "organization", using: `id IN {{tenantIds}}` },
    { table: "profile", tenantColumn: "organizationId" },
    { table: "prospect", tenantColumn: "organizationId" },
    { table: "prospect_event", parent: { column: "prospectId", table: "prospect" } },
    { table: "note", userColumn: "userId" },
    { table: "mail_account", tenantColumn: "organizationId", columns: ["id", "organizationId", "email"] },
  ],
  statementTimeoutMs: 2000,
  maxRows: 20,
};
