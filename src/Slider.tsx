import React from "react"

// The size in the class names of the input.
const KNOB_SIZE_PX = 15

interface SliderProps extends Omit<React.ComponentProps<"input">, "type" | "className"> {
  value: string
  min: number
  max: number
}

/**
 * A range input in the style of the other controls. Browsers draw the track too
 * differently to style it, so it's a separate element below the input.
 */
const Slider: React.FC<SliderProps> = ({ value, min, max, ...props }) => {
  const percent = ((Number(value) - min) / (max - min)) * 100 || 0
  // The knob never leaves the track, so its center is only at the exact percentage halfway.
  const centerOffset = (KNOB_SIZE_PX / 2) * (1 - percent / 50)

  return (
    <div className="relative flex h-4 w-full items-center">
      <div className="glass absolute inset-x-px h-2 overflow-hidden rounded-full">
        <div
          className="h-full bg-white"
          style={{ width: `calc(${percent}% + ${centerOffset}px)` }}
        />
      </div>
      <input
        {...props}
        type="range"
        min={min}
        max={max}
        value={value}
        className="relative h-4 w-full cursor-pointer appearance-none bg-transparent outline-hidden [&::-moz-range-thumb]:size-[15px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-moz-range-track]:bg-transparent [&::-webkit-slider-thumb]:size-[15px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white"
      />
    </div>
  )
}

export default Slider
