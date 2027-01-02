import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import Slider from "./Slider"
import { formatTime } from "./utils/number"

const VideoPreview = lazy(() => import("./VideoPreview"))

interface ProgressBarProps {
  /** Null if there are no pictures to show. */
  videoFile: File | null
  handleSeek: (e: React.ChangeEvent<HTMLInputElement>) => void
  seekValue: string
  duration: number
}

const ProgressBar: React.FC<ProgressBarProps> = ({
  videoFile,
  handleSeek,
  seekValue,
  duration,
}) => {
  const [isSeeking, setIsSeeking] = useState(false)
  const [localSeekValue, setLocalSeekValue] = useState(seekValue)
  const [hoverPercent, setHoverPercent] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!isSeeking) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLocalSeekValue(seekValue)
    }
  }, [isSeeking, seekValue])

  const inputValue = isSeeking ? localSeekValue : seekValue

  const tooltipPercent = useMemo(() => {
    const value = Number(inputValue)
    const percent = (!Number.isFinite(value)) ? 0 : Math.min(100, Math.max(0, value))
    if (isSeeking) return percent
    return hoverPercent ?? percent
  }, [hoverPercent, isSeeking, inputValue])

  const hasDuration = Number.isFinite(duration) && duration > 0
  const tooltipTime = hasDuration ? (duration / 100) * tooltipPercent : 0

  const updateHoverPercent = (clientX: number) => {
    const element = inputRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (!rect.width) return
    const ratio = (clientX - rect.left) / rect.width
    const clamped = Math.min(1, Math.max(0, ratio))
    setHoverPercent(clamped * 100)
  }

  return (
    <div className="absolute right-2 bottom-2 left-2 mx-4 flex h-8 items-center justify-center">
      <div className="relative flex w-full items-center">
        {(isSeeking || hoverPercent !== null) && (
          <>
            {videoFile && hasDuration && (
              <div
                className="pointer-events-none absolute bottom-5 flex w-48 -translate-x-1/2 justify-center"
                style={{ left: `clamp(6rem, ${tooltipPercent}%, 100% - 6rem)` }}
              >
                <Suspense>
                  <VideoPreview file={videoFile} time={tooltipTime} />
                </Suspense>
              </div>
            )}
            <div
              className="pointer-events-none glass absolute -top-7 rounded px-2 py-0.5 text-xs font-medium text-white"
              style={{ left: `${tooltipPercent}%`, transform: "translateX(-50%)" }}
            >
              {formatTime(tooltipTime)}
            </div>
          </>
        )}
        <Slider
          autoFocus
          ref={inputRef}
          min={0}
          max={100}
          step="0.1"
          onChange={(e) => {
            setLocalSeekValue(e.currentTarget.value)
            handleSeek(e)
          }}
          onPointerDown={() => setIsSeeking(true)}
          onPointerUp={() => setIsSeeking(false)}
          onPointerCancel={() => setIsSeeking(false)}
          onBlur={() => setIsSeeking(false)}
          onPointerEnter={(e) => updateHoverPercent(e.clientX)}
          onPointerMove={(e) => updateHoverPercent(e.clientX)}
          onPointerLeave={() => setHoverPercent(null)}
          onKeyDown={(e) => {
            e.preventDefault()
          }}
          value={inputValue}
        />
      </div>
    </div>
  )
}

export default ProgressBar
