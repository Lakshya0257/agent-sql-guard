import { afterAll, beforeAll, describe, expect, it } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { createSqlGuard, type SqlGuard } from "../src";

const PORT = 54330;
const PRIYA = "11111111-1111-1111-1111-111111111111";
const ARJUN = "22222222-2222-2222-2222-222222222222";
const MEERA = "33333333-3333-3333-3333-333333333333";

const database = new EmbeddedPostgres({
  databaseDir: "./.pg-test/instagram",
  user: "postgres",
  password: "postgres",
  port: PORT,
  persistent: false,
  onLog: () => undefined,
});

let pool: Pool;
let guard: SqlGuard;

beforeAll(async () => {
  await database.initialise();
  await database.start();
  await database.createDatabase("instagram");
  pool = new Pool({ host: "localhost", port: PORT, user: "postgres", password: "postgres", database: "instagram", max: 3 });

  await pool.query(`
    CREATE TABLE users (id uuid PRIMARY KEY, username text, bio text, avatar_url text, email text, password_hash text);
    CREATE TABLE posts (id serial PRIMARY KEY, user_id uuid, caption text, created_at timestamptz DEFAULT now());
    CREATE TABLE comments (id serial PRIMARY KEY, post_id int, user_id uuid, body text);
    CREATE TABLE likes (user_id uuid, post_id int);
    CREATE TABLE follows (follower_id uuid, following_id uuid);
    CREATE TABLE saved_posts (user_id uuid, post_id int);
    CREATE TABLE notifications (id serial PRIMARY KEY, user_id uuid, text text);
    CREATE TABLE conversations (id serial PRIMARY KEY, title text);
    CREATE TABLE conversation_members (conversation_id int, user_id uuid);
    CREATE TABLE messages (id serial PRIMARY KEY, conversation_id int, sender_id uuid, body text);
    CREATE TABLE sessions (id serial PRIMARY KEY, user_id uuid, token text);

    INSERT INTO users VALUES
      ('${PRIYA}', 'priya', 'Chai and code', 'p.png', 'priya@mail.test', 'hash-p'),
      ('${ARJUN}', 'arjun', 'Runner', 'a.png', 'arjun@mail.test', 'hash-a'),
      ('${MEERA}', 'meera', 'Photos', 'm.png', 'meera@mail.test', 'hash-m');
    INSERT INTO posts (user_id, caption) VALUES ('${ARJUN}', 'Morning run'), ('${MEERA}', 'Sunset'), ('${PRIYA}', 'New laptop');
    INSERT INTO saved_posts VALUES ('${PRIYA}', 2), ('${ARJUN}', 3);
    INSERT INTO notifications (user_id, text) VALUES ('${PRIYA}', 'arjun liked your post'), ('${ARJUN}', 'meera followed you');
    INSERT INTO conversations (title) VALUES ('Priya and Arjun'), ('Weekend trip'), ('Arjun and Meera');
    INSERT INTO conversation_members VALUES
      (1, '${PRIYA}'), (1, '${ARJUN}'),
      (2, '${PRIYA}'), (2, '${ARJUN}'), (2, '${MEERA}'),
      (3, '${ARJUN}'), (3, '${MEERA}');
    INSERT INTO messages (conversation_id, sender_id, body) VALUES
      (1, '${ARJUN}', 'Run tomorrow?'), (2, '${MEERA}', 'Goa or Manali?'), (3, '${MEERA}', 'Secret plan for Priya''s birthday');
    INSERT INTO sessions (user_id, token) VALUES ('${PRIYA}', 'token-p');
  `);

  guard = createSqlGuard({
    pool,
    secret: "instagram-example-secret-0123456789abcdef",
    tenants: `SELECT conversation_id FROM conversation_members WHERE user_id::text = {{userId}}`,
    tenantIdType: "int",
    globalTables: ["posts", "comments", "likes", "follows", { table: "users", columns: ["id", "username", "bio", "avatar_url"] }],
    scopedTables: [
      { table: "saved_posts", userColumn: "user_id" },
      { table: "notifications", userColumn: "user_id" },
      { table: "conversations", using: "id IN {{tenantIds}}" },
      { table: "conversation_members", tenantColumn: "conversation_id" },
      { table: "messages", parent: { column: "conversation_id", table: "conversations" } },
    ],
  });
  await guard.setup();
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database.stop();
});

describe("README Instagram example, as Priya", () => {
  it("joins messages, conversations and senders and sees only her chats", async () => {
    const { rows } = await guard.query<{ title: string; body: string; sender: string }>(
      PRIYA,
      `SELECT c.title, m.body, u.username AS sender
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       JOIN users u ON u.id = m.sender_id
       ORDER BY m.id DESC
       LIMIT 20`,
    );
    expect(rows).toEqual([
      { title: "Weekend trip", body: "Goa or Manali?", sender: "meera" },
      { title: "Priya and Arjun", body: "Run tomorrow?", sender: "arjun" },
    ]);
  });

  it("reads anyone's posts", async () => {
    const { rows } = await guard.query(PRIYA, `SELECT caption FROM posts WHERE user_id = '${ARJUN}'`);
    expect(rows).toEqual([{ caption: "Morning run" }]);
  });

  it("sees only her own saved posts", async () => {
    expect((await guard.query(PRIYA, `SELECT post_id FROM saved_posts`)).rows).toEqual([{ post_id: 2 }]);
    expect((await guard.query(PRIYA, `SELECT * FROM saved_posts WHERE user_id = '${ARJUN}'`)).rows).toEqual([]);
  });

  it("cannot read a chat she is not in", async () => {
    expect((await guard.query(PRIYA, `SELECT body FROM messages WHERE conversation_id = 3`)).rows).toEqual([]);
  });

  it("reads public profiles but not emails, passwords or sessions", async () => {
    expect((await guard.query(PRIYA, `SELECT username, bio FROM users ORDER BY username`)).rowCount).toBe(3);
    await expect(guard.query(PRIYA, `SELECT email FROM users`)).rejects.toThrow(/permission denied/);
    await expect(guard.query(PRIYA, `SELECT * FROM users`)).rejects.toThrow(/permission denied/);
    await expect(guard.query(PRIYA, `SELECT * FROM sessions`)).rejects.toThrow(/permission denied/);
  });

  it("cannot delete", async () => {
    await expect(guard.query(PRIYA, `DELETE FROM posts`)).rejects.toThrow();
    expect((await pool.query(`SELECT count(*)::int AS n FROM posts`)).rows[0].n).toBe(3);
  });
});

describe("README Instagram example, as Meera", () => {
  it("sees the birthday chat Priya cannot", async () => {
    const { rows } = await guard.query<{ body: string }>(MEERA, `SELECT body FROM messages ORDER BY id`);
    expect(rows.map((r) => r.body)).toEqual(["Goa or Manali?", "Secret plan for Priya's birthday"]);
  });
});
