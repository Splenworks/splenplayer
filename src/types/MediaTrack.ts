/** An audio or subtitle track that can be picked from a menu. */
export interface MediaTrack {
  id: string
  /** Any kind of language code. Null if the file doesn't tell. */
  language: string | null
  /** What the track is called in the file, like "Director's commentary". */
  title: string | null
  channelCount?: number
}

/** The audio tracks of the current file, if there is a choice. */
export interface AudioTrackSelection {
  tracks: MediaTrack[]
  selectedId: string | null
  select: (id: string) => void
}
