// MKV files normally end with an index (the "Cues"), which is written last. So it's
// missing when a recording or a download got interrupted. Without it, the whole file
// has to be read to find out how long it is, or to jump to somewhere in the middle.

import {
  CLUSTER_ID,
  CLUSTER_TIMECODE_ID,
  CUES_ID,
  CUE_CLUSTER_POSITION_ID,
  CUE_POINT_ID,
  CUE_TIME_ID,
  CUE_TRACK_ID,
  CUE_TRACK_POSITIONS_ID,
  INFO_ID,
  TRACKS_ID,
  TRACK_ENTRY_ID,
  TRACK_NUMBER_ID,
  createReader,
  readChildren,
  readElementHeader,
  readSegment,
  readUnsignedInt,
  type ReadBytes,
  type Segment,
} from "./mkvFile"

// Jumping reads about this much at most before it gets to the right place. The steps
// get larger for files over 4 GB, to keep the time it takes to open them the same.
const INDEX_STEP_SIZE = 32 * 1024 * 1024
const MAX_INDEX_STEPS = 128
const CONCURRENT_SEARCHES = 8
const SEARCH_WINDOW_SIZE = 256 * 1024
const END_SEARCH_STEP_SIZE = 1024 * 1024
// The header of a cluster, a checksum that may follow, and the time.
const CLUSTER_START_SIZE = 64

type Cluster = { position: number; timecode: number }

const readClusterTimecode = (bytes: Uint8Array, offset: number) => {
  const cluster = readElementHeader(bytes, offset, bytes.length)
  if (cluster?.id !== CLUSTER_ID) return null
  for (const element of readChildren(bytes, cluster.dataOffset, bytes.length)) {
    if (element.id !== CLUSTER_TIMECODE_ID) continue
    return element.size <= 8 ? readUnsignedInt(bytes, element.dataOffset, element.end) : null
  }
  return null
}

/** Finds the first cluster that starts from `start` up to `end`. */
const findCluster = async (
  read: ReadBytes,
  start: number,
  end: number,
): Promise<Cluster | null> => {
  const firstByte = CLUSTER_ID >>> 24
  for (let position = start; position < end; position += SEARCH_WINDOW_SIZE) {
    const size = Math.min(SEARCH_WINDOW_SIZE, end - position)
    const bytes = await read(position, size + CLUSTER_START_SIZE)
    let offset = bytes.indexOf(firstByte)
    while (offset !== -1 && offset < size) {
      // The same bytes can also occur by chance, but not with a time after them.
      const timecode = readClusterTimecode(bytes, offset)
      if (timecode !== null) return { position: position + offset, timecode }
      offset = bytes.indexOf(firstByte, offset + 1)
    }
  }
  return null
}

const findClusters = async (read: ReadBytes, start: number, end: number): Promise<Cluster[]> => {
  const stepCount = Math.min(Math.ceil((end - start) / INDEX_STEP_SIZE), MAX_INDEX_STEPS)
  const stepSize = Math.ceil((end - start) / stepCount)
  const found: (Cluster | null)[] = []
  let nextStep = 0
  const work = async () => {
    while (nextStep < stepCount) {
      const step = nextStep++
      const stepStart = start + step * stepSize
      found[step] = await findCluster(read, stepStart, Math.min(stepStart + stepSize, end))
    }
  }
  await Promise.all(Array.from({ length: CONCURRENT_SEARCHES }, work))

  // One close to the end makes it quick to find out when the last frame is.
  for (let windowEnd = end; windowEnd > end - stepSize && windowEnd > start;) {
    const windowStart = Math.max(windowEnd - END_SEARCH_STEP_SIZE, start)
    const cluster = await findCluster(read, windowStart, windowEnd)
    if (cluster) {
      found.push(cluster)
      break
    }
    windowEnd = windowStart
  }

  const clusters: Cluster[] = []
  for (const cluster of found) {
    const previous = clusters[clusters.length - 1]
    if (cluster && (!previous || cluster.position > previous.position)) clusters.push(cluster)
  }
  return clusters
}

const readTrackNumbers = async (read: ReadBytes, segment: Segment) => {
  const trackNumbers: number[] = []
  for (const { id, dataPosition, end } of segment.elements) {
    if (id !== TRACKS_ID) continue
    const bytes = await read(dataPosition, end - dataPosition)
    for (const track of readChildren(bytes, 0, bytes.length)) {
      if (track.id !== TRACK_ENTRY_ID) continue
      for (const element of readChildren(bytes, track.dataOffset, track.end)) {
        if (element.id === TRACK_NUMBER_ID) {
          trackNumbers.push(readUnsignedInt(bytes, element.dataOffset, element.end))
        }
      }
    }
  }
  return trackNumbers
}

const createElement = (id: number, content: number[]) => {
  const bytes = [...toBytes(id, 4), 0x01, ...toBytes(content.length, 7), ...content]
  // IDs are shorter than 4 bytes for most elements.
  return bytes.slice(bytes.findIndex((byte) => byte !== 0))
}

// Bit operations only work up to 32 bits, which large files go beyond.
const toBytes = (value: number, length: number) =>
  Array.from({ length }, (_, index) => Math.floor(value / 2 ** (8 * (length - 1 - index))) % 256)

const createCues = (
  clusters: Cluster[],
  trackNumbers: number[],
  getPosition: (cluster: Cluster) => number,
) =>
  new Uint8Array(
    createElement(
      CUES_ID,
      clusters.flatMap((cluster) =>
        createElement(CUE_POINT_ID, [
          ...createElement(CUE_TIME_ID, toBytes(cluster.timecode, 8)),
          ...trackNumbers.flatMap((trackNumber) =>
            createElement(CUE_TRACK_POSITIONS_ID, [
              ...createElement(CUE_TRACK_ID, toBytes(trackNumber, 8)),
              ...createElement(CUE_CLUSTER_POSITION_ID, toBytes(getPosition(cluster), 8)),
            ]),
          ),
        ]),
      ),
    ),
  )

/**
 * Returns the file with an index added to it, or null if it has one already. This
 * only looks at samples of the file, and doesn't copy it.
 */
export const addMissingMkvIndex = async (file: Blob): Promise<Blob | null> => {
  const read = createReader(file)
  const segment = await readSegment(read, file.size)
  if (!segment || segment.cuesPosition !== null || segment.firstClusterPosition === null) {
    return null
  }
  // If these come later, the file refers to their position, which is about to change.
  const hasElement = (id: number) => segment.elements.some((element) => element.id === id)
  if (!hasElement(INFO_ID) || !hasElement(TRACKS_ID)) return null

  const { firstClusterPosition } = segment
  const trackNumbers = await readTrackNumbers(read, segment)
  const clusters = await findClusters(read, firstClusterPosition, segment.end)
  if (trackNumbers.length === 0 || clusters.length === 0) return null

  // The index goes in front of the clusters, and moves them by its own size. That
  // doesn't depend on the positions in it, so find out with a first attempt.
  const { length } = createCues(clusters, trackNumbers, () => 0)
  const cues = createCues(
    clusters,
    trackNumbers,
    ({ position }) => position - segment.start + length,
  )
  // The segment got larger. With all bits set, its size counts as unknown.
  const sizePosition = segment.start - segment.sizeLength
  const unknownSize = new Uint8Array(segment.sizeLength).fill(0xff)
  unknownSize[0] = 0xff >> (segment.sizeLength - 1)
  return new Blob([
    file.slice(0, sizePosition),
    unknownSize,
    file.slice(segment.start, firstClusterPosition),
    cues,
    file.slice(firstClusterPosition, segment.end),
  ])
}
