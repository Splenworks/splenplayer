import React, { useEffect, useRef, useState } from "react"
import { VideoPreviewer } from "./utils/videoPreviewer"

// Twice as large as on the screen, because many screens have that many pixels.
const MAX_WIDTH = 384
const MAX_HEIGHT = 216

interface VideoPreviewProps {
  file: File
  time: number
}

/** A small picture of what the video shows at the given time. */
const VideoPreview: React.FC<VideoPreviewProps> = ({ file, time }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const previewerRef = useRef<VideoPreviewer | null>(null)
  const [picturedFile, setPicturedFile] = useState<File | null>(null)

  useEffect(() => {
    if (!canvasRef.current) return
    const previewer = new VideoPreviewer(file, canvasRef.current, () => setPicturedFile(file))
    previewerRef.current = previewer
    return () => previewer.destroy()
  }, [file])

  useEffect(() => {
    previewerRef.current?.show(time)
  }, [file, time])

  return (
    <canvas
      ref={canvasRef}
      width={MAX_WIDTH}
      height={MAX_HEIGHT}
      hidden={picturedFile !== file}
      className="m-1 mb-0.5 max-h-27 max-w-48 rounded-md"
    />
  )
}

export default VideoPreview
