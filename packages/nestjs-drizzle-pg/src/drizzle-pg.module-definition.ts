import { watchConnectionErrors } from "./drizzle-pg.connection-errors";
import { DrizzlePgService } from "./drizzle-pg.service";
import { ConfigurableModuleBuilder } from "@nestjs/common";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import {
  defaultTokenAlias,
  type DrizzlePgModuleExtras,
  type DrizzlePgModuleOptions,
  getDrizzlePgToken,
  getDrizzlePgServiceToken,
  getPgConnectionToken,
} from "./drizzle-pg.interface";

const {
  ConfigurableModuleClass,
  MODULE_OPTIONS_TOKEN: moduleOptionsToken,
  ASYNC_OPTIONS_TYPE,
  OPTIONS_TYPE,
} = new ConfigurableModuleBuilder<DrizzlePgModuleOptions>({
  alwaysTransient: true,
})
  .setExtras<DrizzlePgModuleExtras>(
    { alias: defaultTokenAlias, global: false },
    (definition, extras) => {
      const connectionToken = getPgConnectionToken(extras.alias);
      const drizzleToken = getDrizzlePgToken(extras.alias);
      const serviceToken = getDrizzlePgServiceToken(extras.alias);

      definition.providers ??= [];
      definition.exports ??= [];

      definition.providers.push(
        {
          provide: connectionToken,
          inject: [getDrizzlePgOptionsToken()],
          useFactory: async (options: DrizzlePgModuleOptions) => {
            const alias = extras.alias || defaultTokenAlias;
            if (options.pgConfig?.type === "pool") {
              const pool = new Pool(options.pgConfig.config);
              watchConnectionErrors(
                pool,
                "pool",
                alias,
                options.onConnectionError,
              );
              return pool;
            }
            const client = new Client(options.pgConfig?.config);
            // pg reports connection failures through connect(); an error
            // arriving in the same read as ReadyForQuery is emitted before
            // connect() resolves.
            watchConnectionErrors(
              client,
              "client",
              alias,
              options.onConnectionError,
            );
            try {
              await client.connect();
            } catch (error) {
              await client.end().catch(() => undefined);
              throw error;
            }
            return client;
          },
        },
        {
          provide: drizzleToken,
          inject: [getDrizzlePgOptionsToken(), connectionToken],
          useFactory: (
            options: DrizzlePgModuleOptions,
            connection: Pool | Client,
          ): NodePgDatabase<Record<string, unknown>> => {
            return drizzle({ ...options.drizzleConfig, client: connection });
          },
        },
      );

      definition.providers.push({
        provide: serviceToken,
        inject: [connectionToken],
        useFactory: (connection: Pool | Client) =>
          new DrizzlePgService(connection),
      });
      definition.exports.push(connectionToken, drizzleToken, serviceToken);

      definition.global = extras.global;

      return definition;
    },
  )
  .build();

export { ConfigurableModuleClass, OPTIONS_TYPE, ASYNC_OPTIONS_TYPE };

export function getDrizzlePgOptionsToken(): string | symbol {
  return moduleOptionsToken;
}
