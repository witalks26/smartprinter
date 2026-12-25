/** Every upload, abuse and retention limit lives here. The upload page reads them from the API. */
const MB = 1024 * 1024
const HOUR = 60 * 60

export const limits = {
  maxFileBytes: 25 * MB,
  maxFilesPerOrder: 10,
  maxOrderBytes: 100 * MB,
  maxCopies: 99,
  maxNameLength: 40,
  maxNoteLength: 300,

  uploadUrlSeconds: 10 * 60,
  downloadUrlSeconds: 5 * 60,

  /** How long a customer may take to finish sending an order, and when leftovers are removed. */
  draftUploadSeconds: 1 * HOUR,
  draftDeleteSeconds: 2 * HOUR,
  /** Orders nobody finishes: deleted this long after the last change. */
  untouchedDeleteSeconds: 72 * HOUR,
  cleanupEverySeconds: 5 * 60,

  /** [allowed attempts, window in seconds] */
  rates: {
    ordersPerIp: [20, HOUR],
    ordersPerShop: [200, HOUR],
    signupPerIp: [5, HOUR],
    loginPerIp: [30, 15 * 60],
    loginPerAccount: [50, 15 * 60],
    forgotPerIp: [5, HOUR],
    forgotPerAccount: [3, HOUR],
  },
  requestsPerIpPerMinute: 600,
} as const

export const PAPER_SIZES = ['A4', 'A3', 'Letter', 'Legal'] as const
export const RETENTION_HOURS = [1, 24, 72] as const
export const REJECT_REASONS = ['File not clear', 'Wrong file', "Can't print this type", 'Other'] as const
export const STATUSES = ['received', 'approved', 'printing', 'done', 'rejected'] as const
export type Status = (typeof STATUSES)[number]

/** Which statuses each button may be pressed from. */
export const ALLOWED_FROM: Record<Exclude<Status, 'received'>, Status[]> = {
  approved: ['received'],
  printing: ['received', 'approved'],
  done: ['approved', 'printing'],
  rejected: ['received', 'approved', 'printing'],
}
