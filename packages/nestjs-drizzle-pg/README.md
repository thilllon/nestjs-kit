# nestjs-drizzle-pg

[![npm version](https://img.shields.io/npm/v/nestjs-drizzle-pg)](https://www.npmjs.com/package/nestjs-drizzle-pg)
[![npm monthly downloads](https://img.shields.io/npm/dm/nestjs-drizzle-pg)](https://www.npmjs.com/package/nestjs-drizzle-pg)
[![CI](https://img.shields.io/github/actions/workflow/status/thilllon/nestjs-kit/ci.yml?branch=main)](https://github.com/thilllon/nestjs-kit/actions/workflows/ci.yml)

**Drizzle ORM and PostgreSQL for NestJS.** Register a connection, inject a typed database, and query with Drizzle. The module manages connection creation and shutdown, including independent named databases.

[Quick start](#quick-start) · [Async configuration](#asynchronous-configuration) · [Multiple databases](#multiple-databases) · [Connection lifecycle](#connection-lifecycle) · [API reference](#api-reference)

## Install

```sh
pnpm add nestjs-drizzle-pg drizzle-orm pg
```

Requires **Node.js 24+** and **NestJS 12**. Ships ESM, CommonJS, and TypeScript declarations. The package name stays `nestjs-drizzle-pg`.

## Quick start

Set `DATABASE_URL` in your application environment, then define a schema:

```ts
// schema.ts
import { integer, pgTable, text } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
});
```

Register the schema and a PostgreSQL pool in the same module as your service:

```ts
// users.module.ts
import { Inject, Injectable, Module } from "@nestjs/common";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { DrizzlePgModule, getDrizzlePgToken } from "nestjs-drizzle-pg";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(getDrizzlePgToken())
    private readonly db: NodePgDatabase<typeof schema>,
  ) {}

  list() {
    return this.db.query.users.findMany({ limit: 25 });
  }

  create(name: string) {
    return this.db.insert(schema.users).values({ name }).returning();
  }
}

@Module({
  imports: [
    DrizzlePgModule.register({
      pgConfig: { type: "pool", config: { connectionString, max: 10 } },
      drizzleConfig: { schema },
    }),
  ],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
```

Import `UsersModule` into your application and inject `UsersService` where needed. `list()` returns typed user rows; `create()` inserts a row and returns the inserted values.

**Create the database tables before querying.** The module does not run migrations or synchronize the schema. Use your project's Drizzle migration workflow; for this small example, the equivalent SQL is:

```sql
CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL
);
```

Pass the same schema to `drizzleConfig.schema` and `NodePgDatabase<typeof schema>`: the first configures Drizzle at runtime, while the second gives your injected database its query types. Table imports also work with Drizzle's `select`, `insert`, `update`, and `delete` builders.

## Asynchronous configuration

Use `registerAsync()` when options depend on another Nest provider. Install `@nestjs/config` for this example, and place the registration in your module's `imports`:

```ts
import { ConfigModule, ConfigService } from "@nestjs/config";
import { DrizzlePgModule } from "nestjs-drizzle-pg";
import * as schema from "./schema";

DrizzlePgModule.registerAsync({
  imports: [ConfigModule.forRoot()],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    pgConfig: {
      type: "pool" as const,
      config: {
        connectionString: config.getOrThrow<string>("DATABASE_URL"),
        max: 10,
        connectionTimeoutMillis: 5_000,
      },
    },
    drizzleConfig: { schema },
  }),
});
```

The factory may also return a promise. `registerAsync()` supports `useClass` and `useExisting` factories with a `create()` method returning `DrizzlePgModuleOptions` or a promise of those options.

## Multiple databases

Give each additional registration a distinct alias. Both `alias` and `global` belong at the top level of the registration, including for `registerAsync()`; they do not belong inside its `useFactory` result.

```ts
import { Inject, Injectable, Module } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client } from "pg";
import {
  DrizzlePgModule,
  DrizzlePgService,
  getDrizzlePgToken,
  getDrizzlePgServiceToken,
  getPgConnectionToken,
} from "nestjs-drizzle-pg";

@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(getDrizzlePgToken()) private readonly primary: NodePgDatabase,
    @Inject(getDrizzlePgToken("analytics"))
    private readonly analytics: NodePgDatabase,
    @Inject(getPgConnectionToken("analytics")) private readonly raw: Client,
    @Inject(getDrizzlePgServiceToken("analytics"))
    private readonly health: DrizzlePgService,
  ) {}

  databaseTimes() {
    return Promise.all([
      this.primary.execute(sql`select current_timestamp as time`),
      this.analytics.execute(sql`select current_timestamp as time`),
    ]);
  }

  rawQuery() {
    return this.raw.query("select current_database() as database");
  }

  isReachable() {
    return this.health.ping();
  }
}

@Module({
  imports: [
    DrizzlePgModule.register({
      pgConfig: {
        type: "pool",
        config: { connectionString: process.env.DATABASE_URL, max: 10 },
      },
    }),
    DrizzlePgModule.registerAsync({
      alias: "analytics",
      useFactory: async () => ({
        pgConfig: {
          type: "client" as const,
          config: { connectionString: process.env.ANALYTICS_DATABASE_URL },
        },
      }),
    }),
  ],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
```

Set both database URLs for this example. The raw connection, Drizzle database and health service all use the same connection within their registration; different aliases use independent clients or pools. Match the injected raw type to its `pgConfig.type`: `Client` for a client, `Pool` for a pool.

Omitted, empty (`""`) and `"default"` aliases identify the default registration. Inject its database with `@Inject(getDrizzlePgToken())`, raw connection with `@Inject(getPgConnectionToken())`, and health service with `@Inject(getDrizzlePgServiceToken())` or directly as `DrizzlePgService`. `getDrizzlePgServiceToken()` now resolves these default aliases to that service class. Register once per alias; use another alias for a different database or connection configuration.

Modules are local by default. Set `global: true` only when the registered providers should be available throughout the application; otherwise import the registration into the module containing its consumers, or re-export it through a shared module.

## Connection lifecycle

| Configuration                          | Startup behavior                                                                | When to use it                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pgConfig: { type: "pool", config }`   | Creates a pool; database connections are acquired as queries run.               | Application services serving concurrent requests.                                                     |
| `pgConfig: { type: "client", config }` | Connects one client during Nest initialization; connection errors fail startup. | A module that deliberately uses a single PostgreSQL session.                                          |
| Omit `pgConfig`                        | Creates and connects a client using node-postgres environment defaults.         | Applications already configured through `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, and `PGDATABASE`. |

`config` is passed to node-postgres as `PoolConfig` or `ClientConfig`, including connection strings, TLS and timeout options. A lazy pool does not prove database availability at startup: execute a query or call the registered `DrizzlePgService.ping()` when your readiness policy requires a check. `ping()` returns `false` if its query fails.

The module creates and owns its connections; registering an existing external pool/client is not supported. Each registered connection is ended by the module's shutdown hook. Do not manually call `end()` on a module-owned connection during normal operation.

Enable Nest shutdown hooks in your application's existing bootstrap so process signals trigger cleanup:

```ts
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(3000);
}

void bootstrap();
```

For tests or standalone application contexts, call `app.close()` / `module.close()` when finished. If a client fails to connect during initialization, the module attempts to close it before propagating the startup error.

### Background connection errors

node-postgres emits an `error` event when a connection fails outside a query, for example when the server terminates its backend. The module listens on the pool, on each pool connection and on a dedicated client, so these events do not end the process. Each connection is reported once, by default through the Nest `Logger` with the context `DrizzlePgModule`. Pass `onConnectionError` to handle them yourself:

```ts
DrizzlePgModule.register({
  pgConfig: {
    type: "pool",
    config: { connectionString: process.env.DATABASE_URL },
  },
  onConnectionError: (error, { alias, source }) => {
    // source is "pool" (idle connection), "checkout" (connection in use) or "client"
    metrics.increment("pg.connection_error", { alias, source });
  },
});
```

A pool replaces a failed connection on the next query; a query or transaction running on it rejects. A dedicated client cannot reconnect: its queries reject and `ping()` returns `false` until the application restarts, so prefer a pool where connections can drop.

### Named-token compatibility

Package-specific injection decorators have been removed; import `Inject` from `@nestjs/common` and pass the public helpers. Named database, connection and service tokens use `DRIZZLE_PG:database_<alias>`, `DRIZZLE_PG:connection_<alias>` and `DRIZZLE_PG:service_<alias>`. These separate role namespaces remain collision-resistant so aliases such as `CONNECTION_primary`, `SERVICE_primary` and names containing colons cannot collide. Use `getDrizzlePgToken(alias)`, `getPgConnectionToken(alias)` and `getDrizzlePgServiceToken(alias)`, with Nest’s `@Inject()`, instead of constructing token strings. Hard-coded named token strings from earlier releases must be replaced with these helpers. Unnamed, empty and `"default"` aliases retain their existing default tokens.

## API reference

| API                                      | Purpose                                                          |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `DrizzlePgModule.register(options)`      | Register connection and Drizzle options synchronously.           |
| `DrizzlePgModule.registerAsync(options)` | Build options through Nest dependency injection.                 |
| `getDrizzlePgToken(alias?)`              | Get the database token for `@Inject()` or module lookups.        |
| `DrizzlePgService.ping()`                | Execute `SELECT 1` and return a `Promise<boolean>`.              |
| `getPgConnectionToken(alias?)`           | Get the exported raw-connection token.                           |
| `getDrizzlePgServiceToken(alias?)`       | Get the service token; defaults resolve to `DrizzlePgService`.   |
| `drizzleConfig`                          | Forward Drizzle configuration, such as `schema` and `logger`.    |
| `onConnectionError`                      | Handle connection errors emitted outside a query.                |
| `alias` / `global`                       | Choose a registration name and whether its providers are global. |

Use Drizzle itself for queries, transactions and migrations. This package supplies Nest registration, injection and connection lifecycle management.

## Project

[Report an issue](https://github.com/thilllon/nestjs-kit/issues/new/choose) · [Contributing](https://github.com/thilllon/nestjs-kit/blob/main/CONTRIBUTING.md) · [License](https://github.com/thilllon/nestjs-kit/blob/main/LICENSE)

## Options token

Use `getDrizzlePgOptionsToken()` when extending a registration with providers that need its options. Generic `MODULE_OPTIONS_TOKEN` is not part of the public API. The helper returns the existing Nest configurable-module token and deliberately accepts no alias: Nest keeps that provider local to each dynamic module registration. It does not export the options provider to importing modules or change registration visibility. Keep additional providers inside the registration that owns those options.
