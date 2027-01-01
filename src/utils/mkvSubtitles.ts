import { ParseResult } from "sami-parser"

// MKV files can be many gigabytes, so this only reads the parts that matter. Most
// files have an index (the "Cues") that leads straight to each subtitle line. For
// those without one, the file is scanned in the background, skipping video and audio.

const DEFAULT_TIMECODE_SCALE_NS = 1_000_000
const FALLBACK_CUE_DURATION_MS = 3_000

const SEGMENT_ID = 0x18538067
const INFO_ID = 0x1549a966
const TRACKS_ID = 0x1654ae6b
const TRACK_ENTRY_ID = 0xae
const TRACK_NUMBER_ID = 0xd7
const TRACK_TYPE_ID = 0x83
const CODEC_ID = 0x86
const LANGUAGE_ID = 0x22b59c
const TRACK_NAME_ID = 0x536e
const TRACK_DEFAULT_ID = 0x88
const TIMECODE_SCALE_ID = 0x2ad7b1

const CONTENT_ENCODINGS_ID = 0x6d80
const CONTENT_ENCODING_ID = 0x6240
const CONTENT_ENCODING_SCOPE_ID = 0x5032
const CONTENT_ENCODING_TYPE_ID = 0x5033
const CONTENT_COMPRESSION_ID = 0x5034
const CONTENT_COMPRESSION_ALGORITHM_ID = 0x4254

const SEEK_HEAD_ID = 0x114d9b74
const SEEK_ID = 0x4dbb
const SEEK_TARGET_ID = 0x53ab
const SEEK_POSITION_ID = 0x53ac

const CUES_ID = 0x1c53bb6b
const CUE_POINT_ID = 0xbb
const CUE_TIME_ID = 0xb3
const CUE_TRACK_POSITIONS_ID = 0xb7
const CUE_TRACK_ID = 0xf7
const CUE_CLUSTER_POSITION_ID = 0xf1
const CUE_RELATIVE_POSITION_ID = 0xf0

const CLUSTER_ID = 0x1f43b675
const CLUSTER_TIMECODE_ID = 0xe7
const SIMPLE_BLOCK_ID = 0xa3
const BLOCK_GROUP_ID = 0xa0
const BLOCK_ID = 0xa1
const BLOCK_DURATION_ID = 0x9b

const SUBTITLE_TRACK_TYPE = 0x11

// An element header takes at most 4 bytes for the ID and 8 for the size.
const MAX_HEADER_SIZE = 12
// Enough to find out which track a block belongs to.
const BLOCK_PEEK_SIZE = 64
// Subtitle lines are almost always smaller than this, so one read gets all of it.
const INDEXED_BLOCK_READ_SIZE = 4096
const MAX_SUBTITLE_BLOCK_SIZE = 1024 * 1024
const CONCURRENT_INDEX_READS = 8

const SCAN_WINDOW_SIZE = 128 * 1024
// Leave room for playback, which reads the same file at the same time.
const SCAN_WORK_MS = 20
const SCAN_PAUSE_MS = 20
const SCAN_PROGRESS_INTERVAL_MS = 1000

const SUPPORTED_TEXT_SUBTITLE_CODECS = new Set([
  "S_TEXT/UTF8",
  "S_TEXT/ASCII",
  "S_TEXT/ASS",
  "S_TEXT/SSA",
  "S_TEXT/WEBVTT",
])

type Vint = {
  length: number
  value: number
  unknown?: boolean
}

type ElementHeader = {
  id: number
  size: number
  dataOffset: number
  end: number
  unknownSize: boolean
}

type SubtitleTrack = {
  trackNumber: number
  codecId: string
  language: string
  isDefault: boolean
  isCompressed: boolean
}

type SubtitleEvent = {
  startUnit: number
  durationUnit?: number
  text: string
}

type SubtitleBlock = {
  trackNumber: number
  startUnit: number
  durationUnit?: number
  payload: Uint8Array
}

type Segment = {
  start: number
  end: number
  timecodeScale: number
  tracks: SubtitleTrack[]
  cuesPosition: number | null
  firstClusterPosition: number | null
}

type Cue = {
  trackNumber: number
  startUnit: number
  clusterPosition: number
  relativePosition: number | null
}

/** Reads part of the file. The result is shorter if the file ends before that. */
type ReadBytes = (offset: number, length: number) => Promise<Uint8Array>

