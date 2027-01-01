import React from "react"
import { twJoin } from "tailwind-merge"

interface CaptionButtonProps {
  filled: boolean
  onToggle: () => void
  isMenuOpen?: boolean
}

const CaptionButton: React.FC<CaptionButtonProps> = ({ filled, onToggle, isMenuOpen = false }) => {
  return (
    <div
      className={twJoin(
        "flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-colors duration-300 ease-in-out hover:bg-zinc-500/50 focus:outline-hidden",
        isMenuOpen && "bg-zinc-500/50",
      )}
      onClick={onToggle}
    >
      <button
        tabIndex={-1}
        className={twJoin(
          "flex h-5 w-6 cursor-pointer items-center justify-center rounded-md border-2 border-white font-mono text-xs leading-none font-semibold outline-hidden transition-colors duration-300 ease-in-out focus:outline-hidden",
          filled ? "bg-white text-black" : "bg-transparent text-white",
        )}
      >
        CC
      </button>
    </div>
  )
}

export default CaptionButton
