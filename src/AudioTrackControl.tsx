import React from "react"
import { useTranslation } from "react-i18next"
import { twJoin } from "tailwind-merge"
import HeadphonesIcon from "./assets/icons/headphones.svg?react"
import { usePlayback } from "./hooks/usePlayback"
import TrackMenu, { type OpenTrackMenuProps } from "./TrackMenu"

const AudioTrackControl: React.FC<OpenTrackMenuProps> = ({ openTrackMenu, setOpenTrackMenu }) => {
  const { t } = useTranslation()
  const { audioTracks, selectedAudioTrackId, selectAudioTrack } = usePlayback()

  return (
    <TrackMenu
      name="audio"
      openTrackMenu={openTrackMenu}
      setOpenTrackMenu={setOpenTrackMenu}
      tracks={audioTracks}
      selectedTrackId={selectedAudioTrackId}
      onSelectTrack={selectAudioTrack}
    >
      <button
        tabIndex={-1}
        aria-label={t("others.audioTracks")}
        className={twJoin(
          "flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-colors duration-300 ease-in-out focus:outline-hidden",
          openTrackMenu === "audio" && "bg-zinc-500/50",
        )}
        onKeyDown={(e) => {
          e.preventDefault()
        }}
      >
        <HeadphonesIcon className="h-6 w-6 text-white" />
      </button>
    </TrackMenu>
  )
}

export default AudioTrackControl
