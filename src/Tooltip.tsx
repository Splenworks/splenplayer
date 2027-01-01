import React, { type PropsWithChildren } from "react"
import { twJoin } from "tailwind-merge"

interface TooltipProps {
  text: string
  place?: "bottom" | "top"
  align?: "left" | "right" | "center"
}

const ARROW_SIZE_PX = 6
const CORNER_RADIUS_PX = 4
const CORNER_ANGLES = [0, 30, 60, 90].map((degrees) => (degrees * Math.PI) / 180)

// The arrow points to the center of the button, which is 40 pixels wide.
const ARROW_POSITIONS = { left: "20px", center: "50%", right: "calc(100% - 20px)" }

const fromStart = (px: number) => `${px.toFixed(2)}px`
const fromEnd = (px: number) => `calc(100% - ${px.toFixed(2)}px)`

/**
 * The points of a bubble together with its arrow. As two shapes, there would
 * be a line between them because they are translucent.
 */
const getShape = (
  place: NonNullable<TooltipProps["place"]>,
  align: NonNullable<TooltipProps["align"]>,
  inset: number,
) => {
  // The distance from the side with the arrow, and from the opposite one.
  const [fromArrow, fromBack] = place === "top" ? [fromEnd, fromStart] : [fromStart, fromEnd]
  const radius = CORNER_RADIUS_PX - inset
  const corner = CORNER_ANGLES.map((angle) => ({
    x: CORNER_RADIUS_PX - radius * Math.cos(angle),
    y: CORNER_RADIUS_PX - radius * Math.sin(angle),
  }))
  const reversedCorner = [...corner].reverse()
  const arrowX = (px: number) => `calc(${ARROW_POSITIONS[align]} + ${px.toFixed(2)}px)`
  const arrowWidth = ARROW_SIZE_PX - inset * (Math.SQRT2 - 1)

  const points = [
    ...corner.map(({ x, y }) => [fromStart(x), fromBack(y)]),
    ...reversedCorner.map(({ x, y }) => [fromEnd(x), fromBack(y)]),
    ...corner.map(({ x, y }) => [fromEnd(x), fromArrow(ARROW_SIZE_PX + y)]),
    [arrowX(arrowWidth), fromArrow(ARROW_SIZE_PX + inset)],
    [arrowX(0), fromArrow(inset * Math.SQRT2)],
    [arrowX(-arrowWidth), fromArrow(ARROW_SIZE_PX + inset)],
    ...reversedCorner.map(({ x, y }) => [fromStart(x), fromArrow(ARROW_SIZE_PX + y)]),
  ]
  // Back to the first point, so that another shape can follow.
  return [...points, points[0]].map((point) => point.join(" ")).join(",")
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

  const shape = getShape(place, align, 0)
  return (
    <div className="relative cursor-pointer">
      <div className="peer">{children}</div>
      <div
        className={twJoin(
          // It may cover other controls, even while it's invisible.
          "pointer-events-none absolute w-max bg-zinc-900/50 px-2 opacity-0 backdrop-blur-md transition-opacity duration-300 ease-in-out peer-hover:opacity-100",
          place === "top"
            ? "bottom-full -translate-y-0.5 pt-1 pb-2.5"
            : "top-full translate-y-0.5 pt-2.5 pb-1",
          align === "left" ? "left-0" : align === "right" ? "right-0" : "left-1/2 -translate-x-1/2",
        )}
        style={{ clipPath: `polygon(${shape})` }}
      >
        <div
          className="absolute inset-0 bg-white/10"
          style={{ clipPath: `polygon(evenodd, ${shape}, ${getShape(place, align, 1)})` }}
        />
        <p className="text-xs font-normal text-white">{text}</p>
      </div>
    </div>
  )
}

export default Tooltip
