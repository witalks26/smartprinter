import { z } from 'zod'

/** The live address. QR posters and short links use it unless APP_ORIGIN says otherwise. */
export const PUBLIC_ORIGIN = 'https://scanprint.rokosolutions.in'

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(3000),
    HOST: z.string().default('0.0.0.0'),
    APP_ORIGIN: z.string().url().default(PUBLIC_ORIGIN).transform((v) => new URL(v).origin),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    DATABASE_URL: z.string().min(1),
    APP_SECRET: z.string().min(32),
    S3_ENDPOINT: z.string().url(),
    S3_REGION: z.string().default('auto'),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    SCANNER: z.enum(['clamav', 'off', 'stub']).default('clamav'),
    CLAMAV_HOST: z.string().default('127.0.0.1'),
    CLAMAV_PORT: z.coerce.number().int().default(3310),
    TIME_ZONE: z.string().default('Asia/Kolkata'),
    SMTP_URL: z.string().default(''),
    MAIL_FROM: z.string().default(''),
  })
  .superRefine((c, ctx) => {
    if (c.SMTP_URL && !c.MAIL_FROM) ctx.addIssue({ code: 'custom', message: 'MAIL_FROM is needed with SMTP_URL' })
    if (c.NODE_ENV !== 'production') return
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (!c.APP_ORIGIN.startsWith('https://')) fail('APP_ORIGIN must be https in production')
    if (!c.S3_ENDPOINT.startsWith('https://')) fail('S3_ENDPOINT must be https in production')
    if (c.SCANNER === 'stub') fail('SCANNER must be clamav or off in production')
    if (c.APP_SECRET.startsWith('change-me')) fail('APP_SECRET still has its example value')
  })

export type Config = z.infer<typeof schema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env)
  if (!result.success) {
    // Names and messages only: never echo values, some are secrets.
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`)
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`)
  }
  return result.data
}