type ParsedBlock = {
  trackNumber: number
  relativeTimecode: number
  payloadStart: number
  payloadEnd: number
}

const textDecoder = new TextDecoder("utf-8")

const readVint = (bytes: Uint8Array, offset: number, isSize: boolean): Vint | null => {
  if (offset >= bytes.length) {
    return null
  }

  const firstByte = bytes[offset]
  if (firstByte === 0) {
    return null
  }

  let length = 1
  let mask = 0x80
  while (length <= 8 && (firstByte & mask) === 0) {
    mask >>= 1
    length += 1
  }

  if (length > 8 || offset + length > bytes.length) {
    return null
  }

  if (!isSize) {
    let value = 0
    for (let index = 0; index < length; index += 1) {
      value = (value << 8) | bytes[offset + index]
    }
    return { length, value }
  }

  let value = BigInt(firstByte & (mask - 1))
  for (let index = 1; index < length; index += 1) {
    value = (value << 8n) | BigInt(bytes[offset + index])
  }

  const unknownValue = (1n << BigInt(length * 7)) - 1n
  if (value === unknownValue) {
    return { length, value: -1, unknown: true }
  }

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null
  }

  return { length, value: Number(value) }
}

const readElementHeader = (
  bytes: Uint8Array,
  offset: number,
  maxEnd: number,
): ElementHeader | null => {
  const id = readVint(bytes, offset, false)
  if (!id) {
    return null
  }
  const size = readVint(bytes, offset + id.length, true)
  if (!size) {
    return null
  }

  const dataOffset = offset + id.length + size.length
  if (dataOffset > maxEnd) {
    return null
  }

  const elementEnd = size.unknown ? maxEnd : Math.min(dataOffset + size.value, maxEnd)
  if (elementEnd > maxEnd) {
    return null
  }

  return {
    id: id.value,
    size: size.value,
    dataOffset,
    end: elementEnd,
    unknownSize: Boolean(size.unknown),
  }
}

function* readChildren(bytes: Uint8Array, start: number, end: number) {
  let offset = start
  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) return
    yield element
    if (element.end <= offset) return
    offset = element.end
  }
}

const readUnsignedInt = (bytes: Uint8Array, start: number, end: number): number => {
  if (start >= end) {
    return 0
  }
  let value = 0n
  for (let index = start; index < end; index += 1) {
    value = (value << 8n) | BigInt(bytes[index])
  }
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number.MAX_SAFE_INTEGER
  }
  return Number(value)
}

const readUtf8String = (bytes: Uint8Array, start: number, end: number) => {
  return textDecoder.decode(bytes.subarray(start, end)).replace(/\0+$/g, "")
}

const splitAfterNthComma = (value: string, commaCount: number) => {
  let seen = 0
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === ",") {
      seen += 1
      if (seen === commaCount) {
        return value.slice(index + 1)
      }
    }
  }
  return value
}

const normalizeSubtitleText = (value: string) => {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\u0000")
    .join("")
    .trim()
}

const parseAssOrSsaText = (value: string) => {
  let normalized = value.trim()
  const usesDialogueSyntax = normalized.startsWith("Dialogue:")
  if (normalized.startsWith("Dialogue:")) {
    normalized = normalized.slice("Dialogue:".length).trimStart()
  }
  const textField = splitAfterNthComma(normalized, usesDialogueSyntax ? 9 : 8)
  const cleanedText = textField
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, " ")
    .replace(/\\[A-Za-z]+\d*(?:\([^)]*\))?/g, "")
    .replace(/\}/g, "")
    .replace(/^\d+\)/, "")
  return normalizeSubtitleText(cleanedText)
}

const decodeSubtitlePayload = (codecId: string, payload: Uint8Array) => {
  const rawText = readUtf8String(payload, 0, payload.length)
  if (!rawText) {
    return ""
  }
  if (codecId === "S_TEXT/ASS" || codecId === "S_TEXT/SSA") {
    return parseAssOrSsaText(rawText)
  }
  return normalizeSubtitleText(rawText)
}

