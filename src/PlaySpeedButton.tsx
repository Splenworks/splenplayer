import React from "react"
import { twMerge } from "tailwind-merge"

interface PlaySpeedButtonProps {
  playSpeed: number
  onClick: () => void
  isSelected?: boolean
  className?: string
}

const PlaySpeedButton: React.FC<PlaySpeedButtonProps> = ({
  playSpeed,
  onClick,
  isSelected,
  className,
}) => {
  return (
    <div
      className={twMerge(
        "play-speed-button z-10 flex h-7 min-h-7 w-full shrink-0 cursor-pointer items-center justify-center text-white/85 transition-colors duration-200 ease-in-out",
        isSelected ? "bg-zinc-500/50 text-white" : "hover:bg-zinc-500/30",
        className,
      )}
      data-play-speed={playSpeed}
      onClick={onClick}
    >
      <span className="text-xs">{playSpeed.toFixed(1)}x</span>
    </div>
  )
}

export default PlaySpeedButton
