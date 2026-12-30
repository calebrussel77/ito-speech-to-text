use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tinyasr::{Event, Files, Models, Options, Session, Transcription, Word};

const MSG_TYPE_JSON: u8 = 1;
const MSG_TYPE_AUDIO: u8 = 2;
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Load {
        model_path: String,
        vad_path: String,
        para_path: Option<String>,
        lid_path: Option<String>,
        #[serde(default = "default_threads")]
        threads: usize,
    },
    StartStream {
        lang: String,
        #[serde(default = "default_beam")]
        beam: usize,
        #[serde(default = "default_low_cpu")]
        low_cpu: bool,
        #[serde(default = "default_stream_threads")]
        threads: usize,
        #[serde(default)]
        hotwords: Vec<String>,
    },
    StartBatch {
        lang: String,
        #[serde(default = "default_beam")]
        beam: usize,
        #[serde(default = "default_batch_threads")]
        threads: usize,
        #[serde(default)]
        hotwords: Vec<String>,
    },
    Finish,
    Cancel,
    DetectLang {
        allowed: Vec<String>,
    },
    Shutdown,
}

fn default_threads() -> usize {
    2
}
fn default_stream_threads() -> usize {
    2
}
fn default_batch_threads() -> usize {
    4
}
fn default_beam() -> usize {
    4
}
fn default_low_cpu() -> bool {
    true
}

#[derive(Debug, Serialize)]
struct WordOut {
    word: String,
    start: f32,
    end: f32,
    join: bool,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OutEvent<'a> {
    Ready {
        langs: Vec<&'a str>,
        load_ms: u64,
    },
    Partial {
        open: String,
        tail: String,
    },
    Commit {
        text: String,
    },
    Final {
        text: String,
        words: Vec<WordOut>,
        finish_ms: u64,
        duration_ms: u64,
    },
    Lang {
        code: String,
        prob: f32,
    },
    Error {
        message: String,
    },
}

fn emit(out: &mut impl Write, event: &OutEvent<'_>) {
    if let Ok(line) = serde_json::to_string(event) {
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

fn emit_error(out: &mut impl Write, message: impl Into<String>) {
    emit(
        out,
        &OutEvent::Error {
            message: message.into(),
        },
    );
}

fn words_out(words: &[Word]) -> Vec<WordOut> {
    words
        .iter()
        .map(|w| WordOut {
            word: w.text.clone(),
            start: w.start,
            end: w.end,
            join: w.join,
        })
        .collect()
}

fn join_words(words: &[Word]) -> String {
    let mut out = String::new();
    for (i, w) in words.iter().enumerate() {
        if i > 0 && !w.join && !out.ends_with('\n') && !w.text.starts_with('\n') {
            out.push(' ');
        }
        out.push_str(&w.text);
    }
    out
}

fn decode_pcm_i16_le(bytes: &[u8], dst: &mut Vec<f32>) {
    dst.clear();
    let sample_count = bytes.len() / 2;
    dst.reserve(sample_count);
    for chunk in bytes.chunks_exact(2) {
        let sample = i16::from_le_bytes([chunk[0], chunk[1]]);
        dst.push(sample as f32 / 32768.0);
    }
}

fn read_frame(reader: &mut impl Read) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut header = [0u8; 5];
    match reader.read_exact(&mut header) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let msg_type = header[0];
    let len = u32::from_le_bytes([header[1], header[2], header[3], header[4]]) as usize;
    if len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame too large: {len}"),
        ));
    }
    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some((msg_type, payload)))
}

enum ActiveMode<'m> {
    Stream {
        session: Box<Session<'m>>,
        committed: Vec<Word>,
        samples: usize,
    },
    Batch {
        tx: Box<Transcription<'m>>,
        samples: usize,
    },
}

struct LoadedState {
    models: Models,
    lid: Option<tinyasr::lid::Model>,
    model_path: PathBuf,
}