const inflate = async (payload: Uint8Array) => {
  const stream = new Blob([payload.slice()])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const getCompression = (bytes: Uint8Array, start: number, end: number) => {
  let compression: "none" | "zlib" | "unsupported" = "none"
  for (const encoding of readChildren(bytes, start, end)) {
    if (encoding.id !== CONTENT_ENCODING_ID) continue
    let scope = 1
    let type = 0
    let algorithm = 0
    for (const element of readChildren(bytes, encoding.dataOffset, encoding.end)) {
      if (element.id === CONTENT_ENCODING_SCOPE_ID) {
        scope = readUnsignedInt(bytes, element.dataOffset, element.end)
      } else if (element.id === CONTENT_ENCODING_TYPE_ID) {
        type = readUnsignedInt(bytes, element.dataOffset, element.end)
      } else if (element.id === CONTENT_COMPRESSION_ID) {
        for (const child of readChildren(bytes, element.dataOffset, element.end)) {
          if (child.id === CONTENT_COMPRESSION_ALGORITHM_ID) {
            algorithm = readUnsignedInt(bytes, child.dataOffset, child.end)
          }
        }
      }
    }
    const appliesToBlocks = (scope & 1) !== 0
    if (!appliesToBlocks) continue
    // Anything else is encrypted, or uses an algorithm that browsers don't have.
    const isZlib = type === 0 && algorithm === 0
    compression = isZlib && compression === "none" ? "zlib" : "unsupported"
  }
  return compression
}

const parseTrackEntry = (bytes: Uint8Array, start: number, end: number): SubtitleTrack | null => {
  let trackNumber = 0
  let trackType = 0
  let codecId = ""
  let language = "und"
  let isDefault = true
  let compression: ReturnType<typeof getCompression> = "none"

  let offset = start
  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) {
      break
    }

    if (element.id === TRACK_NUMBER_ID) {
      trackNumber = readUnsignedInt(bytes, element.dataOffset, element.end)
    } else if (element.id === TRACK_TYPE_ID) {
      trackType = readUnsignedInt(bytes, element.dataOffset, element.end)
    } else if (element.id === CODEC_ID) {
      codecId = readUtf8String(bytes, element.dataOffset, element.end)
    } else if (element.id === TRACK_DEFAULT_ID) {
      isDefault = readUnsignedInt(bytes, element.dataOffset, element.end) !== 0
    } else if (element.id === LANGUAGE_ID) {
      language = readUtf8String(bytes, element.dataOffset, element.end).toLowerCase() || "und"
    } else if (element.id === TRACK_NAME_ID) {
      // Kept for compatibility with future track-selection UI.
      readUtf8String(bytes, element.dataOffset, element.end)
    } else if (element.id === CONTENT_ENCODINGS_ID) {
      compression = getCompression(bytes, element.dataOffset, element.end)
    }

    if (element.end <= offset) {
      break
    }
    offset = element.end
  }

  if (
    trackNumber <= 0 ||
    trackType !== SUBTITLE_TRACK_TYPE ||
    !SUPPORTED_TEXT_SUBTITLE_CODECS.has(codecId) ||
    compression === "unsupported"
  ) {
    return null
  }

  return {
    trackNumber,
    codecId,
    language,
    isDefault,
    isCompressed: compression === "zlib",
  }
}

const parseInfo = (bytes: Uint8Array, start: number, end: number) => {
  let timecodeScale = DEFAULT_TIMECODE_SCALE_NS
  let offset = start
  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) {
      break
    }
    if (element.id === TIMECODE_SCALE_ID) {
      timecodeScale = readUnsignedInt(bytes, element.dataOffset, element.end)
    }
    if (element.end <= offset) {
      break
    }
    offset = element.end
  }
  return timecodeScale
}

const parseTracks = (bytes: Uint8Array, start: number, end: number) => {
  const tracks: SubtitleTrack[] = []
  let offset = start
  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) {
      break
    }
    if (element.id === TRACK_ENTRY_ID) {
      const track = parseTrackEntry(bytes, element.dataOffset, element.end)
      if (track) {
        tracks.push(track)
      }
    }
    if (element.end <= offset) {
      break
    }
    offset = element.end
  }
  return tracks
}

const parseBlock = (bytes: Uint8Array, start: number, end: number): ParsedBlock | null => {
  const trackNumberVint = readVint(bytes, start, true)
  if (!trackNumberVint || trackNumberVint.value <= 0 || trackNumberVint.unknown) {
    return null
  }

  const minimumHeaderSize = trackNumberVint.length + 3
  if (start + minimumHeaderSize > end) {
    return null
  }

  const timecodeOffset = start + trackNumberVint.length
  const relativeTimecode = new DataView(
    bytes.buffer,
    bytes.byteOffset + timecodeOffset,
    2,
  ).getInt16(0, false)
  const flags = bytes[timecodeOffset + 2]
  const lacing = (flags & 0b0000_0110) >> 1
  if (lacing !== 0) {
    return null
  }

  return {
    trackNumber: trackNumberVint.value,
    relativeTimecode,
    payloadStart: timecodeOffset + 3,
    payloadEnd: end,
  }
}

