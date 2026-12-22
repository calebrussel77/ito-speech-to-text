//! Mutes the machine's output while a dictation is being recorded.
//!
//! This used to be a hidden PowerShell process kept alive for the whole
//! session (~50 MB) just to call one COM method. The recorder is already
//! resident and already speaks WASAPI, so it does the call itself.
//!
//! The guard remembers whether the user had muted the machine beforehand, so
//! "unmute" never turns the sound back on against their will, and restores
//! the previous state when dropped: closing stdin (app quit or crash) in the
//! middle of a dictation must not leave the machine silent.

//! It works on its own thread: muting takes a few hundred milliseconds on some
//! drivers, and the `start` command that follows must not wait for it, or the
//! first words of the dictation would be lost.

#[cfg(target_os = "windows")]
use std::{
    sync::mpsc::{channel, Receiver, Sender},
    thread::{spawn, JoinHandle},
};

#[derive(Default)]
pub struct SystemMute {
    #[cfg(target_os = "windows")]
    worker: Option<(Sender<bool>, JoinHandle<()>)>,
}

#[cfg(target_os = "windows")]
impl SystemMute {
    pub fn mute(&mut self) {
        let (tx, _) = self.worker.get_or_insert_with(|| {
            let (tx, rx) = channel();
            (tx, spawn(move || mute_loop(&rx)))
        });
        let _ = tx.send(true);
    }

    pub fn unmute(&self) {
        if let Some((tx, _)) = &self.worker {
            let _ = tx.send(false);
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for SystemMute {
    fn drop(&mut self) {
        if let Some((tx, worker)) = self.worker.take() {
            drop(tx);
            let _ = worker.join();
        }
    }
}

/// Applies the requests in order, then restores the sound when they end.
#[cfg(target_os = "windows")]
fn mute_loop(requests: &Receiver<bool>) {
    let mut muted = None;
    while let Ok(mute) = requests.recv() {
        if !mute {
            restore(muted.take());
        } else if muted.is_none() {
            match windows_mute::MutedOutput::mute_default() {
                Ok(output) => muted = Some(output),
                Err(e) => eprintln!("[audio-recorder] Could not mute system audio: {e}"),
            }
        }
    }
    restore(muted);
}

#[cfg(target_os = "windows")]
fn restore(output: Option<windows_mute::MutedOutput>) {
    if let Some(Err(e)) = output.map(windows_mute::MutedOutput::restore) {
        eprintln!("[audio-recorder] Could not unmute system audio: {e}");
    }
}

// macOS drives its volume from the main process (osascript); other platforms
// never supported muting.
#[cfg(not(target_os = "windows"))]
impl SystemMute {
    pub const fn mute(&mut self) {}
    pub const fn unmute(&self) {}
}

#[cfg(target_os = "windows")]
mod windows_mute {
    use windows::core::Result;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    /// The output that was muted, kept so that the same one is restored even
    /// if the default device changed during the dictation (headset plugged).
    pub struct MutedOutput {
        volume: IAudioEndpointVolume,
        was_muted: bool,
    }

    impl MutedOutput {
        pub fn mute_default() -> Result<Self> {
            unsafe {
                // Harmless when this thread already did it for an earlier mute.
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
                let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
                let was_muted = volume.GetMute()?.as_bool();
                if !was_muted {
                    volume.SetMute(true, std::ptr::null())?;
                }
                Ok(Self { volume, was_muted })
            }
        }

        pub fn restore(self) -> Result<()> {
            if self.was_muted {
                return Ok(());
            }
            unsafe { self.volume.SetMute(false, std::ptr::null()) }
        }
    }
}
