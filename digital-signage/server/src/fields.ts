import { z } from 'zod'
import { ApiError } from './errors.js'

export const text = (max: number) => z.string().trim().min(1).max(max)
export const idParam = z.object({ id: z.uuid() })
/** A calendar day, or null for no limit. */
export const day = z.iso.date()

/** Accepts one field holding an email or a phone. Ten-digit numbers are Indian mobiles. */
export function parseContact(raw: string): { email: string } | { phone: string } {
  const value = raw.trim()
  if (value.includes('@')) {
    const email = z.email().max(200).safeParse(value.toLowerCase())
    if (email.success) return { email: email.data }
  } else if (/^\+?[\d\s()-]+$/.test(value)) {
    const digits = value.replace(/\D/g, '').replace(/^0+/, '')
    if (/^[6-9]\d{9}$/.test(digits)) return { phone: `+91${digits}` }
    if (digits.length >= 11 && digits.length <= 15) return { phone: `+${digits}` }
  }
  throw new ApiError(400, 'bad_contact')
}