fn load_state(
    model_path: &str,
    vad_path: &str,
    para_path: Option<&str>,
    lid_path: Option<&str>,
    threads: usize,
) -> Result<(LoadedState, u64), String> {
    let t0 = Instant::now();
    let asr_bytes = fs::read(model_path).map_err(|e| format!("read model: {e}"))?;
    let vad_bytes = fs::read(vad_path).map_err(|e| format!("read vad: {e}"))?;
    let mut models = Models::load(Files {
        asr: &asr_bytes,
        vad: &vad_bytes,
    })
    .map_err(|e| format!("load model: {e}"))?;

    if let Some(p) = para_path.filter(|s| !s.is_empty() && Path::new(s).exists()) {
        let para_bytes = fs::read(p).map_err(|e| format!("read tinypar: {e}"))?;
        models
            .set_para(Some(&para_bytes))
            .map_err(|e| format!("set_para: {e}"))?;
    }

    models.set_threads(threads.max(1));

    let lid = if let Some(p) = lid_path.filter(|s| !s.is_empty() && Path::new(s).exists()) {
        let lid_bytes = fs::read(p).map_err(|e| format!("read tinylid: {e}"))?;
        let mut model = tinyasr::lid::Model::from_bytes(&lid_bytes)
            .map_err(|e| format!("load tinylid: {e}"))?;
        model
            .set_vad(&vad_bytes)
            .map_err(|e| format!("tinylid set_vad: {e}"))?;
        Some(model)
    } else {
        None
    };

    let load_ms = t0.elapsed().as_millis() as u64;
    Ok((
        LoadedState {
            models,
            lid,
            model_path: PathBuf::from(model_path),
        },
        load_ms,
    ))
}

fn handle_stream_events(events: Vec<Event>, committed: &mut Vec<Word>, out: &mut impl Write) {
    for ev in events {
        match ev {
            Event::Commit(ws) => {
                if !ws.is_empty() {
                    committed.extend(ws);
                    emit(
                        out,
                        &OutEvent::Commit {
                            text: join_words(committed),
                        },
                    );
                }
            }
            Event::Replace(ws) => {
                *committed = ws;
                emit(
                    out,
                    &OutEvent::Commit {
                        text: join_words(committed),
                    },
                );
            }
            Event::Partial { open, tail } => {
                emit(
                    out,
                    &OutEvent::Partial {
                        open: join_words(&open),
                        tail: join_words(&tail),
                    },
                );
            }
            Event::Eou { .. } => {}
        }
    }
}

