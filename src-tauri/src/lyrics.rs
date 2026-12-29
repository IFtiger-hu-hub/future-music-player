use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};

pub const MAX_TTML_BYTES: usize = 512 * 1024;
pub const MAX_TTML_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricWord {
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricLine {
    pub time_ms: u64,
    pub end_ms: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub romanization: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translation: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<LyricWord>,
}

fn has_han(s: &str) -> bool {
    s.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
}

fn parse_ms_pair(raw: &str) -> Option<(u64, u64)> {
    let mut parts = raw.split(',');
    let first = parts.next()?.trim().parse::<f64>().ok()?;
    let second = parts.next()?.trim().parse::<f64>().ok()?;
    if parts.next().is_some()
        || !first.is_finite()
        || !second.is_finite()
        || first < 0.0
        || second < 0.0
        || first > (u64::MAX as f64 / 2.0)
        || second > (u64::MAX as f64 / 2.0)
    {
        return None;
    }
    Some((first.round() as u64, second.round() as u64))
}

fn parse_yrc_triplet(raw: &str) -> Option<(u64, u64)> {
    let mut parts = raw.split(',');
    let first = parts.next()?.trim().parse::<u64>().ok()?;
    let second = parts.next()?.trim().parse::<u64>().ok()?;
    // YRC has 3rd field (flag), optional in malformed lines, no 4th field
    let _flag = parts.next();
    if parts.next().is_some() {
        return None;
    }
    Some((first, second))
}

fn strip_word_markers(text: &str) -> String {
    let mut out = String::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some(rel_end) = text[i..].find('>') {
                let inside = &text[i + 1..i + rel_end];
                if parse_ms_pair(inside).is_some() {
                    i += rel_end + 1;
                    continue;
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses Huawei Music's `.hmrc` word-by-word lyric format:
/// `[lineStart,lineDuration]<wordOffset,wordDuration>text<offset,duration>text ^romanization`
/// Also preserves plain lines lacking `<offset,duration>` tags and literal `<` characters.
pub fn parse_hmrc(raw: &str) -> Vec<LyricLine> {
    let mut out: Vec<LyricLine> = Vec::new();
    for raw_line in raw.replace("\r\n", "\n").lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("[ti:")
            || line.starts_with("[ar:")
            || line.starts_with("[al:")
            || line.starts_with("[by:")
            || line.starts_with("[offset:")
            || !line.starts_with('[')
        {
            continue;
        }
        let Some(close_bracket) = line.find(']') else {
            continue;
        };
        let Some((line_start, line_dur)) = parse_ms_pair(&line[1..close_bracket]) else {
            continue;
        };
        let mut rest = &line[close_bracket + 1..];

        let mut romanization: Option<String> = None;
        let mut translation: Option<String> = None;

        if let Some(caret) = rest.find('^') {
            let tail = strip_word_markers(rest[caret + 1..].trim());
            rest = &rest[..caret];
            let body_plain = strip_word_markers(rest);
            if !tail.is_empty() {
                if has_han(&tail) && !has_han(&body_plain) {
                    translation = Some(tail);
                } else {
                    romanization = Some(tail);
                }
            }
        }

        let mut words: Vec<LyricWord> = Vec::new();
        let mut full_text = String::new();
        let mut pos = 0usize;
        let bytes = rest.as_bytes();

        // Collect all valid `<offset,dur>` tag byte spans
        let mut tags: Vec<(usize, usize, u64, u64)> = Vec::new();
        while pos < bytes.len() {
            if bytes[pos] == b'<' {
                if let Some(rel_close) = rest[pos..].find('>') {
                    let inside = &rest[pos + 1..pos + rel_close];
                    if let Some((offset_ms, dur_ms)) = parse_ms_pair(inside) {
                        tags.push((pos, pos + rel_close + 1, offset_ms, dur_ms));
                        pos += rel_close + 1;
                        continue;
                    }
                }
            }
            let ch_len = rest[pos..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
            pos += ch_len;
        }

        if tags.is_empty() {
            let plain = rest.trim().to_string();
            if !plain.is_empty() {
                out.push(LyricLine {
                    time_ms: line_start,
                    end_ms: line_start.saturating_add(line_dur.max(500)),
                    text: plain,
                    romanization,
                    translation,
                    words: Vec::new(),
                });
            }
            continue;
        }

        // Preserve any prefix text before the first tag
        if tags[0].0 > 0 {
            let prefix = &rest[..tags[0].0];
            if !prefix.is_empty() {
                full_text.push_str(prefix);
                words.push(LyricWord {
                    text: prefix.to_string(),
                    start_ms: line_start,
                    end_ms: line_start.saturating_add(tags[0].2.max(15)),
                });
            }
        }

        for idx in 0..tags.len() {
            let (_, tag_end, offset_ms, dur_ms) = tags[idx];
            let chunk_end = if idx + 1 < tags.len() {
                tags[idx + 1].0
            } else {
                rest.len()
            };
            let chunk = &rest[tag_end..chunk_end];
            if chunk.is_empty() {
                continue;
            }
            let start_ms = line_start.saturating_add(offset_ms);
            let end_ms = start_ms.saturating_add(dur_ms.max(15));
            words.push(LyricWord {
                text: chunk.to_string(),
                start_ms,
                end_ms,
            });
            full_text.push_str(chunk);
        }

        for i in 0..words.len().saturating_sub(1) {
            let next_start = words[i + 1].start_ms;
            if words[i].end_ms > next_start {
                words[i].end_ms = next_start.max(words[i].start_ms.saturating_add(10));
            }
        }

        let body = full_text.trim().to_string();
        if body.is_empty() {
            continue;
        }

        out.push(LyricLine {
            time_ms: line_start,
            end_ms: line_start.saturating_add(line_dur.max(500)),
            text: body,
            romanization,
            translation,
            words,
        });
    }

    out.sort_by_key(|l| l.time_ms);
    for i in 0..out.len().saturating_sub(1) {
        if out[i].end_ms > out[i + 1].time_ms && out[i + 1].time_ms > out[i].time_ms {
            out[i].end_ms = out[i + 1].time_ms;
        }
    }
    out
}

/// Parses TTML time expressions (`"12.5s"`, `"400ms"`, `"01:02.300"`, `"00:01:02.5"`) into milliseconds.
pub fn parse_ttml_time_ms(expr: &str) -> Result<u64, String> {
    let s = expr.trim();
    if s.is_empty() {
        return Err("empty time expression".into());
    }
    if let Some(ms_str) = s.strip_suffix("ms") {
        let v: f64 = ms_str.trim().parse().map_err(|_| "invalid ms")?;
        if v < 0.0 || !v.is_finite() {
            return Err("negative or non-finite ms".into());
        }
        return Ok(v.round() as u64);
    }
    if let Some(sec_str) = s.strip_suffix('s') {
        let v: f64 = sec_str.trim().parse().map_err(|_| "invalid seconds")?;
        if v < 0.0 || !v.is_finite() {
            return Err("negative or non-finite seconds".into());
        }
        return Ok((v * 1000.0).round() as u64);
    }
    let parts: Vec<&str> = s.split(':').collect();
    match parts.len() {
        1 => {
            let sec: f64 = parts[0].parse().map_err(|_| "invalid seconds")?;
            if sec < 0.0 || !sec.is_finite() {
                return Err("negative seconds".into());
            }
            Ok((sec * 1000.0).round() as u64)
        }
        2 => {
            let mins: u64 = parts[0].parse().map_err(|_| "invalid minutes")?;
            let sec: f64 = parts[1].parse().map_err(|_| "invalid seconds")?;
            if sec < 0.0 || sec >= 60.0 || !sec.is_finite() {
                return Err("out-of-range seconds".into());
            }
            Ok(mins
                .saturating_mul(60_000)
                .saturating_add((sec * 1000.0).round() as u64))
        }
        3 => {
            let hours: u64 = parts[0].parse().map_err(|_| "invalid hours")?;
            let mins: u64 = parts[1].parse().map_err(|_| "invalid minutes")?;
            let sec: f64 = parts[2].parse().map_err(|_| "invalid seconds")?;
            if mins >= 60 || sec < 0.0 || sec >= 60.0 || !sec.is_finite() {
                return Err("out-of-range clock time".into());
            }
            Ok(hours
                .saturating_mul(3_600_000)
                .saturating_add(mins.saturating_mul(60_000))
                .saturating_add((sec * 1000.0).round() as u64))
        }
        _ => Err("unsupported time expression".into()),
    }
}

/// Parses LRC `[mm:ss.xx]`, `[mm:ss.xxx]`, or `[mm:ss:xx]` timestamps into milliseconds.
fn parse_lrc_timestamp_ms(stamp: &str) -> Option<u64> {
    let s = stamp.trim();
    let (mins_str, rest) = s.split_once(':')?;
    let mins: u64 = mins_str.trim().parse().ok()?;
    let (sec_str, frac_str) = if let Some((a, b)) = rest.split_once('.') {
        (a, Some(b))
    } else if let Some((a, b)) = rest.split_once(':') {
        (a, Some(b))
    } else {
        (rest, None)
    };
    let secs: u64 = sec_str.trim().parse().ok()?;
    if secs >= 60 {
        return None;
    }
    let frac_ms: u64 = if let Some(f) = frac_str {
        let digits: String = f.trim().chars().take(3).collect();
        if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let val: u64 = digits.parse().ok()?;
        match digits.len() {
            1 => val * 100,
            2 => val * 10,
            _ => val,
        }
    } else {
        0
    };
    Some(
        mins.saturating_mul(60_000)
            .saturating_add(secs.saturating_mul(1000))
            .saturating_add(frac_ms),
    )
}

#[derive(Debug, Clone)]
enum SpanKind {
    Plain,
    Translation,
    Roman,
    Word(u64, u64, String),
}

fn collapse_xml_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.chars() {
        if ch == '\n' || ch == '\r' || ch == '\t' || ch == ' ' {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

/// Parses Apple-style TTML lyrics with relative container timing, nested word/role spans,
/// `ttm:role="x-translation"` / `ttm:role="x-roman"`, and rejects `timeContainer="seq"`.
pub fn parse_ttml(raw: &str) -> Result<Vec<LyricLine>, String> {
    if raw.len() > MAX_TTML_BYTES {
        return Err("TTML document exceeds 512 KiB limit".into());
    }

    let mut reader = Reader::from_str(raw);
    reader.config_mut().trim_text(false);

    let mut depth = 0usize;
    let mut lines = Vec::new();
    let mut div_begin_stack: Vec<u64> = Vec::new();
    let mut in_p = false;
    let mut p_begin_ms = 0u64;
    let mut p_end_ms = 0u64;
    let mut current_words: Vec<LyricWord> = Vec::new();
    let mut current_plain = String::new();
    let mut current_trans = String::new();
    let mut current_roman = String::new();
    let mut span_stack: Vec<SpanKind> = Vec::new();

    let push_text_to_ctx = |text: &str,
                            span_stack: &mut Vec<SpanKind>,
                            current_plain: &mut String,
                            current_trans: &mut String,
                            current_roman: &mut String| {
        let role_target = span_stack.iter().rev().find_map(|s| match s {
            SpanKind::Translation => Some(1),
            SpanKind::Roman => Some(2),
            _ => None,
        });
        if role_target == Some(1) {
            current_trans.push_str(text);
            return;
        }
        if role_target == Some(2) {
            current_roman.push_str(text);
            return;
        }
        if let Some(SpanKind::Word(_, _, ref mut w_buf)) = span_stack.last_mut() {
            w_buf.push_str(text);
        } else {
            current_plain.push_str(text);
        }
    };

    loop {
        match reader.read_event() {
            Ok(Event::Empty(e)) => {
                for attr in e.attributes().flatten() {
                    let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
                    let v = String::from_utf8_lossy(&attr.value).to_lowercase();
                    if k.ends_with("timecontainer") && v == "seq" {
                        return Err("TTML timeContainer=seq is not supported".into());
                    }
                }
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                if tag == "br" && in_p {
                    push_text_to_ctx(
                        " ",
                        &mut span_stack,
                        &mut current_plain,
                        &mut current_trans,
                        &mut current_roman,
                    );
                }
            }
            Ok(Event::Start(e)) => {
                depth += 1;
                if depth > MAX_TTML_DEPTH {
                    return Err("TTML depth exceeds 32 limit".into());
                }
                for attr in e.attributes().flatten() {
                    let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
                    let v = String::from_utf8_lossy(&attr.value).to_lowercase();
                    if k.ends_with("timecontainer") && v == "seq" {
                        return Err("TTML timeContainer=seq is not supported".into());
                    }
                }

                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                if tag == "div" {
                    let mut div_offset = div_begin_stack.last().copied().unwrap_or(0);
                    for attr in e.attributes().flatten() {
                        let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
                        if k == "begin" {
                            let v = String::from_utf8_lossy(&attr.value);
                            if let Ok(b) = parse_ttml_time_ms(&v) {
                                div_offset = div_offset.saturating_add(b);
                            }
                        }
                    }
                    div_begin_stack.push(div_offset);
                } else if tag == "p" {
                    in_p = true;
                    let container_offset = div_begin_stack.last().copied().unwrap_or(0);
                    p_begin_ms = 0;
                    current_words.clear();
                    current_plain.clear();
                    current_trans.clear();
                    current_roman.clear();
                    span_stack.clear();

                    let mut dur_opt = None;
                    let mut end_opt = None;
                    for attr in e.attributes().flatten() {
                        let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
                        let v = String::from_utf8_lossy(&attr.value);
                        if k == "begin" {
                            p_begin_ms = container_offset.saturating_add(parse_ttml_time_ms(&v)?);
                        } else if k == "dur" {
                            dur_opt = Some(parse_ttml_time_ms(&v)?);
                        } else if k == "end" {
                            end_opt = Some(container_offset.saturating_add(parse_ttml_time_ms(&v)?));
                        }
                    }
                    p_end_ms = match (dur_opt, end_opt) {
                        (Some(d), Some(end)) => p_begin_ms.saturating_add(d).min(end),
                        (Some(d), None) => p_begin_ms.saturating_add(d),
                        (None, Some(end)) => end,
                        (None, None) => p_begin_ms.saturating_add(4000),
                    };
                } else if tag == "span" && in_p {
                    let mut role = String::new();
                    let mut s_begin = None;
                    let mut s_dur = None;
                    let mut s_end = None;
                    for attr in e.attributes().flatten() {
                        let k = String::from_utf8_lossy(attr.key.as_ref()).to_lowercase();
                        let v = String::from_utf8_lossy(&attr.value);
                        if k.ends_with("role") {
                            role = v.to_lowercase();
                        } else if k == "begin" {
                            s_begin = Some(parse_ttml_time_ms(&v)?);
                        } else if k == "dur" {
                            s_dur = Some(parse_ttml_time_ms(&v)?);
                        } else if k == "end" {
                            s_end = Some(parse_ttml_time_ms(&v)?);
                        }
                    }

                    if role.contains("translation") {
                        span_stack.push(SpanKind::Translation);
                    } else if role.contains("roman") || role.contains("pronunciation") {
                        span_stack.push(SpanKind::Roman);
                    } else if let Some(b) = s_begin {
                        let p_dur = p_end_ms.saturating_sub(p_begin_ms);
                        let abs_start = if b < p_begin_ms || (b <= p_dur && p_begin_ms.saturating_add(b) <= p_end_ms) {
                            p_begin_ms.saturating_add(b)
                        } else {
                            b
                        };
                        let abs_end = if let Some(d) = s_dur {
                            abs_start.saturating_add(d).min(p_end_ms)
                        } else if let Some(e_ms) = s_end {
                            let cand = if e_ms <= p_end_ms && e_ms >= abs_start {
                                e_ms
                            } else {
                                p_begin_ms.saturating_add(e_ms)
                            };
                            cand.min(p_end_ms)
                        } else {
                            abs_start.saturating_add(400).min(p_end_ms)
                        };
                        span_stack.push(SpanKind::Word(abs_start, abs_end, String::new()));
                    } else {
                        span_stack.push(SpanKind::Plain);
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if !in_p {
                    continue;
                }
                let raw_t = t.unescape().map_err(|e| e.to_string())?.to_string();
                let text = if span_stack.is_empty() && raw_t.trim().is_empty() {
                    if raw_t.contains('\n') {
                        String::new()
                    } else {
                        raw_t
                    }
                } else if raw_t.contains('\n') || raw_t.contains('\t') {
                    collapse_xml_whitespace(&raw_t)
                } else {
                    raw_t
                };
                if !text.is_empty() {
                    push_text_to_ctx(
                        &text,
                        &mut span_stack,
                        &mut current_plain,
                        &mut current_trans,
                        &mut current_roman,
                    );
                }
            }
            Ok(Event::CData(c)) => {
                if !in_p {
                    continue;
                }
                let text = String::from_utf8_lossy(c.as_ref()).to_string();
                if !text.is_empty() {
                    push_text_to_ctx(
                        &text,
                        &mut span_stack,
                        &mut current_plain,
                        &mut current_trans,
                        &mut current_roman,
                    );
                }
            }
            Ok(Event::End(e)) => {
                depth = depth.saturating_sub(1);
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                if tag == "div" {
                    div_begin_stack.pop();
                } else if tag == "span" && in_p {
                    if let Some(SpanKind::Word(w_start, w_end, w_text)) = span_stack.pop() {
                        let trimmed = w_text.trim();
                        if !trimmed.is_empty() {
                            if !current_plain.is_empty()
                                && !current_plain.ends_with(' ')
                                && !w_text.starts_with(' ')
                                && trimmed.is_ascii()
                            {
                                current_plain.push(' ');
                            }
                            current_plain.push_str(&w_text);
                            current_words.push(LyricWord {
                                text: trimmed.to_string(),
                                start_ms: w_start,
                                end_ms: w_end.max(w_start.saturating_add(50)),
                            });
                        }
                    }
                } else if tag == "p" && in_p {
                    in_p = false;
                    let body = collapse_xml_whitespace(current_plain.trim());
                    let body = body.trim().to_string();
                    if !body.is_empty() {
                        let roman = collapse_xml_whitespace(current_roman.trim());
                        let trans = collapse_xml_whitespace(current_trans.trim());
                        lines.push(LyricLine {
                            time_ms: p_begin_ms,
                            end_ms: p_end_ms.max(p_begin_ms.saturating_add(500)),
                            text: body,
                            romanization: if roman.trim().is_empty() {
                                None
                            } else {
                                Some(roman.trim().to_string())
                            },
                            translation: if trans.trim().is_empty() {
                                None
                            } else {
                                Some(trans.trim().to_string())
                            },
                            words: current_words.clone(),
                        });
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML parse error: {e}")),
            _ => {}
        }
    }

    if lines.is_empty() {
        return Err("malformed or empty TTML".into());
    }
    Ok(lines)
}

/// Parses standard `[mm:ss.xx]` / `[mm:ss:xx]` lyric LRC lines, including `[offset:]`,
/// inline `^` subtitles, and trilingual duplicate-timestamp lines.
pub fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let normalized = raw.replace("\r\n", "\n");
    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if let Some(rest) = trimmed.strip_prefix("[offset:") {
            if let Some(end) = rest.find(']') {
                if let Ok(val) = rest[..end].trim().parse::<i64>() {
                    offset_ms = val;
                }
            }
        }
    }

    let mut temp = Vec::new();
    for raw_line in normalized.lines() {
        let mut cursor = raw_line.trim();
        if !cursor.starts_with('[') {
            continue;
        }
        let mut stamps = Vec::new();
        while cursor.starts_with('[') {
            let Some(close) = cursor.find(']') else {
                break;
            };
            let stamp = &cursor[1..close];
            if let Some(base_ms) = parse_lrc_timestamp_ms(stamp) {
                let adjusted = if offset_ms >= 0 {
                    base_ms.saturating_add(offset_ms as u64)
                } else {
                    base_ms.saturating_sub(offset_ms.unsigned_abs())
                };
                stamps.push(adjusted);
                cursor = cursor[close + 1..].trim();
            } else {
                break;
            }
        }
        if stamps.is_empty() {
            continue;
        }
        let mut text_part = cursor;
        let mut romanization: Option<String> = None;
        let mut translation: Option<String> = None;
        if let Some(caret) = text_part.find('^') {
            let tail = strip_word_markers(text_part[caret + 1..].trim());
            text_part = text_part[..caret].trim();
            if !tail.is_empty() {
                if has_han(&tail) && !has_han(text_part) {
                    translation = Some(tail);
                } else {
                    romanization = Some(tail);
                }
            }
        }
        let text = text_part.trim();
        for time_ms in stamps {
            temp.push(LyricLine {
                time_ms,
                end_ms: time_ms.saturating_add(5000),
                text: text.to_string(),
                romanization: romanization.clone(),
                translation: translation.clone(),
                words: Vec::new(),
            });
        }
    }

    temp.sort_by_key(|l| l.time_ms);

    let mut out: Vec<LyricLine> = Vec::new();
    for item in temp {
        if item.text.is_empty() {
            // Preserve instrumental break clear marker only if preceded by a non-empty lyric
            if out.last().map(|l| !l.text.is_empty()).unwrap_or(false) {
                out.push(item);
            }
            continue;
        }
        if let Some(prev) = out.last_mut() {
            let is_credits = item.text.to_lowercase().contains("written by")
                || item.text.contains("作词")
                || item.text.contains("作曲")
                || item.text.contains("编曲");
            if prev.time_ms.abs_diff(item.time_ms) <= 80
                && !prev.text.is_empty()
                && prev.text != item.text
                && !is_credits
            {
                if prev.translation.is_none() {
                    prev.translation = Some(item.text);
                } else if prev.romanization.is_none() {
                    prev.romanization = Some(item.text);
                }
                if prev.romanization.is_none() && item.romanization.is_some() {
                    prev.romanization = item.romanization;
                }
                continue;
            }
        }
        out.push(item);
    }

    for i in 0..out.len().saturating_sub(1) {
        if out[i + 1].time_ms > out[i].time_ms {
            out[i].end_ms = out[i + 1].time_ms;
        }
    }
    out
}

fn normalize_for_match(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 1-to-1 O(N + M) sorted two-pointer matching between base lyric lines and secondary LRC lines.
fn assign_nearest_1to1(base_times: &[u64], cand_times: &[u64], max_diff_ms: u64) -> Vec<Option<usize>> {
    let mut result = vec![None; base_times.len()];
    let mut j = 0usize;
    for (i, &bt) in base_times.iter().enumerate() {
        while j + 1 < cand_times.len()
            && cand_times[j + 1].abs_diff(bt) <= cand_times[j].abs_diff(bt)
            && cand_times[j] < bt
        {
            j += 1;
        }
        if j < cand_times.len() {
            let diff = cand_times[j].abs_diff(bt);
            // Also check if the next base line is significantly closer to cand_times[j]
            let next_base_closer = i + 1 < base_times.len()
                && cand_times[j].abs_diff(base_times[i + 1]) < diff;
            if diff <= max_diff_ms && !next_base_closer {
                result[i] = Some(j);
                j += 1;
            }
        }
    }
    result
}

/// Merges translations/romanizations from a plain LRC track into word-by-word HMRC lines.
pub fn merge_lyric_subtitles(
    mut hmrc_lines: Vec<LyricLine>,
    lrc_lines: &[LyricLine],
) -> Vec<LyricLine> {
    if hmrc_lines.is_empty() || lrc_lines.is_empty() {
        return hmrc_lines;
    }
    let base_times: Vec<u64> = hmrc_lines.iter().map(|l| l.time_ms).collect();
    let cand_times: Vec<u64> = lrc_lines.iter().map(|l| l.time_ms).collect();
    let matches = assign_nearest_1to1(&base_times, &cand_times, 1200);

    for (i, line) in hmrc_lines.iter_mut().enumerate() {
        if line.translation.is_some() && line.romanization.is_some() {
            continue;
        }
        let Some(cand_idx) = matches[i] else {
            continue;
        };
        let cand = &lrc_lines[cand_idx];
        let norm_line = normalize_for_match(&line.text);
        if line.translation.is_none() {
            if let Some(ref trans) = cand.translation {
                line.translation = Some(trans.clone());
            } else {
                let norm_cand = normalize_for_match(&cand.text);
                if !norm_cand.is_empty() && norm_cand != norm_line {
                    line.translation = Some(cand.text.clone());
                }
            }
        }
        if line.romanization.is_none() && cand.romanization.is_some() {
            line.romanization = cand.romanization.clone();
        }
    }
    hmrc_lines
}

/// Parses NetEase Cloud Music's `.yrc` word-by-word lyric format:
/// `[lineStartMs,lineDurMs](wordStartMs,wordDurMs,0)word(wordStartMs,wordDurMs,0)word`
/// Preserves literal parentheses such as `(oh)` inside lyric text.
pub fn parse_netease_yrc(raw: &str) -> Vec<LyricLine> {
    let mut out = Vec::new();
    for raw_line in raw.replace("\r\n", "\n").lines() {
        let line = raw_line.trim();
        if !line.starts_with('[') {
            continue;
        }
        let Some(close_bracket) = line.find(']') else {
            continue;
        };
        let Some((line_start, line_dur)) = parse_ms_pair(&line[1..close_bracket]) else {
            continue;
        };
        let rest = &line[close_bracket + 1..];
        let mut tags: Vec<(usize, usize, u64, u64)> = Vec::new();
        let bytes = rest.as_bytes();
        let mut pos = 0usize;

        while pos < bytes.len() {
            if bytes[pos] == b'(' {
                if let Some(rel_close) = rest[pos..].find(')') {
                    let inside = &rest[pos + 1..pos + rel_close];
                    if let Some((w_start, w_dur)) = parse_yrc_triplet(inside) {
                        tags.push((pos, pos + rel_close + 1, w_start, w_dur));
                        pos += rel_close + 1;
                        continue;
                    }
                }
            }
            let ch_len = rest[pos..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
            pos += ch_len;
        }

        let mut words: Vec<LyricWord> = Vec::new();
        let mut full_text = String::new();
        for idx in 0..tags.len() {
            let (_, tag_end, w_start, w_dur) = tags[idx];
            let chunk_end = if idx + 1 < tags.len() {
                tags[idx + 1].0
            } else {
                rest.len()
            };
            let chunk = &rest[tag_end..chunk_end];
            if chunk.is_empty() {
                continue;
            }
            words.push(LyricWord {
                text: chunk.to_string(),
                start_ms: w_start,
                end_ms: w_start.saturating_add(w_dur.max(15)),
            });
            full_text.push_str(chunk);
        }

        for i in 0..words.len().saturating_sub(1) {
            let next_start = words[i + 1].start_ms;
            if words[i].end_ms > next_start {
                words[i].end_ms = next_start.max(words[i].start_ms.saturating_add(10));
            }
        }

        let body = full_text.trim().to_string();
        if body.is_empty() {
            continue;
        }
        out.push(LyricLine {
            time_ms: line_start,
            end_ms: line_start.saturating_add(line_dur.max(500)),
            text: body,
            romanization: None,
            translation: None,
            words,
        });
    }
    out.sort_by_key(|l| l.time_ms);
    for i in 0..out.len().saturating_sub(1) {
        if out[i].end_ms > out[i + 1].time_ms && out[i + 1].time_ms > out[i].time_ms {
            out[i].end_ms = out[i + 1].time_ms;
        }
    }
    out
}

/// Merges timestamped romanization LRC lines (`romalrc`) into existing lyric lines.
pub fn merge_lyric_romanizations(
    mut base_lines: Vec<LyricLine>,
    roma_lines: &[LyricLine],
) -> Vec<LyricLine> {
    if base_lines.is_empty() || roma_lines.is_empty() {
        return base_lines;
    }
    let non_empty_roma: Vec<&LyricLine> = roma_lines
        .iter()
        .filter(|r| !r.text.trim().is_empty())
        .collect();
    if non_empty_roma.is_empty() {
        return base_lines;
    }
    let base_times: Vec<u64> = base_lines.iter().map(|l| l.time_ms).collect();
    let cand_times: Vec<u64> = non_empty_roma.iter().map(|l| l.time_ms).collect();
    let matches = assign_nearest_1to1(&base_times, &cand_times, 1200);

    for (i, line) in base_lines.iter_mut().enumerate() {
        if line.romanization.is_some() {
            continue;
        }
        if let Some(cand_idx) = matches[i] {
            line.romanization = Some(non_empty_roma[cand_idx].text.trim().to_string());
        }
    }
    base_lines
}
