import { Logger } from "@nestjs/common";
import type { Client, Pool, PoolClient } from "pg";
import type {
  DrizzlePgConnectionErrorContext,
  DrizzlePgConnectionErrorSource,
  DrizzlePgModuleOptions,
} from "./drizzle-pg.interface";

const logger = new Logger("DrizzlePgModule");

/**
 * Attaches `error` listeners so a terminated backend does not raise an
 * unhandled `error` event, which would end the process.
 *
 * pg-pool keeps its own listener on idle connections and re-emits their errors
 * on the pool with the connection as the second argument; checked-out
 * connections have no listener of their own. pg-pool re-adds its listener on
 * every release, after the one attached here, so a connection's own listener
 * reports in a microtask and yields to the pool report of an idle connection.
 * A connection usually emits twice (the server error, then "Connection
 * terminated unexpectedly"), so each physical connection is reported once.
 */
export function watchConnectionErrors(
  connection: Pool | Client,
  type: "pool" | "client",
  alias: string,
  onConnectionError: DrizzlePgModuleOptions["onConnectionError"],
): void {
  const reported = new WeakSet<object>();
  const report = (
    error: Error,
    source: object,
    kind: DrizzlePgConnectionErrorSource,
  ) => {
    if (reported.has(source)) {
      return;
    }
    reported.add(source);
    const context: DrizzlePgConnectionErrorContext = { alias, source: kind };
    if (!onConnectionError) {
      logger.error(
        `PostgreSQL ${kind} connection error (alias "${alias}"): ${error.message}`,
        error.stack,
      );
      return;
    }
    // A failing handler runs inside an event listener, where it would end the
    // process.
    const handlerFailed = (cause: unknown) =>
      logger.error(
        `onConnectionError failed (alias "${alias}")`,
        describeCause(cause),
      );
    try {
      Promise.resolve(onConnectionError(error, context)).catch(handlerFailed);
    } catch (cause) {
      handlerFailed(cause);
    }
  };

  if (type === "client") {
    const client = connection as Client;
    client.on("error", (error: Error) => report(error, client, "client"));
    return;
  }
  const pool = connection as Pool;
  pool.on("error", (error: Error, client?: PoolClient) =>
    report(error, client ?? pool, "pool"),
  );
  pool.on("connect", (client: PoolClient) => {
    client.on("error", (error: Error) =>
      queueMicrotask(() => report(error, client, "checkout")),
    );
  });
}

function describeCause(cause: unknown): string | undefined {
  if (cause instanceof Error) {
    return cause.stack;
  }
  try {
    return String(cause);
  } catch {
    return "non-string value";
  }
}
