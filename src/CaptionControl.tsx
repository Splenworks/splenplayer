import React from "react"
import CaptionButton from "./CaptionButton"
import TrackMenu, { type OpenTrackMenuProps } from "./TrackMenu"
import type { MediaTrack } from "./types/MediaTrack"

interface CaptionControlProps extends OpenTrackMenuProps {
  filled: boolean
  onToggle: () => void
  subtitleTracks: MediaTrack[]
  selectedSubtitleTrack: string | null
  onSelectSubtitleTrack: (track: string) => void
}

const CaptionControl: React.FC<CaptionControlProps> = ({
  filled,
  onToggle,
  subtitleTracks,
  selectedSubtitleTrack,
  onSelectSubtitleTrack,
  openTrackMenu,
  setOpenTrackMenu,
}) => {
  if (subtitleTracks.length <= 1) {
    return <CaptionButton filled={filled} onToggle={onToggle} />
  }

  return (
    <TrackMenu
      name="captions"
      openTrackMenu={openTrackMenu}
      setOpenTrackMenu={setOpenTrackMenu}
      tracks={subtitleTracks}
      selectedTrackId={selectedSubtitleTrack}
      onSelectTrack={onSelectSubtitleTrack}
    >
      <CaptionButton
        filled={filled}
        onToggle={onToggle}
        isMenuOpen={openTrackMenu === "captions"}
      />
    </TrackMenu>
  )
}

export default CaptionControl
