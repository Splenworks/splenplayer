import React from "react"
import MenuList from "./MenuList"
import type { MediaFile } from "./types/MediaFiles"
import { getMediaSourceKey } from "./utils/getMediaFiles"

interface MediaListProps {
  mediaFiles: MediaFile[]
  currentIndex: number
  setCurrentIndex: (index: number) => void
  showControls: boolean
  isMediaListHovered: boolean
  onMouseEnter: React.MouseEventHandler<HTMLDivElement>
  onMouseLeave: React.MouseEventHandler<HTMLDivElement>
}

const MediaList: React.FC<MediaListProps> = ({
  mediaFiles,
  currentIndex,
  setCurrentIndex,
  showControls,
  isMediaListHovered,
  onMouseEnter,
  onMouseLeave,
}) => {
  return (
    <div onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} className="-ml-2 max-w-2xl">
      <MenuList
        items={mediaFiles.map((mediaFile, index) => ({
          key: `${mediaFile.displayName}-${getMediaSourceKey(mediaFile)}-${index}`,
          label: mediaFile.displayName,
          prefix: (index + 1).toString().padStart(2, "0"),
        }))}
        selectedIndex={currentIndex}
        onSelect={setCurrentIndex}
        isOpen={showControls && isMediaListHovered}
      />
    </div>
  )
}

export default MediaList
