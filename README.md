## Overview

SplenPlayer is a simple web player that allows you to play your local video or music files. It was mainly created to allow subtitles to be displayed on the video player.

## Supported files

Files are played by the browser's own `<video>` element whenever possible. Other local files are handled in one of these ways:

- **[Mediabunny](https://mediabunny.dev)** decodes the file during playback, without converting it first. This covers ProRes, HEVC (when the browser can't decode it), AC-3, E-AC-3, DTS and TrueHD audio, and MPEG-TS files. Playback speed can't be changed for these files.
- **ffmpeg.wasm** converts WMA and FLV files before playing them.

## Installation

To install the project, use the following command:

```bash
yarn install
```

## Development

To start the development server, use the following command:

```bash
yarn dev
```

## License

This project is licensed under the [MIT License](LICENSE). The exception is `src/utils/mediabunnyPlayer.ts`, which is adapted from Mediabunny's media player example and licensed under the [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/).
