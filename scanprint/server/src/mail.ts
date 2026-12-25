import nodemailer from 'nodemailer'
import type { Config } from './config.js'

export interface Mailer {
  enabled: boolean
  send(to: string, subject: string, text: string): Promise<void>
}

export function createMailer(cfg: Config): Mailer {
  if (!cfg.SMTP_URL) {
    return {
      enabled: false,
      async send(_to, subject, text) {
        if (cfg.NODE_ENV === 'development') console.log(`[mail not configured] ${subject}\n${text}`)
      },
    }
  }
  const transport = nodemailer.createTransport(cfg.SMTP_URL)
  return {
    enabled: true,
    async send(to, subject, text) {
      await transport.sendMail({ from: cfg.MAIL_FROM, to, subject, text })
    },
  }
}
