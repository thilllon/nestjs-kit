import type { DrizzleConfig } from "drizzle-orm";
import type { ClientConfig, PoolConfig } from "pg";
import { DrizzlePgService } from "./drizzle-pg.service";

export type DrizzlePgConnectionErrorSource = "pool" | "checkout" | "client";

export interface DrizzlePgConnectionErrorContext {
  alias: string;
  source: DrizzlePgConnectionErrorSource;
}

export interface DrizzlePgModuleOptions {
  drizzleConfig?: DrizzleConfig<Record<string, unknown>>;
  pgConfig?:
    | { type: "pool"; config: PoolConfig }
    | { type: "client"; config: ClientConfig };
  /**
   * Receives errors that node-postgres emits outside a query, such as a
   * terminated backend. Defaults to logging through the Nest `Logger`. An
   * exception or rejection from the handler is logged.
   */
  onConnectionError?: (
    error: Error,
    context: DrizzlePgConnectionErrorContext,
  ) => void | Promise<void>;
}

export type DrizzlePgModuleExtras = {
  alias?: string;
  global?: boolean;
};

export const defaultTokenAlias = "default";

export const getDrizzlePgToken = (name = defaultTokenAlias): string =>
  !name || name === defaultTokenAlias
    ? "DRIZZLE_PG_default"
    : `DRIZZLE_PG:database_${name}`;

export const getPgConnectionToken = (name = defaultTokenAlias): string =>
  !name || name === defaultTokenAlias
    ? "DRIZZLE_PG_CONNECTION_default"
    : `DRIZZLE_PG:connection_${name}`;

export const getDrizzlePgServiceToken = (
  name = defaultTokenAlias,
): string | typeof DrizzlePgService =>
  !name || name === defaultTokenAlias
    ? DrizzlePgService
    : `DRIZZLE_PG:service_${name}`;