fn run_loop(state: &mut Option<LoadedState>) {
    let stdin = io::stdin();
    let mut reader = io::BufReader::new(stdin.lock());
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut pcm_buf: Vec<f32> = Vec::with_capacity(4096);
    let mut lid_pcm: Vec<f32> = Vec::new();

    while let Ok(Some((msg_type, payload))) = read_frame(&mut reader) {
        if msg_type != MSG_TYPE_JSON {
            // Audio received while idle: ignore safely.
            continue;
        }
        let cmd: Command = match serde_json::from_slice(&payload) {
            Ok(c) => c,
            Err(e) => {
                emit_error(&mut out, format!("invalid command: {e}"));
                continue;
            }
        };

        match cmd {
            Command::Shutdown => return,
            Command::Cancel | Command::Finish => {
                // Idle no-op.
            }
            Command::Load {
                model_path,
                vad_path,
                para_path,
                lid_path,
                threads,
            } => {
                let already_loaded = state
                    .as_ref()
                    .is_some_and(|s| s.model_path == Path::new(&model_path));
                if already_loaded {
                    if let Some(s) = state.as_mut() {
                        s.models.set_threads(threads.max(1));
                        emit(
                            &mut out,
                            &OutEvent::Ready {
                                langs: s.models.langs(),
                                load_ms: 0,
                            },
                        );
                    }
                    continue;
                }
                // Drop previous model before loading the next so RAM stays bounded.
                *state = None;
                match load_state(
                    &model_path,
                    &vad_path,
                    para_path.as_deref(),
                    lid_path.as_deref(),
                    threads,
                ) {
                    Ok((loaded, load_ms)) => {
                        let langs = loaded.models.langs();
                        emit(&mut out, &OutEvent::Ready { langs, load_ms });
                        *state = Some(loaded);
                    }
                    Err(err) => emit_error(&mut out, err),
                }
            }
            Command::DetectLang { allowed } => {
                let Some(s) = state.as_mut() else {
                    emit_error(&mut out, "model not loaded");
                    continue;
                };
                let Some(lid) = s.lid.as_mut() else {
                    emit_error(&mut out, "tinylid not loaded");
                    continue;
                };
                lid_pcm.clear();
                while let Ok(Some((mt, pl))) = read_frame(&mut reader) {
                    if mt == MSG_TYPE_AUDIO {
                        decode_pcm_i16_le(&pl, &mut pcm_buf);
                        lid_pcm.extend_from_slice(&pcm_buf);
                        continue;
                    }
                    if let Ok(sub) = serde_json::from_slice::<Command>(&pl) {
                        match sub {
                            Command::Finish => break,
                            Command::Cancel => {
                                lid_pcm.clear();
                                break;
                            }
                            Command::Shutdown => return,
                            _ => {}
                        }
                    }
                }
                if !lid_pcm.is_empty() {
                    let allowed_refs: Vec<&str> = allowed.iter().map(String::as_str).collect();
                    match lid.detect(&lid_pcm, &allowed_refs) {
                        Some((code, prob)) => emit(&mut out, &OutEvent::Lang { code, prob }),
                        None => emit(
                            &mut out,
                            &OutEvent::Lang {
                                code: String::new(),
                                prob: 0.0,
                            },
                        ),
                    }
                }
            }
            Command::StartStream {
                lang,
                beam,
                low_cpu,
                threads,
                hotwords,
            } => {
                let Some(s) = state.as_mut() else {
                    emit_error(&mut out, "model not loaded");
                    continue;
                };
                s.models.set_threads(threads.max(1));
                let origin = Instant::now();
                let clock = Box::new(move || origin.elapsed().as_secs_f64());
                let mut session = match Session::new(
                    &s.models,
                    &lang,
                    Options {
                        clock: Some(clock),
                        decode_rtf: 0.1,
                        beam: beam.max(1),
                        low_cpu,
                    },
                ) {
                    Ok(sess) => sess,
                    Err(err) => {
                        emit_error(&mut out, err);
                        continue;
                    }
                };
                if !hotwords.is_empty() {
                    let refs: Vec<&str> = hotwords.iter().map(String::as_str).collect();
                    session.set_context_phrases(&refs, 0.0);
                }
                let mut active = ActiveMode::Stream {
                    session: Box::new(session),
                    committed: Vec::new(),
                    samples: 0,
                };
                if drive_active(&mut active, &mut reader, &mut out, &mut pcm_buf) {
                    return;
                }
            }
            Command::StartBatch {
                lang,
                beam,
                threads,
                hotwords,
            } => {
                let Some(s) = state.as_mut() else {
                    emit_error(&mut out, "model not loaded");
                    continue;
                };
                s.models.set_threads(threads.max(1));
                let mut tx = match Transcription::new(&s.models, &lang, beam.max(1)) {
                    Ok(t) => t,
                    Err(err) => {
                        emit_error(&mut out, err);
                        continue;
                    }
                };
                if !hotwords.is_empty() {
                    let refs: Vec<&str> = hotwords.iter().map(String::as_str).collect();
                    tx.set_context_phrases(&refs, 0.0);
                }
                let mut active = ActiveMode::Batch {
                    tx: Box::new(tx),
                    samples: 0,
                };
                if drive_active(&mut active, &mut reader, &mut out, &mut pcm_buf) {
                    return;
                }
            }
        }
    }
}