const parseBlockGroup = (
  bytes: Uint8Array,
  start: number,
  end: number,
): { block: ParsedBlock | null; durationUnit?: number } => {
  let block: ParsedBlock | null = null
  let durationUnit: number | undefined
  let offset = start

  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) {
      break
    }
    if (element.id === BLOCK_ID) {
      block = parseBlock(bytes, element.dataOffset, element.end)
    } else if (element.id === BLOCK_DURATION_ID) {
      durationUnit = readUnsignedInt(bytes, element.dataOffset, element.end)
    }
    if (element.end <= offset) {
      break
    }
    offset = element.end
  }

  return { block, durationUnit }
}

/** Turns a BlockGroup or SimpleBlock, which has to be in `bytes` completely, into a subtitle. */
const parseSubtitleBlock = (
  bytes: Uint8Array,
  element: ElementHeader,
  clusterTimecode: number,
): SubtitleBlock | null => {
  const { block, durationUnit } =
    element.id === BLOCK_GROUP_ID
      ? parseBlockGroup(bytes, element.dataOffset, element.end)
      : { block: parseBlock(bytes, element.dataOffset, element.end), durationUnit: undefined }
  if (!block) return null
  return {
    trackNumber: block.trackNumber,
    startUnit: clusterTimecode + block.relativeTimecode,
    durationUnit,
    payload: bytes.subarray(block.payloadStart, block.payloadEnd),
  }
}

/** Finds the track of a block from its first bytes, or null if those don't tell. */
const peekTrackNumber = (bytes: Uint8Array, element: ElementHeader) => {
  if (element.id === SIMPLE_BLOCK_ID) {
    return readVint(bytes, element.dataOffset, true)?.value ?? null
  }
  for (const child of readChildren(bytes, element.dataOffset, element.end)) {
    if (child.id === BLOCK_ID) return readVint(bytes, child.dataOffset, true)?.value ?? null
  }
  return null
}

const parseCuesPosition = (bytes: Uint8Array, start: number, end: number) => {
  for (const seek of readChildren(bytes, start, end)) {
    if (seek.id !== SEEK_ID) continue
    let target = 0
    let position: number | null = null
    for (const element of readChildren(bytes, seek.dataOffset, seek.end)) {
      if (element.id === SEEK_TARGET_ID) {
        target = readUnsignedInt(bytes, element.dataOffset, element.end)
      } else if (element.id === SEEK_POSITION_ID) {
        position = readUnsignedInt(bytes, element.dataOffset, element.end)
      }
    }
    if (target === CUES_ID) return position
  }
  return null
}

const parseCues = (bytes: Uint8Array, start: number, end: number) => {
  const cues: Cue[] = []
  for (const cuePoint of readChildren(bytes, start, end)) {
    if (cuePoint.id !== CUE_POINT_ID) continue
    let startUnit = 0
    for (const element of readChildren(bytes, cuePoint.dataOffset, cuePoint.end)) {
      if (element.id === CUE_TIME_ID) {
        startUnit = readUnsignedInt(bytes, element.dataOffset, element.end)
      } else if (element.id === CUE_TRACK_POSITIONS_ID) {
        const cue: Cue = {
          trackNumber: 0,
          startUnit,
          clusterPosition: 0,
          relativePosition: null,
        }
        for (const child of readChildren(bytes, element.dataOffset, element.end)) {
          const value = readUnsignedInt(bytes, child.dataOffset, child.end)
          if (child.id === CUE_TRACK_ID) cue.trackNumber = value
          else if (child.id === CUE_CLUSTER_POSITION_ID) cue.clusterPosition = value
          else if (child.id === CUE_RELATIVE_POSITION_ID) cue.relativePosition = value
        }
        cues.push(cue)
      }
    }
  }
  return cues
}

