import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Client, type Pool } from "pg";
import { describe, expect, it } from "vitest";
import { DrizzlePgModule } from "./drizzle-pg.module";
import {
  DrizzlePgService,
  getDrizzlePgToken,
  getDrizzlePgServiceToken,
  getPgConnectionToken,
} from "./index";

const connection = {
  host: "127.0.0.1",
  port: Number(process.env.PGPORT ?? 55432),
  user: "nestjs_kit_test",
  password: "local_test_password",
  database: "nestjs_kit_test",
  connectionTimeoutMillis: 3_000,
  statement_timeout: 3_000,
};

describe("Drizzle PostgreSQL E2E", () => {
  it.each(["pool", "client"] as const)(
    "executes SQL through a %s and releases the database session on shutdown",
    async (type) => {
      const applicationName = `drizzle-e2e-${randomUUID()}`;
      const observer = new Client(connection);
      let module: TestingModule | undefined;
      try {
        await observer.connect();
        module = await Test.createTestingModule({
          imports: [
            DrizzlePgModule.register({
              pgConfig:
                type === "pool"
                  ? {
                      type,
                      config: {
                        ...connection,
                        application_name: applicationName,
                        max: 1,
                      },
                    }
                  : {
                      type,
                      config: {
                        ...connection,
                        application_name: applicationName,
                      },
                    },
            }),
          ],
        }).compile();
        await module.init();
        const db = module.get<NodePgDatabase>(getDrizzlePgToken());
        // With max=1, a startup pool checkout leak makes these queries time out.
        for (const value of ["first", "second"]) {
          const result = await db.execute(sql`select ${value}::text as value`);
          expect(result.rows).toEqual([{ value }]);
        }
        const active = await observer.query(
          "select count(*)::int as count from pg_stat_activity where application_name = $1",
          [applicationName],
        );
        expect(active.rows[0].count).toBe(1);
        const closing = module;
        module = undefined;
        await closing.close();
        await expect
          .poll(async () => {
            const result = await observer.query(
              "select count(*)::int as count from pg_stat_activity where application_name = $1",
              [applicationName],
            );
            return result.rows[0].count;
          })
          .toBe(0);
      } finally {
        try {
          await module?.close();
        } finally {
          await observer.end();
        }
      }
    },
  );
});

it("isolates named client and default pool queries, raw injection and shutdown", async () => {
  const defaultName = `drizzle-default-${randomUUID()}`;
  const auditName = `drizzle-audit-${randomUUID()}`;
  @Injectable()
  class Databases {
    constructor(
      @Inject(getDrizzlePgToken()) readonly defaultDb: NodePgDatabase,
      @Inject(getDrizzlePgToken("audit")) readonly auditDb: NodePgDatabase,
      @Inject(getPgConnectionToken()) readonly defaultConnection: Pool,
      @Inject(getPgConnectionToken("audit")) readonly auditConnection: Client,
      @Inject(getDrizzlePgServiceToken())
      readonly defaultService: DrizzlePgService,
      @Inject(getDrizzlePgServiceToken("audit"))
      readonly auditService: DrizzlePgService,
    ) {}
  }
  const observer = new Client(connection);
  let module: TestingModule | undefined;
  const sessions = async (name: string) =>
    (
      await observer.query(
        "select count(*)::int as count from pg_stat_activity where application_name = $1",
        [name],
      )
    ).rows[0].count;
  try {
    await observer.connect();
    module = await Test.createTestingModule({
      imports: [
        DrizzlePgModule.register({
          pgConfig: {
            type: "pool",
            config: { ...connection, application_name: defaultName, max: 1 },
          },
        }),
        DrizzlePgModule.registerAsync({
          alias: "audit",
          useFactory: async () => ({
            pgConfig: {
              type: "client" as const,
              config: { ...connection, application_name: auditName },
            },
          }),
        }),
      ],
      providers: [Databases],
    }).compile();
    await module.init();
    const consumer = module.get(Databases);
    const query = sql`select current_setting('application_name') as name, pg_backend_pid() as pid`;
    const defaultResult = await consumer.defaultDb.execute(query);
    const auditResult = await consumer.auditDb.execute(query);
    expect(defaultResult.rows[0]?.name).toBe(defaultName);
    expect(auditResult.rows[0]?.name).toBe(auditName);
    expect(defaultResult.rows[0]?.pid).not.toBe(auditResult.rows[0]?.pid);
    for (const [raw, result] of [
      [consumer.defaultConnection, defaultResult],
      [consumer.auditConnection, auditResult],
    ] as const) {
      const rawResult = await raw.query(
        "select current_setting('application_name') as name, pg_backend_pid() as pid",
      );
      expect(rawResult.rows).toEqual(result.rows);
    }
    expect(await sessions(defaultName)).toBe(1);
    expect(await sessions(auditName)).toBe(1);
    await consumer.auditService.onModuleDestroy();
    await expect.poll(() => sessions(auditName)).toBe(0);
    expect(await consumer.defaultService.ping()).toBe(true);
    expect(await sessions(defaultName)).toBe(1);
    const closing = module;
    module = undefined;
    await closing.close();
    await expect.poll(() => sessions(defaultName)).toBe(0);
  } finally {
    try {
      await module?.close();
    } finally {
      await observer.end();
    }
  }
});