/// Returns `true` when the worker received `Shutdown`.
fn drive_active(
    active: &mut ActiveMode<'_>,
    reader: &mut impl Read,
    out: &mut impl Write,
    pcm_buf: &mut Vec<f32>,
) -> bool {
    while let Ok(Some((msg_type, payload))) = read_frame(reader) {
        if msg_type == MSG_TYPE_AUDIO {
            decode_pcm_i16_le(&payload, pcm_buf);
            match active {
                ActiveMode::Stream {
                    session,
                    committed,
                    samples,
                } => {
                    *samples += pcm_buf.len();
                    let evs = session.push(pcm_buf);
                    handle_stream_events(evs, committed, out);
                }
                ActiveMode::Batch { tx, samples } => {
                    *samples += pcm_buf.len();
                    tx.push(pcm_buf);
                }
            }
            continue;
        }

        let cmd: Command = match serde_json::from_slice(&payload) {
            Ok(c) => c,
            Err(e) => {
                emit_error(out, format!("invalid command: {e}"));
                continue;
            }
        };

        match cmd {
            Command::Finish => {
                let t0 = Instant::now();
                match active {
                    ActiveMode::Stream {
                        session,
                        committed,
                        samples,
                    } => {
                        let evs = session.finish();
                        handle_stream_events(evs, committed, out);
                        let text = join_words(committed);
                        let words = words_out(committed);
                        let finish_ms = t0.elapsed().as_millis() as u64;
                        let duration_ms = (*samples as u64 * 1000) / u64::from(SAMPLE_RATE);
                        emit(
                            out,
                            &OutEvent::Final {
                                text,
                                words,
                                finish_ms,
                                duration_ms,
                            },
                        );
                    }
                    ActiveMode::Batch { tx, samples } => {
                        tx.finish();
                        let mut words = Vec::new();
                        for piece in tx {
                            words.extend(piece);
                        }
                        let text = join_words(&words);
                        let words = words_out(&words);
                        let finish_ms = t0.elapsed().as_millis() as u64;
                        let duration_ms = (*samples as u64 * 1000) / u64::from(SAMPLE_RATE);
                        emit(
                            out,
                            &OutEvent::Final {
                                text,
                                words,
                                finish_ms,
                                duration_ms,
                            },
                        );
                    }
                }
                return false;
            }
            Command::Cancel => return false,
            Command::Shutdown => return true,
            _ => emit_error(out, "session already active"),
        }
    }
    true
}

fn main() {
    let mut state: Option<LoadedState> = None;
    run_loop(&mut state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn decodes_pcm_i16_le_to_f32() {
        let samples: [i16; 4] = [0, 16384, -16384, i16::MIN];
        let mut bytes = Vec::new();
        for s in samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let mut dst = Vec::new();
        decode_pcm_i16_le(&bytes, &mut dst);
        assert_eq!(dst.len(), 4);
        assert!((dst[0] - 0.0).abs() < 1e-6);
        assert!((dst[1] - 0.5).abs() < 1e-6);
        assert!((dst[2] + 0.5).abs() < 1e-6);
        assert!((dst[3] + 1.0).abs() < 1e-6);
    }

    #[test]
    fn ignores_trailing_odd_byte() {
        let mut dst = Vec::new();
        decode_pcm_i16_le(&[0, 0, 42], &mut dst);
        assert_eq!(dst.len(), 1);
    }

    #[test]
    fn reads_framed_message_and_eof() {
        let payload = br#"{"cmd":"cancel"}"#;
        let mut buf = vec![MSG_TYPE_JSON];
        buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        buf.extend_from_slice(payload);

        let mut cursor = Cursor::new(buf);
        let (t, data) = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(t, MSG_TYPE_JSON);
        assert_eq!(data, payload);
        assert!(read_frame(&mut cursor).unwrap().is_none());
    }

    #[test]
    fn joins_words_respecting_join_flag() {
        let words = vec![
            Word {
                text: "Hello".into(),
                start: 0.0,
                end: 0.2,
                join: false,
            },
            Word {
                text: ",".into(),
                start: 0.2,
                end: 0.25,
                join: true,
            },
            Word {
                text: "world".into(),
                start: 0.3,
                end: 0.6,
                join: false,
            },
        ];
        assert_eq!(join_words(&words), "Hello, world");
        let serialized = words_out(&words);
        assert_eq!(serialized.len(), 3);
        assert_eq!(serialized[0].word, "Hello");
        assert!((serialized[2].start - 0.3).abs() < 1e-6);
        assert!((serialized[2].end - 0.6).abs() < 1e-6);
        assert!(serialized[1].join);
    }

    #[test]
    fn rejects_oversized_frame() {
        let mut buf = vec![MSG_TYPE_AUDIO];
        buf.extend_from_slice(&((MAX_FRAME_BYTES + 1) as u32).to_le_bytes());
        let mut cursor = Cursor::new(buf);
        assert!(read_frame(&mut cursor).is_err());
    }
}
