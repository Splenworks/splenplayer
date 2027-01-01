import React from "react"
import { twMerge } from "tailwind-merge"

interface SubtitleSyncActionButtonProps {
  label: string
  onClick: () => void
  className?: string
  labelClassName?: string
}

const SubtitleSyncActionButton: React.FC<SubtitleSyncActionButtonProps> = ({
  label,
  onClick,
  className,
  labelClassName,
}) => {
  return (
    <button
      tabIndex={-1}
      className={twMerge(
        "z-10 flex h-7 min-h-7 w-full shrink-0 cursor-pointer items-center justify-center text-white/85 transition-colors duration-200 ease-in-out hover:bg-zinc-500/30",
        className,
      )}
      onClick={onClick}
    >
      <span className={twMerge("text-xs", labelClassName)}>{label}</span>
    </button>
  )
}

export default SubtitleSyncActionButton