/** Reads everything in front of the actual media data. */
const readSegment = async (read: ReadBytes, fileSize: number): Promise<Segment | null> => {
  const readHeaderAt = async (position: number) => {
    const bytes = await read(position, MAX_HEADER_SIZE)
    const element = readElementHeader(bytes, 0, bytes.length)
    if (!element) return null
    const dataPosition = position + element.dataOffset
    const end = element.unknownSize ? fileSize : Math.min(dataPosition + element.size, fileSize)
    return { id: element.id, dataPosition, end }
  }

  let position = 0
  let segment: Segment | null = null
  while (position < fileSize && !segment) {
    const element = await readHeaderAt(position)
    if (!element) return null
    if (element.id === SEGMENT_ID) {
      segment = {
        start: element.dataPosition,
        end: element.end,
        timecodeScale: DEFAULT_TIMECODE_SCALE_NS,
        tracks: [],
        cuesPosition: null,
        firstClusterPosition: null,
      }
    }
    position = element.end
  }
  if (!segment) return null

  position = segment.start
  while (position < segment.end) {
    const element = await readHeaderAt(position)
    if (!element) break
    const { id, dataPosition, end } = element
    if (id === CLUSTER_ID) {
      segment.firstClusterPosition = position
      break
    }
    if (id === CUES_ID) {
      segment.cuesPosition = position
    } else if (id === INFO_ID || id === TRACKS_ID || id === SEEK_HEAD_ID) {
      const bytes = await read(dataPosition, end - dataPosition)
      if (id === INFO_ID) {
        segment.timecodeScale = parseInfo(bytes, 0, bytes.length)
      } else if (id === TRACKS_ID) {
        segment.tracks = parseTracks(bytes, 0, bytes.length)
      } else {
        const cuesPosition = parseCuesPosition(bytes, 0, bytes.length)
        if (cuesPosition !== null) segment.cuesPosition = segment.start + cuesPosition
      }
    }
    if (end <= position) break
    position = end
  }

  segment.tracks.sort((trackA, trackB) => {
    if (trackA.isDefault !== trackB.isDefault) {
      return trackA.isDefault ? -1 : 1
    }
    return trackA.trackNumber - trackB.trackNumber
  })
  return segment
}

/** Goes through the file from `start` to `end` and picks out the blocks of the given tracks. */
async function* scanBlocks(
  read: ReadBytes,
  start: number,
  end: number,
  trackNumbers: Set<number>,
): AsyncGenerator<SubtitleBlock, void, unknown> {
  let bytes = new Uint8Array(0)
  let bytesStart = start
  let position = start
  let clusterTimecode = 0
  let workStartedAt = performance.now()

  // Makes sure that `bytes` has the given range, as far as the file goes.
  const load = async (length: number) => {
    const isLoaded = position >= bytesStart && position + length <= bytesStart + bytes.length
    if (isLoaded) return
    if (performance.now() - workStartedAt > SCAN_WORK_MS) {
      await new Promise((resolve) => setTimeout(resolve, SCAN_PAUSE_MS))
      workStartedAt = performance.now()
    }
    bytes = new Uint8Array(await read(position, Math.max(length, SCAN_WINDOW_SIZE)))
    bytesStart = position
  }

  while (position < end) {
    await load(BLOCK_PEEK_SIZE)
    let element = readElementHeader(bytes, position - bytesStart, bytes.length)
    if (!element) return
    if (element.id === CLUSTER_ID) {
      // Go on with what is inside. Clusters of live recordings don't even have a size.
      position = bytesStart + element.dataOffset
      continue
    }
    if (element.unknownSize) return

    const elementEnd = bytesStart + element.dataOffset + element.size
    const isBlock = element.id === BLOCK_GROUP_ID || element.id === SIMPLE_BLOCK_ID
    let isWanted = element.id === CLUSTER_TIMECODE_ID
    if (isBlock && element.size <= MAX_SUBTITLE_BLOCK_SIZE) {
      const trackNumber = peekTrackNumber(bytes, element)
      isWanted = trackNumber === null || trackNumbers.has(trackNumber)
    }
    if (isWanted) {
      await load(elementEnd - position)
      element = readElementHeader(bytes, position - bytesStart, bytes.length)
      // The file ends in the middle of this one.
      if (!element || elementEnd > bytesStart + bytes.length) return
      if (isBlock) {
        const block = parseSubtitleBlock(bytes, element, clusterTimecode)
        if (block && trackNumbers.has(block.trackNumber)) yield block
      } else {
        clusterTimecode = readUnsignedInt(bytes, element.dataOffset, element.end)
      }
    }
    position = elementEnd
  }
}

