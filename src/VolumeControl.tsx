import React from "react"
import { twMerge } from "tailwind-merge"
import VolumeIcon from "./assets/icons/volume-max.svg?react"
import MuteIcon from "./assets/icons/volume-mute.svg?react"
import Slider from "./Slider"

interface VolumeControlProps {
  volume: string
  handleVolumeChange: (value: string) => void
  expanded?: boolean
}

const VolumeControl: React.FC<VolumeControlProps> = ({
  volume,
  handleVolumeChange,
  expanded = false,
}) => {
  return (
    <div
      className={twMerge(
        "flex h-10 w-10 cursor-pointer flex-row-reverse items-center overflow-hidden rounded-full p-1 transition-all duration-300 ease-in-out hover:glass hover:w-40 focus:outline-hidden",
        expanded && "glass w-40",
      )}
    >
      <button
        tabIndex={-1}
        className="cursor-pointer mx-2 h-6 w-6 outline-hidden focus:outline-hidden"
        onClick={() => {
          handleVolumeChange(volume === "0" ? "0.5" : "0")
        }}
      >
        {Number(volume) === 0 ? (
          <MuteIcon className="h-6 w-6 text-white" />
        ) : (
          <VolumeIcon className="h-6 w-6 text-white" />
        )}
      </button>
      <div className="mr-0.5 w-24 shrink-0">
        <Slider
          tabIndex={-1}
          min={0}
          max={1}
          step="0.1"
          onChange={(e) => handleVolumeChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
          }}
          value={volume}
        />
      </div>
    </div>
  )
}

export default VolumeControl
