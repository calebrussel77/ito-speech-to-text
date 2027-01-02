use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tinyasr::{Event, Files, Models, Options, Session, Transcription, Word};

const MSG_TYPE_JSON: u8 = 1;
const MSG_TYPE_AUDIO: u8 = 2;
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const SAMPLE_RATE: usize = 16_000;

/// Merge speech ranges separated by less than 450 ms of silence (intra-sentence breath).
const BATCH_MERGE_GAP_SAMPLES: usize = SAMPLE_RATE * 450 / 1000;
/// Cap any single merged batch segment at 20 s to keep decoding latency bounded.
const BATCH_MAX_SEG_SAMPLES: usize = SAMPLE_RATE * 20;
/// Minimum audio before running fast LID on a live streaming sentence (~1.35 s).
const STREAM_LID_TRIGGER_SAMPLES: usize = SAMPLE_RATE * 1350 / 1000;
/// Maximum buffered audio per uncommitted sentence for potential language hot-swap (~4.5 s).
const STREAM_LID_MAX_BUF_SAMPLES: usize = SAMPLE_RATE * 4500 / 1000;
/// Minimum confidence to switch language mid-dictation in streaming mode.
const STREAM_SWITCH_CONFIDENCE: f32 = 0.70;
/// Minimum confidence to switch language between segments in batch mode.
const BATCH_SWITCH_CONFIDENCE: f32 = 0.62;

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Command {
    Load {
        model_path: String,
        #[serde(default)]
        secondary_model_path: Option<String>,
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
    words_out_with_offset(words, 0.0)
}

fn words_out_with_offset(words: &[Word], offset_sec: f32) -> Vec<WordOut> {
    words
        .iter()
        .map(|w| WordOut {
            word: w.text.clone(),
            start: w.start + offset_sec,
            end: w.end + offset_sec,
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

fn append_text_segment(acc: &mut String, segment: &str) {
    let trimmed = segment.trim();
    if trimmed.is_empty() {
        return;
    }
    if !acc.is_empty() && !acc.ends_with('\n') && !trimmed.starts_with('\n') {
        acc.push(' ');
    }
    acc.push_str(trimmed);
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

/// Merge adjacent VAD speech ranges separated by brief pauses into sentence-sized
/// chunks so each sentence can be classified and decoded in its own language.
fn merge_speech_ranges(
    ranges: &[(usize, usize)],
    max_gap: usize,
    max_len: usize,
) -> Vec<(usize, usize)> {
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for &(s, e) in ranges {
        if e <= s {
            continue;
        }
        if let Some(last) = merged.last_mut()
            && s.saturating_sub(last.1) <= max_gap
            && e.saturating_sub(last.0) <= max_len
        {
            last.1 = last.1.max(e);
            continue;
        }
        merged.push((s, e));
    }
    merged
}

fn detect_segment_lang(
    lid: &tinyasr::lid::Model,
    pcm: &[f32],
    candidates: &[&str],
    fallback: &str,
    min_confidence: f32,
) -> (String, f32) {
    let speech = lid.speech(pcm);
    let audio = speech.as_deref().unwrap_or(pcm);
    if audio.len() < SAMPLE_RATE / 4 {
        return (fallback.to_string(), 0.0);
    }
    let probs = lid.predict_parallel(audio, tinyasr::lid::Mode::Fast);
    let restricted = lid.restrict(&probs, candidates);
    if let Some((lang, prob)) = lid.top(&restricted, 1).into_iter().next() {
        if lang == fallback || prob >= min_confidence {
            return (lang.to_string(), prob);
        }
        return (fallback.to_string(), prob);
    }
    (fallback.to_string(), 0.0)
}

struct LoadedState {
    models: Models,
    secondary: Option<Models>,
    lid: Option<tinyasr::lid::Model>,
    model_path: PathBuf,
    secondary_model_path: Option<PathBuf>,
}

impl LoadedState {
    fn all_langs(&self) -> Vec<&str> {
        let mut langs = self.models.langs();
        if let Some(sec) = &self.secondary {
            for l in sec.langs() {
                if !langs.contains(&l) {
                    langs.push(l);
                }
            }
        }
        langs
    }

    fn model_for_lang(&self, lang: &str) -> &Models {
        if self
            .models
            .langs()
            .iter()
            .any(|l| l.eq_ignore_ascii_case(lang))
        {
            return &self.models;
        }
        if let Some(sec) = &self.secondary
            && sec.langs().iter().any(|l| l.eq_ignore_ascii_case(lang))
        {
            return sec;
        }
        &self.models
    }

    fn supports_bilingual(&self) -> bool {
        self.secondary.is_some() && self.lid.is_some()
    }

    fn set_threads(&mut self, threads: usize) {
        let t = threads.max(1);
        self.models.set_threads(t);
        if let Some(sec) = &mut self.secondary {
            sec.set_threads(t);
        }
        if let Some(lid) = &mut self.lid {
            lid.set_threads(t);
        }
    }
}

fn load_single_model(
    model_path: &str,
    vad_bytes: &[u8],
    para_bytes: Option<&[u8]>,
    threads: usize,
) -> Result<Models, String> {
    let asr_bytes = fs::read(model_path).map_err(|e| format!("read model: {e}"))?;
    let mut models = Models::load(Files {
        asr: &asr_bytes,
        vad: vad_bytes,
    })
    .map_err(|e| format!("load model: {e}"))?;
    if let Some(pb) = para_bytes {
        models
            .set_para(Some(pb))
            .map_err(|e| format!("set_para: {e}"))?;
    }
    models.set_threads(threads.max(1));
    Ok(models)
}

fn load_state(
    model_path: &str,
    secondary_model_path: Option<&str>,
    vad_path: &str,
    para_path: Option<&str>,
    lid_path: Option<&str>,
    threads: usize,
) -> Result<(LoadedState, u64), String> {
    let t0 = Instant::now();
    let vad_bytes = fs::read(vad_path).map_err(|e| format!("read vad: {e}"))?;
    let para_bytes = match para_path.filter(|s| !s.is_empty() && Path::new(s).exists()) {
        Some(p) => Some(fs::read(p).map_err(|e| format!("read tinypar: {e}"))?),
        None => None,
    };

    let models = load_single_model(model_path, &vad_bytes, para_bytes.as_deref(), threads)?;
    let secondary_path = secondary_model_path
        .filter(|s| !s.is_empty() && Path::new(s).exists())
        .map(PathBuf::from);
    let secondary = match &secondary_path {
        Some(p) => Some(load_single_model(
            &p.to_string_lossy(),
            &vad_bytes,
            para_bytes.as_deref(),
            threads,
        )?),
        None => None,
    };

    let lid = if let Some(p) = lid_path.filter(|s| !s.is_empty() && Path::new(s).exists()) {
        let lid_bytes = fs::read(p).map_err(|e| format!("read tinylid: {e}"))?;
        let mut model = tinyasr::lid::Model::from_bytes(&lid_bytes)
            .map_err(|e| format!("load tinylid: {e}"))?;
        model
            .set_vad(&vad_bytes)
            .map_err(|e| format!("tinylid set_vad: {e}"))?;
        model.set_threads(threads.max(1));
        Some(model)
    } else {
        None
    };

    let load_ms = t0.elapsed().as_millis() as u64;
    Ok((
        LoadedState {
            models,
            secondary,
            lid,
            model_path: PathBuf::from(model_path),
            secondary_model_path: secondary_path,
        },
        load_ms,
    ))
}

fn create_session<'m>(
    models: &'m Models,
    lang: &str,
    beam: usize,
    low_cpu: bool,
    hotwords: &[String],
) -> Result<Session<'m>, String> {
    let origin = Instant::now();
    let clock = Box::new(move || origin.elapsed().as_secs_f64());
    let mut session = Session::new(
        models,
        lang,
        Options {
            clock: Some(clock),
            decode_rtf: 0.1,
            beam: beam.max(1),
            low_cpu,
        },
    )?;
    if !hotwords.is_empty() {
        let refs: Vec<&str> = hotwords.iter().map(String::as_str).collect();
        session.set_context_phrases(&refs, 0.0);
    }
    Ok(session)
}

fn decode_batch_segment(
    models: &Models,
    lang: &str,
    beam: usize,
    hotwords: &[String],
    pcm: &[f32],
) -> Result<(String, Vec<Word>), String> {
    let mut tx = Transcription::new(models, lang, beam.max(1))?;
    if !hotwords.is_empty() {
        let refs: Vec<&str> = hotwords.iter().map(String::as_str).collect();
        tx.set_context_phrases(&refs, 0.0);
    }
    tx.push(pcm);
    tx.finish();
    let mut words = Vec::new();
    for piece in tx {
        words.extend(piece);
    }
    let text = join_words(&words);
    Ok((text, words))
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
    BilingualBatch {
        state: &'m LoadedState,
        pcm: Vec<f32>,
        beam: usize,
        hotwords: Vec<String>,
    },
    BilingualStream {
        state: &'m LoadedState,
        session: Box<Session<'m>>,
        active_lang: String,
        committed_text: String,
        sentence_pcm: Vec<f32>,
        sentence_checked: bool,
        beam: usize,
        low_cpu: bool,
        hotwords: Vec<String>,
        samples: usize,
    },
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

fn handle_bilingual_stream_events(
    events: Vec<Event>,
    committed_text: &mut String,
    sentence_pcm: &mut Vec<f32>,
    sentence_checked: &mut bool,
    out: &mut impl Write,
) {
    for ev in events {
        match ev {
            Event::Commit(ws) => {
                if !ws.is_empty() {
                    append_text_segment(committed_text, &join_words(&ws));
                    sentence_pcm.clear();
                    *sentence_checked = false;
                    emit(
                        out,
                        &OutEvent::Commit {
                            text: committed_text.clone(),
                        },
                    );
                }
            }
            Event::Replace(ws) => {
                if !ws.is_empty() {
                    append_text_segment(committed_text, &join_words(&ws));
                    sentence_pcm.clear();
                    *sentence_checked = false;
                    emit(
                        out,
                        &OutEvent::Commit {
                            text: committed_text.clone(),
                        },
                    );
                }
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
            Command::Cancel | Command::Finish => {}
            Command::Load {
                model_path,
                secondary_model_path,
                vad_path,
                para_path,
                lid_path,
                threads,
            } => {
                let wanted_secondary = secondary_model_path
                    .as_deref()
                    .filter(|s| !s.is_empty() && Path::new(s).exists())
                    .map(PathBuf::from);
                let already_loaded = state.as_ref().is_some_and(|s| {
                    s.model_path == Path::new(&model_path)
                        && s.secondary_model_path == wanted_secondary
                });
                if already_loaded {
                    if let Some(s) = state.as_mut() {
                        s.set_threads(threads);
                        emit(
                            &mut out,
                            &OutEvent::Ready {
                                langs: s.all_langs(),
                                load_ms: 0,
                            },
                        );
                    }
                    continue;
                }
                // Drop previous models before loading new ones so RAM stays bounded.
                *state = None;
                match load_state(
                    &model_path,
                    secondary_model_path.as_deref(),
                    &vad_path,
                    para_path.as_deref(),
                    lid_path.as_deref(),
                    threads,
                ) {
                    Ok((loaded, load_ms)) => {
                        let langs = loaded.all_langs();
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
                s.set_threads(threads);
                let is_auto = lang.eq_ignore_ascii_case("auto");
                if is_auto && s.supports_bilingual() {
                    let initial_lang = "fr".to_string();
                    let models = s.model_for_lang(&initial_lang);
                    let session =
                        match create_session(models, &initial_lang, beam, low_cpu, &hotwords) {
                            Ok(sess) => sess,
                            Err(err) => {
                                emit_error(&mut out, err);
                                continue;
                            }
                        };
                    let mut active = ActiveMode::BilingualStream {
                        state: s,
                        session: Box::new(session),
                        active_lang: initial_lang,
                        committed_text: String::new(),
                        sentence_pcm: Vec::new(),
                        sentence_checked: false,
                        beam: beam.max(1),
                        low_cpu,
                        hotwords,
                        samples: 0,
                    };
                    if drive_active(&mut active, &mut reader, &mut out, &mut pcm_buf) {
                        return;
                    }
                    continue;
                }

                let resolved_lang = if is_auto {
                    s.models.langs().first().copied().unwrap_or("fr")
                } else {
                    lang.as_str()
                };
                let models = s.model_for_lang(resolved_lang);
                let session = match create_session(models, resolved_lang, beam, low_cpu, &hotwords)
                {
                    Ok(sess) => sess,
                    Err(err) => {
                        emit_error(&mut out, err);
                        continue;
                    }
                };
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
                s.set_threads(threads);
                let is_auto = lang.eq_ignore_ascii_case("auto");
                if is_auto && s.supports_bilingual() {
                    let mut active = ActiveMode::BilingualBatch {
                        state: s,
                        pcm: Vec::new(),
                        beam: beam.max(1),
                        hotwords,
                    };
                    if drive_active(&mut active, &mut reader, &mut out, &mut pcm_buf) {
                        return;
                    }
                    continue;
                }

                let resolved_lang = if is_auto {
                    s.models.langs().first().copied().unwrap_or("fr")
                } else {
                    lang.as_str()
                };
                let models = s.model_for_lang(resolved_lang);
                let mut tx = match Transcription::new(models, resolved_lang, beam.max(1)) {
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
                ActiveMode::BilingualBatch { pcm, .. } => {
                    pcm.extend_from_slice(pcm_buf);
                }
                ActiveMode::BilingualStream {
                    state,
                    session,
                    active_lang,
                    committed_text,
                    sentence_pcm,
                    sentence_checked,
                    beam,
                    low_cpu,
                    hotwords,
                    samples,
                } => {
                    *samples += pcm_buf.len();
                    if sentence_pcm.len() < STREAM_LID_MAX_BUF_SAMPLES {
                        let room = STREAM_LID_MAX_BUF_SAMPLES - sentence_pcm.len();
                        let take = room.min(pcm_buf.len());
                        sentence_pcm.extend_from_slice(&pcm_buf[..take]);
                    }

                    // Once we have ~1.35 s of the current sentence, check if the speaker
                    // switched language (FR <-> EN) and hot-swap the active session cleanly.
                    if !*sentence_checked
                        && sentence_pcm.len() >= STREAM_LID_TRIGGER_SAMPLES
                        && let Some(lid) = &state.lid
                    {
                        let speech_len = lid
                            .speech_ranges(sentence_pcm)
                            .map_or(0, |rs| rs.iter().map(|(a, b)| b - a).sum());
                        if speech_len >= SAMPLE_RATE {
                            *sentence_checked = true;
                            let (detected, prob) = detect_segment_lang(
                                lid,
                                sentence_pcm,
                                &["fr", "en"],
                                active_lang,
                                STREAM_SWITCH_CONFIDENCE,
                            );
                            if detected != *active_lang && prob >= STREAM_SWITCH_CONFIDENCE {
                                let next_models = state.model_for_lang(&detected);
                                if let Ok(mut next_session) = create_session(
                                    next_models,
                                    &detected,
                                    *beam,
                                    *low_cpu,
                                    hotwords,
                                ) {
                                    *active_lang = detected;
                                    let replay_evs = next_session.push(sentence_pcm);
                                    *session = Box::new(next_session);
                                    handle_bilingual_stream_events(
                                        replay_evs,
                                        committed_text,
                                        sentence_pcm,
                                        sentence_checked,
                                        out,
                                    );
                                    continue;
                                }
                            }
                        }
                    }

                    let evs = session.push(pcm_buf);
                    handle_bilingual_stream_events(
                        evs,
                        committed_text,
                        sentence_pcm,
                        sentence_checked,
                        out,
                    );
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
                        let duration_ms = (*samples as u64 * 1000) / SAMPLE_RATE as u64;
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
                        let duration_ms = (*samples as u64 * 1000) / SAMPLE_RATE as u64;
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
                    ActiveMode::BilingualBatch {
                        state,
                        pcm,
                        beam,
                        hotwords,
                    } => {
                        let mut final_text = String::new();
                        let mut final_words = Vec::new();
                        if let Some(lid) = &state.lid {
                            let raw_ranges = lid.speech_ranges(pcm).unwrap_or_default();
                            let segments = merge_speech_ranges(
                                &raw_ranges,
                                BATCH_MERGE_GAP_SAMPLES,
                                BATCH_MAX_SEG_SAMPLES,
                            );
                            let mut prev_lang = "fr".to_string();
                            for (s, e) in segments {
                                let seg_pcm = &pcm[s..e];
                                let (lang, _prob) = detect_segment_lang(
                                    lid,
                                    seg_pcm,
                                    &["fr", "en"],
                                    &prev_lang,
                                    BATCH_SWITCH_CONFIDENCE,
                                );
                                prev_lang.clone_from(&lang);
                                let models = state.model_for_lang(&lang);
                                if let Ok((seg_text, seg_words)) =
                                    decode_batch_segment(models, &lang, *beam, hotwords, seg_pcm)
                                {
                                    append_text_segment(&mut final_text, &seg_text);
                                    let offset_sec = s as f32 / SAMPLE_RATE as f32;
                                    final_words.extend(words_out_with_offset(&seg_words, offset_sec));
                                }
                            }
                        }
                        let finish_ms = t0.elapsed().as_millis() as u64;
                        let duration_ms = (pcm.len() as u64 * 1000) / SAMPLE_RATE as u64;
                        emit(
                            out,
                            &OutEvent::Final {
                                text: final_text,
                                words: final_words,
                                finish_ms,
                                duration_ms,
                            },
                        );
                    }
                    ActiveMode::BilingualStream {
                        state,
                        session,
                        active_lang,
                        committed_text,
                        sentence_pcm,
                        sentence_checked,
                        beam,
                        hotwords,
                        samples,
                        ..
                    } => {
                        // If a short trailing sentence was never checked yet, classify it
                        // before finalizing so a quick switch to EN/FR at the end isn't lost.
                        let mut swapped_final = false;
                        if !*sentence_checked
                            && sentence_pcm.len() >= SAMPLE_RATE / 2
                            && let Some(lid) = &state.lid
                        {
                            let (detected, prob) = detect_segment_lang(
                                lid,
                                sentence_pcm,
                                &["fr", "en"],
                                active_lang,
                                STREAM_SWITCH_CONFIDENCE,
                            );
                            if detected != *active_lang && prob >= STREAM_SWITCH_CONFIDENCE {
                                let models = state.model_for_lang(&detected);
                                if let Ok((seg_text, _)) = decode_batch_segment(
                                    models,
                                    &detected,
                                    *beam,
                                    hotwords,
                                    sentence_pcm,
                                ) {
                                    append_text_segment(committed_text, &seg_text);
                                    swapped_final = true;
                                }
                            }
                        }

                        if !swapped_final {
                            let evs = session.finish();
                            handle_bilingual_stream_events(
                                evs,
                                committed_text,
                                sentence_pcm,
                                sentence_checked,
                                out,
                            );
                        }

                        let finish_ms = t0.elapsed().as_millis() as u64;
                        let duration_ms = (*samples as u64 * 1000) / SAMPLE_RATE as u64;
                        emit(
                            out,
                            &OutEvent::Final {
                                text: committed_text.clone(),
                                words: Vec::new(),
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
        let shifted = words_out_with_offset(&words, 10.0);
        assert_eq!(shifted.len(), 3);
        assert_eq!(shifted[0].word, "Hello");
        assert!((shifted[2].start - 10.3).abs() < 1e-5);
        assert!((shifted[2].end - 10.6).abs() < 1e-5);
        assert!(shifted[1].join);
    }

    #[test]
    fn rejects_oversized_frame() {
        let mut buf = vec![MSG_TYPE_AUDIO];
        buf.extend_from_slice(&((MAX_FRAME_BYTES + 1) as u32).to_le_bytes());
        let mut cursor = Cursor::new(buf);
        assert!(read_frame(&mut cursor).is_err());
    }

    #[test]
    fn merges_short_pauses_and_splits_long_pauses() {
        let ranges = vec![
            (0, 16_000),      // 0..1s
            (19_000, 40_000), // gap 3000 (< 7200) -> merge
            (55_000, 80_000), // gap 15000 (> 7200) -> split!
        ];
        let merged = merge_speech_ranges(&ranges, BATCH_MERGE_GAP_SAMPLES, BATCH_MAX_SEG_SAMPLES);
        assert_eq!(merged, vec![(0, 40_000), (55_000, 80_000)]);
    }

    #[test]
    fn appends_segments_without_extra_spaces() {
        let mut acc = String::new();
        append_text_segment(&mut acc, "Bonjour le monde.");
        append_text_segment(&mut acc, "   ");
        append_text_segment(&mut acc, "Now speaking English.");
        assert_eq!(acc, "Bonjour le monde. Now speaking English.");
    }
}