/** Reads the blocks that the index lists. Resolves to null if the index is of no use. */
const readIndexedBlocks = async (
  read: ReadBytes,
  segment: Segment,
  trackNumbers: Set<number>,
): Promise<SubtitleBlock[] | null> => {
  if (segment.cuesPosition === null) return null
  const header = await read(segment.cuesPosition, MAX_HEADER_SIZE)
  const cuesElement = readElementHeader(header, 0, header.length)
  if (cuesElement?.id !== CUES_ID || cuesElement.unknownSize) return null
  const cuesBytes = await read(segment.cuesPosition + cuesElement.dataOffset, cuesElement.size)
  const cues = parseCues(cuesBytes, 0, cuesBytes.length).filter((cue) =>
    trackNumbers.has(cue.trackNumber),
  )
  if (cues.length === 0) return null

  // Files from before 2012 only say which cluster to look into, which isn't worth a
  // separate way to read them.
  if (cues.some((cue) => cue.relativePosition === null)) return null

  const clusterStarts = new Map<number, Promise<number | null>>()
  const getClusterStart = (clusterPosition: number) => {
    let clusterStart = clusterStarts.get(clusterPosition)
    if (!clusterStart) {
      const position = segment.start + clusterPosition
      clusterStart = read(position, MAX_HEADER_SIZE).then((bytes) => {
        const cluster = readElementHeader(bytes, 0, bytes.length)
        return cluster?.id === CLUSTER_ID ? position + cluster.dataOffset : null
      })
      clusterStarts.set(clusterPosition, clusterStart)
    }
    return clusterStart
  }

  const readCue = async (cue: Cue): Promise<SubtitleBlock | null> => {
    const clusterStart = await getClusterStart(cue.clusterPosition)
    if (clusterStart === null) return null
    const position = clusterStart + (cue.relativePosition ?? 0)
    let bytes = await read(position, INDEXED_BLOCK_READ_SIZE)
    let element = readElementHeader(bytes, 0, bytes.length)
    if (element?.id !== BLOCK_GROUP_ID && element?.id !== SIMPLE_BLOCK_ID) return null
    const length = element.dataOffset + element.size
    if (element.unknownSize || element.size > MAX_SUBTITLE_BLOCK_SIZE) return null
    if (length > bytes.length) {
      bytes = await read(position, length)
      element = readElementHeader(bytes, 0, bytes.length)
      if (!element || length > bytes.length) return null
    }
    const block = parseSubtitleBlock(bytes, element, 0)
    // The index has the exact time already, which saves looking it up in the cluster.
    return block?.trackNumber === cue.trackNumber ? { ...block, startUnit: cue.startUnit } : null
  }

  // Lines that start at the same time should stay in the order of the file.
  cues.sort(
    (a, b) =>
      a.clusterPosition - b.clusterPosition ||
      (a.relativePosition ?? 0) - (b.relativePosition ?? 0),
  )
  const blocks: SubtitleBlock[] = []
  let nextIndex = 0
  let isBroken = false
  const work = async () => {
    while (nextIndex < cues.length && !isBroken) {
      const index = nextIndex++
      const block = await readCue(cues[index])
      if (block) blocks[index] = block
      else isBroken = true
    }
  }
  await Promise.all(Array.from({ length: CONCURRENT_INDEX_READS }, work))
  return isBroken ? null : blocks
}

const getEndTime = (
  subtitleEvents: SubtitleEvent[],
  currentIndex: number,
  timeScaleToMs: number,
  startMs: number,
) => {
  const currentEvent = subtitleEvents[currentIndex]
  if (typeof currentEvent.durationUnit === "number") {
    return startMs + currentEvent.durationUnit * timeScaleToMs
  }

  const nextEvent = subtitleEvents[currentIndex + 1]
  if (!nextEvent) {
    return startMs + FALLBACK_CUE_DURATION_MS
  }

  const nextStartMs = nextEvent.startUnit * timeScaleToMs
  if (nextStartMs <= startMs) {
    return startMs + FALLBACK_CUE_DURATION_MS
  }
  return nextStartMs
}

