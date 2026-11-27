import { tool } from "ai";
import { z } from "zod";
import type { SqlGuard } from "./types";

export interface SqlToolOptions {
  userId: string | (() => string | Promise<string>);
  description?: string;
  maxRows?: number;
}

const BASE_DESCRIPTION = `Run one read-only PostgreSQL SELECT against the app's database and get the rows back.
Quote camelCase identifiers in double quotes, add LIMIT and OFFSET for large results, and select only the columns you need.`;

export const sqlTool = (guard: SqlGuard, options: SqlToolOptions) =>
  tool({
    description: options.description ?? `${BASE_DESCRIPTION}\n\n${guard.describe()}`,
    inputSchema: z.object({
      sql: z.string().describe("One PostgreSQL SELECT statement (WITH ... SELECT is fine)."),
    }),
    execute: async ({ sql }) => {
      try {
        const userId = typeof options.userId === "function" ? await options.userId() : options.userId;
        const result = await guard.query(userId, sql, { maxRows: options.maxRows });
        return { ok: true as const, rows: result.rows, rowCount: result.rowCount, truncated: result.truncated };
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    },
  });
