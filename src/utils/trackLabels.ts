import type { TFunction } from "i18next"
import type { MediaTrack } from "../types/MediaTrack"

const getLanguageName = (code: string, displayLanguage: string) => {
  try {
    // The app calls its Chinese translation "cn", which is no language code.
    const locale = displayLanguage === "cn" ? "zh" : displayLanguage
    return new Intl.DisplayNames([locale], { type: "language", fallback: "none" }).of(code) ?? null
  } catch {
    return null
  }
}

const getTrackName = (
  { language, title }: MediaTrack,
  trackNumber: number,
  displayLanguage: string,
  t: TFunction,
) => {
  const languageName = language && getLanguageName(language, displayLanguage)
  if (!languageName) {
    return title || t("others.trackNumber", { number: trackNumber })
  }
  if (!title) return languageName

  // Many titles are, or contain, the name of the language already.
  const languageNames = [displayLanguage, "en", language]
    .map((locale) => getLanguageName(language, locale)?.toLowerCase())
    .filter((name) => name !== undefined)
  const lowerCaseTitle = title.toLowerCase()
  if (languageNames.includes(lowerCaseTitle)) return languageName
  if (languageNames.some((name) => lowerCaseTitle.includes(name))) return title
  return `${languageName} · ${title}`
}

const getChannelLayout = ({ channelCount, title }: MediaTrack, t: TFunction) => {
  if (!channelCount || /\b(mono|stereo|\d\.\d)\b/i.test(title ?? "")) return undefined
  if (channelCount === 1) return t("others.mono")
  if (channelCount === 2) return t("others.stereo")
  // The last channel is for the bass: 6 channels are 5.1, and 8 are 7.1.
  return channelCount >= 6 ? `${channelCount - 1}.1` : `${channelCount}.0`
}

export const getTrackLabels = (tracks: MediaTrack[], displayLanguage: string, t: TFunction) => {
  const counts = new Map<string, number>()
  return tracks.map((track, index) => {
    const name = getTrackName(track, index + 1, displayLanguage, t)
    const detail = getChannelLayout(track, t)
    const key = `${name}/${detail}`
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    return { name: count > 1 ? `${name} (${count})` : name, detail }
  })
}
