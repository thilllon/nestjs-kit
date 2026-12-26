---
"nestjs-drizzle-pg": minor
---

Handle errors that node-postgres emits outside a query, such as a terminated backend, on the pool, its connections and a dedicated client, so they no longer end the process. Each connection is reported once through the new `onConnectionError(error, { alias, source })` option or, without it, logged through the Nest `Logger`; an exception or rejection from the handler is logged. The db is built with `drizzle({ ...drizzleConfig, client })`. `registerAsync` registrations that differ only in factory closures stay separate under `moduleIdGeneratorAlgorithm: "deep-hash"`.
