// FOLLOW-ON: native Whisper sidecar (NOT built yet, do not fake it).
//
// The transcription build (commit c0679eb) is honest about its limit:
// local Whisper does not run inside a browser, so in the web app "Local
// only" mode shows setup steps instead of transcribing, and only the Groq
// path actually transcribes.
//
// The desktop app is where that gets fixed, because a Tauri app can run a
// real native binary next to it. The intended design, for the follow-on
// build, is:
//   1. Ship a whisper.cpp binary as a Tauri sidecar (one per platform:
//      whisper-server / whisper-cli built from ggml-org/whisper.cpp, or
//      the `whisper` binary bundled the way Tauri sidecars work, with the
//      `-bin` suffix convention and a `sidecar: true` entry in
//      tauri.conf.json).
//   2. Ship the ggml model file (Small is the suggested default, see the
//      Transcription settings page) next to it, or download it on first
//      use the way the settings page already downloads the model file.
//   3. Implement `transcribe_local` below: spawn the sidecar with the
//      audio file, read the transcript text back, and hand it to the same
//      code path that saves a Groq transcript onto the meeting record.
//   4. Until then, Local only mode in the desktop app behaves exactly
//      like Local only mode in the browser: it shows the setup steps.
//      Nothing here pretends otherwise.
//
// This file exists so the hook has one obvious home. It is deliberately
// not wired to any Tauri command yet.
use std::path::PathBuf;

/// Transcribe `audio_file` fully on this machine with a native Whisper
/// sidecar. Returns the transcript text on success.
///
/// NOT IMPLEMENTED yet: there is no sidecar binary bundled with this
/// build, so this always returns the error below. Callers must surface
/// that error as "local transcription is not available yet" and offer the
/// Groq path instead of failing silently or inventing a transcript.
#[allow(dead_code)]
pub fn transcribe_local(_audio_file: &PathBuf, _model_file: &PathBuf) -> Result<String, String> {
    Err(
        "Local transcription is not available yet: no Whisper sidecar binary is bundled with this build. \
        Use Groq transcription (Transcription settings, Groq key), or wait for the native Whisper sidecar follow-on. \
        See src-tauri/src/whisper.rs."
            .to_string(),
    )
}
