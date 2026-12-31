# Provenance

The playback and visibility helpers in `lease.ts` and `hold.ts` adapt downstream work on `voice/music-output.ts` and `voice/output-return.ts` from a fork of [Pi Roam Voice](https://github.com/anulman/pi-roam-voice/tree/9068fabebda8fc898364e3ce44bcbbcbf50aabbf), based on [Mario Zechner’s original](https://github.com/badlogic/pi-roam-voice/tree/3f6ba0f8657dcfe75f9c5135968b4db49070acfe). The MIT copyright and permission notice is preserved in [LICENSE](LICENSE). No speech service binaries, models, recordings or media are included.

`controls.ts`, `prime.ts` and the native stream transport adapt [Pi Roam Music](https://github.com/anulman/pi-roam-music/tree/101118d3378b1ffa2a7990592f8309b4972dae76).

MIT License

Copyright (c) 2026 Pi Speech Music contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

`duplex/` adapts the browser-only audio engine, echo, activation and playback pipeline of [Pi Roam Voice](https://github.com/anulman/pi-roam-voice/tree/90f234570a74a33c4519c6325b166ef93c976c30) under the same MIT notice in [LICENSE](LICENSE).

## Recording samples

`duplex/recording.ts` adapts [Voice capture](https://github.com/badlogic/pi-roam-voice/blob/c370a38088548d4326215c0546b658da2ec895d7/capture.ts).

MIT License

Copyright (c) 2026 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
