import type { ParseResult } from "sami-parser"
import type { MediaTrack } from "./MediaTrack"

export interface LoadedSubtitles {
  subtitles: ParseResult
  /** Details about the tracks. Empty for subtitle files, which don't have any. */
  tracks: MediaTrack[]
}
