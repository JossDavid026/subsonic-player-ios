# whisper.cpp

The CPU build uses whisper.cpp v1.9.5 from commit
`d1be6fde11ac6e0407606b4e42fe72d34add8037`. The `vendor` directory holds
upstream CMake files, public headers, Whisper implementation, and GGML CPU
sources. See [the vendor license](vendor/LICENSE). Weights are installed by
the app after the user requests a download.

The app patch in `vendor/src/whisper.cpp` also forwards the public abort
callback to scheduled GGML CPU graphs and clears it when inference returns.
