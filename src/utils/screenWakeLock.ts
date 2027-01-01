// Browsers keep the screen on while a <video> element is playing, but they can't
// tell that a canvas shows a video. This asks them to do the same for a canvas.
export class ScreenWakeLock {
  private isWanted = false
  private isRequesting = false
  private sentinel: WakeLockSentinel | null = null

  request() {
    if (this.isWanted) return
    this.isWanted = true
    // The browser drops the lock whenever the tab gets hidden, so ask again afterwards.
    document.addEventListener("visibilitychange", this.acquire)
    void this.acquire()
  }

  release() {
    this.isWanted = false
    document.removeEventListener("visibilitychange", this.acquire)
    void this.sentinel?.release()
    this.sentinel = null
  }

  private readonly acquire = async () => {
    const isHeld = this.sentinel !== null && !this.sentinel.released
    if (!this.isWanted || this.isRequesting || isHeld) return
    // Older browsers and pages without HTTPS don't have this API.
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible") return

    this.isRequesting = true
    try {
      const sentinel = await navigator.wakeLock.request("screen")
      if (this.isWanted) {
        this.sentinel = sentinel
      } else {
        // Playback has stopped in the meantime.
        void sentinel.release()
      }
    } catch (error) {
      // The device may refuse, for example when its battery is low. Playback goes on regardless.
      console.debug("Could not keep the screen on:", error)
    } finally {
      this.isRequesting = false
    }
  }
}
