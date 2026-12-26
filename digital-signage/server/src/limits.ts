/** Every video, abuse and time limit lives here. The panel reads the video limits from the API. */
const MB = 1024 * 1024
const GB = 1024 * MB
const MINUTE = 60
const HOUR = 60 * MINUTE

export const limits = {
  /** What cheap Android TV boxes play without trouble. */
  video: {
    extensions: ['mp4', 'mov', 'm4v'],
    codec: 'h264',
    pixelFormats: ['yuv420p', 'yuvj420p'],
    audioCodec: 'aac',
    maxLongSide: 1920,
    maxShortSide: 1080,
    maxFps: 30.5, // "30 fps" phone clips often average a hair over 30
    maxBytes: 500 * MB,
    minSeconds: 5,
    maxSeconds: 10 * MINUTE,
  },
  storagePerAgentBytes: 10 * GB, // the starting value; stored per agent
  maxPlaylistItems: 100,
  maxAreas: 500,
  maxScreens: 2000,

  uploadPartBytes: 8 * MB, // R2 needs at least 5 MB for every part but the last
  uploadUrlSeconds: 15 * MINUTE,
  downloadUrlSeconds: 6 * HOUR,
  /** Uploads nobody finished are removed after this long. */
  abandonedUploadSeconds: 24 * HOUR,
  /** A video check that takes longer than this was cut short, and starts again. */
  checkTimeoutSeconds: 15 * MINUTE,
  maxCheckAttempts: 5,

  pairingCodeSeconds: 24 * HOUR,
  offlineAfterSeconds: 5 * MINUTE,
  maxPlaysPerBatch: 500,
  /** Plays claiming to start later than this from now come from a box with a wrong clock. */
  clockSkewSeconds: 5 * MINUTE,

  jobsEverySeconds: 1 * MINUTE,

  /** [allowed attempts, window in seconds] */
  rates: {
    signupPerIp: [5, HOUR],
    loginPerIp: [30, 15 * MINUTE],
    loginPerAccount: [50, 15 * MINUTE],
    forgotPerIp: [5, HOUR],
    forgotPerAccount: [3, HOUR],
    pairPerIp: [10, 10 * MINUTE],
    uploadsPerAgent: [200, HOUR],
  },
  requestsPerIpPerMinute: 600,
} as const

export const SYNC_INTERVALS = [30, 60, 300, 900] as const
