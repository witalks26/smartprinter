/** 1 → A-1, 99 → A-99, 100 → B-1, … Z-99 → AA-1. Short enough to call out at the counter. */
export function orderNumber(n: number) {
  let block = Math.floor((n - 1) / 99)
  let letters = ''
  do {
    letters = String.fromCharCode(65 + (block % 26)) + letters
    block = Math.floor(block / 26) - 1
  } while (block >= 0)
  return `${letters}-${((n - 1) % 99) + 1}`
}