describe("terminated backends", () => {
  const register = (
    type: "pool" | "client",
    applicationName: string,
    onConnectionError: (error: Error, context: object) => void,
  ) =>
    Test.createTestingModule({
      imports: [
        DrizzlePgModule.register({
          pgConfig: {
            type,
            config: { ...connection, application_name: applicationName },
          },
          onConnectionError,
        }),
      ],
    }).compile();

  const terminate = async (observer: Client, pid: number) => {
    await observer.query("select pg_terminate_backend($1)", [pid]);
  };

  it("keeps the process alive when an idle pool connection is terminated", async () => {
    const errors: [Error, object][] = [];
    const observer = new Client(connection);
    await observer.connect();
    const module = await register(
      "pool",
      `drizzle-idle-${randomUUID()}`,
      (error, context) => errors.push([error, context]),
    );
    try {
      const db = module.get<NodePgDatabase & { $client: Pool }>(
        getDrizzlePgToken(),
      );
      expect(db.$client).toBe(module.get(getPgConnectionToken()));
      const pid = (await db.execute(sql`select pg_backend_pid() as pid`))
        .rows[0]?.pid as number;
      await terminate(observer, pid);
      await expect.poll(() => errors.length).toBe(1);
      expect((errors[0]![0] as Error & { code?: string }).code).toBe("57P01");
      expect(errors[0]![1]).toEqual({ alias: "default", source: "pool" });
      const next = await db.execute(sql`select pg_backend_pid() as pid`);
      expect(next.rows[0]?.pid).not.toBe(pid);
    } finally {
      await module.close();
      await observer.end();
    }
  });

  it("rejects a transaction whose connection is terminated and recovers", async () => {
    const errors: [Error, object][] = [];
    const observer = new Client(connection);
    await observer.connect();
    const module = await register(
      "pool",
      `drizzle-transaction-${randomUUID()}`,
      (error, context) => errors.push([error, context]),
    );
    try {
      const db = module.get<NodePgDatabase>(getDrizzlePgToken());
      await expect(
        db.transaction(async (tx) => {
          const pid = (await tx.execute(sql`select pg_backend_pid() as pid`))
            .rows[0]?.pid as number;
          await terminate(observer, pid);
          await tx.execute(sql`select pg_sleep(0.1)`);
        }),
      ).rejects.toThrow();
      await expect.poll(() => errors.length).toBe(1);
      expect(errors[0]![1]).toEqual({ alias: "default", source: "checkout" });
      const next = await db.execute(sql`select 1 as value`);
      expect(next.rows).toEqual([{ value: 1 }]);
    } finally {
      await module.close();
      await observer.end();
    }
  });

  it("keeps the process alive when a dedicated client is terminated", async () => {
    const errors: [Error, object][] = [];
    const observer = new Client(connection);
    await observer.connect();
    const module = await register(
      "client",
      `drizzle-client-${randomUUID()}`,
      (error, context) => errors.push([error, context]),
    );
    try {
      const client = module.get<Client>(getPgConnectionToken());
      const pid = (await client.query("select pg_backend_pid() as pid")).rows[0]
        ?.pid as number;
      await terminate(observer, pid);
      await expect.poll(() => errors.length).toBe(1);
      expect(errors[0]![1]).toEqual({ alias: "default", source: "client" });
      expect(await module.get(DrizzlePgService).ping()).toBe(false);
    } finally {
      await module.close().catch(() => undefined);
      await observer.end();
    }
  });
});
