//! Bounded, in-memory session diagnostics. No files or network uploads.
use log::{Level, Log, Metadata, Record};
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub const MAX_ENTRIES: usize = 500;
const MAX_MESSAGE_CHARS: usize = 2000;

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub id: u64,
    pub timestamp: String,
    pub level: String,
    pub target: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub generation: u64,
    pub last_id: u64,
    pub dropped: u64,
    pub reset: bool,
    pub context: Vec<String>,
    pub entries: Vec<Entry>,
}

#[derive(Default)]
struct State {
    generation: u64,
    next_id: u64,
    dropped: u64,
    context: Vec<String>,
    entries: VecDeque<Entry>,
}

#[derive(Default)]
pub struct SessionLog(Mutex<State>);

impl SessionLog {
    pub fn set_context(&self, context: Vec<String>) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.context = context;
        state.generation += 1;
    }

    pub fn push(&self, level: &str, target: &str, message: &str) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.next_id += 1;
        let id = state.next_id;
        if state.entries.len() == MAX_ENTRIES {
            state.entries.pop_front();
            state.dropped += 1;
        }
        let message = message.replace('\r', "\\r").replace('\n', "\\n");
        let message: String = message.chars().take(MAX_MESSAGE_CHARS).collect();
        state.entries.push_back(Entry {
            id,
            timestamp: OffsetDateTime::now_utc()
                .format(&Rfc3339)
                .unwrap_or_else(|_| "unknown".into()),
            level: level.into(),
            target: target.chars().take(120).collect(),
            message,
        });
    }

    pub fn snapshot(&self, after_id: u64, generation: Option<u64>) -> Snapshot {
        let state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let first_id = state
            .entries
            .front()
            .map_or(state.next_id + 1, |entry| entry.id);
        let reset = generation != Some(state.generation)
            || after_id > state.next_id
            || after_id.saturating_add(1) < first_id;
        Snapshot {
            generation: state.generation,
            last_id: state.next_id,
            dropped: state.dropped,
            reset,
            context: state.context.clone(),
            entries: state
                .entries
                .iter()
                .filter(|entry| reset || entry.id > after_id)
                .cloned()
                .collect(),
        }
    }

    pub fn clear(&self) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.entries.clear();
        state.dropped = 0;
        state.generation += 1;
    }

    pub fn text(&self) -> String {
        let snapshot = self.snapshot(0, None);
        let mut lines = snapshot.context;
        lines.push(String::new());
        if snapshot.dropped > 0 {
            lines.push(format!("{} older entries omitted", snapshot.dropped));
        }
        lines.extend(snapshot.entries.iter().map(|entry| {
            format!(
                "[{}] {} {}: {}",
                entry.timestamp, entry.level, entry.target, entry.message
            )
        }));
        lines.join("\n")
    }
}

/// Do not enable HTTP/image/clipboard library logging: those can contain URLs
/// and private payloads. mDNS debug logs contain local network/service metadata.
pub struct SessionLogger(pub Arc<SessionLog>);
impl Log for SessionLogger {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        let target = metadata.target();
        metadata.level() <= Level::Debug
            && (target == "broqr_desktop"
                || target.starts_with("broqr_desktop::")
                || target == "broqr_discovery"
                || target.starts_with("broqr_discovery::")
                || target == "broqr_core::network"
                || target.starts_with("mdns_sd"))
    }
    fn log(&self, record: &Record<'_>) {
        if self.enabled(record.metadata()) {
            self.0.push(
                &record.level().to_string(),
                record.target(),
                &record.args().to_string(),
            );
        }
    }
    fn flush(&self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_history_preserves_order_and_reports_eviction() {
        let logs = SessionLog::default();
        for i in 0..MAX_ENTRIES + 3 {
            logs.push("INFO", "test", &i.to_string());
        }
        let snapshot = logs.snapshot(0, None);
        assert!(snapshot.reset);
        assert_eq!(snapshot.entries.len(), MAX_ENTRIES);
        assert_eq!(snapshot.dropped, 3);
        assert_eq!(snapshot.entries[0].id, 4);
        assert_eq!(
            snapshot.entries.last().unwrap().id,
            (MAX_ENTRIES + 3) as u64
        );
    }

    #[test]
    fn incremental_reads_and_clear_have_no_stale_entries() {
        let logs = SessionLog::default();
        logs.set_context(vec!["BroQR test".into()]);
        logs.push("INFO", "test", "one");
        let first = logs.snapshot(0, None);
        logs.push("WARN", "test", "two");
        let delta = logs.snapshot(first.last_id, Some(first.generation));
        assert!(!delta.reset);
        assert_eq!(delta.entries.len(), 1);
        assert_eq!(delta.entries[0].message, "two");
        logs.clear();
        let cleared = logs.snapshot(delta.last_id, Some(delta.generation));
        assert!(cleared.reset);
        assert!(cleared.entries.is_empty());
        assert_eq!(cleared.context, vec!["BroQR test"]);
        logs.push("INFO", "test", "three");
        assert_eq!(
            logs.snapshot(cleared.last_id, Some(cleared.generation))
                .entries[0]
                .message,
            "three"
        );
    }

    #[test]
    fn excludes_http_and_image_logging_and_trace_packets() {
        let logs = Arc::new(SessionLog::default());
        let logger = SessionLogger(logs.clone());
        for target in ["reqwest", "hyper", "broqr_input", "image", "arboard"] {
            let record = Record::builder()
                .target(target)
                .level(Level::Debug)
                .args(format_args!("https://example.test/private?token=SECRET"))
                .build();
            logger.log(&record);
        }
        logger.log(
            &Record::builder()
                .target("mdns_sd")
                .level(Level::Trace)
                .args(format_args!("packet bytes"))
                .build(),
        );
        assert!(logs.snapshot(0, None).entries.is_empty());
        logger.log(
            &Record::builder()
                .target("broqr_core::network")
                .level(Level::Warn)
                .args(format_args!("TCP failed: PermissionDenied, os error 13"))
                .build(),
        );
        assert!(logs.text().contains("PermissionDenied"));
        assert!(!logs.text().contains("SECRET"));
    }

    #[test]
    fn timestamps_messages_and_copy_text_are_bounded_and_plain() {
        let logs = SessionLog::default();
        logs.push("DEBUG", "network", "line 1\nline 2");
        logs.push("DEBUG", "network", &"x".repeat(5000));
        let snapshot = logs.snapshot(0, None);
        assert!(snapshot.entries[0].timestamp.ends_with('Z'));
        assert_eq!(snapshot.entries[0].message, "line 1\\nline 2");
        assert_eq!(
            snapshot.entries[1].message.chars().count(),
            MAX_MESSAGE_CHARS
        );
    }
}
