import { randomInt } from 'node:crypto'
import { isDuplicate } from './db.js'

/** Easy to read off a phone and type with a remote: no 0, O, 1 or I. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIRING_CODE = /^[A-HJ-NP-Z2-9]{6}$/

const newCode = () => Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('')

/** Runs a transaction that stores a new code, again with another code if that one is in use. */
export async function withPairingCode<T>(save: (code: string) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await save(newCode())
    } catch (err) {
      if (!isDuplicate(err) || tries === 5) throw err
    }
  }
}
