import postgres from 'postgres'

// Single PostgreSQL connection pool, reused across hot reloads (dev) and across
// invocations of the same serverless instance (Vercel).
//
// Type parsers mimic what PostgREST/Supabase used to return so the rest of the
// app keeps working unchanged:
//   numeric / bigint      -> JS number
//   date                  -> 'YYYY-MM-DD' string
//   timestamp/timestamptz -> ISO-8601 string
function toIso(v: string): string {
  let s = v.replace(' ', 'T')
  if (/[+-]\d\d$/.test(s)) s += ':00' // '+00' -> '+00:00'
  else if (!/(Z|[+-]\d\d:\d\d(:\d\d)?)$/.test(s)) s += 'Z' // timestamp without tz = UTC
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? v : d.toISOString()
}

function createSql() {
  if (!process.env.DATABASE_URL) {
    console.error('[db] DATABASE_URL is not set — database queries will fail')
  }

  return postgres(process.env.DATABASE_URL ?? '', {
    max: Number(process.env.DATABASE_POOL_MAX ?? 5),
    idle_timeout: 20,
    connect_timeout: 15,
    connection: { TimeZone: 'UTC' },
    // supabase-js silently dropped `undefined` fields; postgres.js throws on them
    transform: { undefined: null },
    types: {
      // Overrides postgres.js' built-in `date` type: JS Date params are still
      // sent as timestamptz, but timestamps come back as ISO strings.
      date: {
        to: 1184,
        from: [1114, 1184],
        serialize: (x: Date | string) => (x instanceof Date ? x : new Date(x)).toISOString(),
        parse: (x: string) => toIso(x),
      },
      dateOnly: {
        to: 1082,
        from: [1082],
        serialize: (x: string) => x,
        parse: (x: string) => x,
      },
      numeric: {
        to: 1700,
        from: [1700, 20],
        serialize: (x: number | string) => String(x),
        parse: (x: string) => Number(x),
      },
    },
  })
}

type Sql = ReturnType<typeof createSql>

const globalForDb = globalThis as unknown as { __sql?: Sql }

export const sql: Sql = globalForDb.__sql ?? createSql()
globalForDb.__sql = sql

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
