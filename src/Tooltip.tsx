import React, { type PropsWithChildren } from "react"
import { twJoin } from "tailwind-merge"

interface TooltipProps {
  text: string
  place?: "bottom" | "top"
  align?: "left" | "right" | "center"
}

const Tooltip: React.FC<PropsWithChildren<TooltipProps>> = ({
  children,
  text,
  place = "top",
  align = "center",
}) => {
  if (!text) {
    return <>{children}</>
  }

  return (
    <div className="relative cursor-pointer">
      <div className="peer">{children}</div>
      <div
        className={twJoin(
          "glass absolute w-max rounded-sm px-2 py-1 opacity-0 transition-opacity duration-300 ease-in-out peer-hover:opacity-100",
          place === "top"
            ? "bottom-full -translate-y-2"
            : "top-full translate-y-2",
          align === "left"
            ? "left-0"
            : align === "right"
              ? "right-0"
              : "left-1/2 -translate-x-1/2",
        )}
      >
        <p className="text-xs font-normal text-white">{text}</p>
      </div>
      <svg
        viewBox="0 0 12 6"
        className={twJoin(
          "absolute left-1/2 h-1.5 w-3 -translate-x-1/2 fill-zinc-900/50 stroke-white/10 opacity-0 transition-opacity duration-300 ease-in-out peer-hover:opacity-100",
          place === "bottom"
            ? "top-full translate-y-[2px] rotate-180"
            : "bottom-full -translate-y-[2px]",
        )}
      >
        <path d="M0 0L6 6L12 0" />
      </svg>
    </div>
  )
}

export default Tooltip
