// Low-level reading of MKV files, which consist of nested EBML elements:
// https://www.matroska.org/technical/elements.html

export const DEFAULT_TIMECODE_SCALE_NS = 1_000_000

export const SEGMENT_ID = 0x18538067
const SEGMENT_ID_LENGTH = 4
export const INFO_ID = 0x1549a966
export const TIMECODE_SCALE_ID = 0x2ad7b1
export const TRACKS_ID = 0x1654ae6b
export const TRACK_ENTRY_ID = 0xae
export const TRACK_NUMBER_ID = 0xd7

export const CLUSTER_ID = 0x1f43b675
export const CLUSTER_TIMECODE_ID = 0xe7
export const SIMPLE_BLOCK_ID = 0xa3
export const BLOCK_GROUP_ID = 0xa0
export const BLOCK_ID = 0xa1

export const CUES_ID = 0x1c53bb6b
export const CUE_POINT_ID = 0xbb
export const CUE_TIME_ID = 0xb3
export const CUE_TRACK_POSITIONS_ID = 0xb7
export const CUE_TRACK_ID = 0xf7
export const CUE_CLUSTER_POSITION_ID = 0xf1

const SEEK_HEAD_ID = 0x114d9b74
const SEEK_ID = 0x4dbb
const SEEK_TARGET_ID = 0x53ab
const SEEK_POSITION_ID = 0x53ac

// An element header takes at most 4 bytes for the ID and 8 for the size.
export const MAX_HEADER_SIZE = 12

type Vint = {
  length: number
  value: number
  unknown?: boolean
}

export type ElementHeader = {
  id: number
  size: number
  dataOffset: number
  end: number
  unknownSize: boolean
}

/** An element at level 1, with its position in the file. */
export type SegmentElement = {
  id: number
  position: number
  dataPosition: number
  end: number
}

export type Segment = {
  start: number
  end: number
  /** How many bytes right in front of `start` hold the size of the segment. */
  sizeLength: number
  /** What comes in front of the first cluster, such as the info and the tracks. */
  elements: SegmentElement[]
  firstClusterPosition: number | null
  /** Where the index is. Null if there is none, like in recordings that weren't finished. */
  cuesPosition: number | null
}

/** Reads part of the file. The result is shorter if the file ends before that. */
export type ReadBytes = (offset: number, length: number) => Promise<Uint8Array>

export const createReader =
  (file: Blob, signal?: AbortSignal): ReadBytes =>
  async (offset, length) => {
    signal?.throwIfAborted()
    const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
    signal?.throwIfAborted()
    return bytes
  }

export const readVint = (bytes: Uint8Array, offset: number, isSize: boolean): Vint | null => {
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

export const readElementHeader = (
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

export function* readChildren(bytes: Uint8Array, start: number, end: number) {
  let offset = start
  while (offset < end) {
    const element = readElementHeader(bytes, offset, end)
    if (!element) return
    yield element
    if (element.end <= offset) return
    offset = element.end
  }
}

export const readUnsignedInt = (bytes: Uint8Array, start: number, end: number): number => {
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

/** Reads the structure of everything in front of the actual media data. */
export const readSegment = async (read: ReadBytes, fileSize: number): Promise<Segment | null> => {
  const readElementAt = async (position: number): Promise<SegmentElement | null> => {
    const bytes = await read(position, MAX_HEADER_SIZE)
    const element = readElementHeader(bytes, 0, bytes.length)
    if (!element) return null
    const dataPosition = position + element.dataOffset
    const end = element.unknownSize ? fileSize : Math.min(dataPosition + element.size, fileSize)
    return { id: element.id, position, dataPosition, end }
  }

  let position = 0
  let segmentElement: SegmentElement | null = null
  while (position < fileSize && segmentElement?.id !== SEGMENT_ID) {
    segmentElement = await readElementAt(position)
    if (!segmentElement) return null
    position = segmentElement.end
  }
  if (segmentElement?.id !== SEGMENT_ID) return null

  const segment: Segment = {
    start: segmentElement.dataPosition,
    end: segmentElement.end,
    sizeLength: segmentElement.dataPosition - segmentElement.position - SEGMENT_ID_LENGTH,
    elements: [],
    firstClusterPosition: null,
    cuesPosition: null,
  }
  position = segment.start
  while (position < segment.end) {
    const element = await readElementAt(position)
    if (!element) break
    if (element.id === CLUSTER_ID) {
      segment.firstClusterPosition = position
      break
    }
    segment.elements.push(element)
    if (element.id === CUES_ID) {
      segment.cuesPosition = position
    } else if (element.id === SEEK_HEAD_ID) {
      const bytes = await read(element.dataPosition, element.end - element.dataPosition)
      const cuesPosition = parseCuesPosition(bytes, 0, bytes.length)
      if (cuesPosition !== null) segment.cuesPosition = segment.start + cuesPosition
    }
    if (element.end <= position) break
    position = element.end
  }

  // The index is usually at the end of the file, which could be cut off.
  if (segment.cuesPosition !== null) {
    const cues = await readElementAt(segment.cuesPosition)
    if (cues?.id !== CUES_ID) segment.cuesPosition = null
  }
  return segment
}