const createParseResult = (
  { tracks, timecodeScale }: Segment,
  eventsByTrack: Map<number, SubtitleEvent[]>,
): ParseResult => {
  const timeScaleToMs = timecodeScale / 1_000_000
  const parseResult: ParseResult = []
  const usedTrackKeys = new Set<string>()

  for (const track of tracks) {
    const trackEvents = eventsByTrack.get(track.trackNumber)
    if (!trackEvents || trackEvents.length === 0) {
      continue
    }

    const normalizedLanguage = track.language.replace(/[^a-z0-9]/gi, "").toLowerCase() || "und"
    const trackKey = usedTrackKeys.has(normalizedLanguage)
      ? `${normalizedLanguage}-${track.trackNumber}`
      : normalizedLanguage
    usedTrackKeys.add(trackKey)

    const orderedEvents = [...trackEvents].sort((a, b) => a.startUnit - b.startUnit)
    const groupedSubtitles = new Map<
      string,
      {
        startTime: number
        endTime: number
        lines: string[]
      }
    >()

    for (let index = 0; index < orderedEvents.length; index += 1) {
      const event = orderedEvents[index]
      const startMs = Math.max(0, event.startUnit * timeScaleToMs)
      const endMs = getEndTime(orderedEvents, index, timeScaleToMs, startMs)
      if (endMs <= startMs || event.text.length === 0) {
        continue
      }

      const startTime = Math.floor(startMs)
      const endTime = Math.ceil(endMs)
      const key = `${startTime}`
      const subtitleGroup = groupedSubtitles.get(key)
      if (!subtitleGroup) {
        groupedSubtitles.set(key, {
          startTime,
          endTime,
          lines: [event.text],
        })
        continue
      }

      subtitleGroup.endTime = Math.max(subtitleGroup.endTime, endTime)
      if (!subtitleGroup.lines.includes(event.text)) {
        subtitleGroup.lines.push(event.text)
      }
    }

    parseResult.push(
      ...Array.from(groupedSubtitles.values()).map((subtitleGroup) => ({
        startTime: subtitleGroup.startTime,
        endTime: subtitleGroup.endTime,
        languages: {
          [trackKey]: subtitleGroup.lines.join("\n"),
        },
      })),
    )
  }

  return parseResult.sort((a, b) => a.startTime - b.startTime)
}

/**
 * Reads the text subtitles that are built into an MKV file. `onProgress` gets what
 * has been found so far when that takes longer, with everything from the beginning.
 */
export const extractMkvSubtitles = async (
  file: File,
  signal: AbortSignal,
  onProgress: (result: ParseResult) => void,
): Promise<ParseResult> => {
  const read: ReadBytes = async (offset, length) => {
    signal.throwIfAborted()
    const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
    signal.throwIfAborted()
    return bytes
  }

  const segment = await readSegment(read, file.size)
  if (!segment || segment.tracks.length === 0) return []

  const tracksByNumber = new Map(segment.tracks.map((track) => [track.trackNumber, track]))
  const trackNumbers = new Set(tracksByNumber.keys())
  const eventsByTrack = new Map<number, SubtitleEvent[]>()

  const addBlock = async ({ trackNumber, startUnit, durationUnit, payload }: SubtitleBlock) => {
    const track = tracksByNumber.get(trackNumber)
    if (!track) return
    let text = ""
    try {
      text = decodeSubtitlePayload(
        track.codecId,
        track.isCompressed ? await inflate(payload) : payload,
      )
    } catch (error) {
      // One damaged line is no reason to give up on the others.
      console.warn("Failed to decompress a subtitle:", error)
    }
    if (text.length === 0) return
    const events = eventsByTrack.get(trackNumber) ?? []
    events.push({ startUnit, durationUnit, text })
    eventsByTrack.set(trackNumber, events)
  }

  const indexedBlocks = await readIndexedBlocks(read, segment, trackNumbers)
  if (indexedBlocks) {
    for (const block of indexedBlocks) await addBlock(block)
  } else if (segment.firstClusterPosition !== null) {
    let lastProgressAt = -Infinity
    const blocks = scanBlocks(read, segment.firstClusterPosition, segment.end, trackNumbers)
    for await (const block of blocks) {
      await addBlock(block)
      if (performance.now() - lastProgressAt >= SCAN_PROGRESS_INTERVAL_MS) {
        onProgress(createParseResult(segment, eventsByTrack))
        lastProgressAt = performance.now()
      }
    }
  }
  signal.throwIfAborted()
  return createParseResult(segment, eventsByTrack)
}
