//! Mashup voice evidence is stored separately from musical track analyses.
use super::{Fingerprint, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use std::{path::Path, time::Duration};

pub struct VoiceStore(Connection);

pub struct EventKey<'a> {
    pub scope: &'a str,
    pub file: &'a Fingerprint,
    pub source: &'a str,
    pub evidence: &'a str,
    pub version: u32,
    pub quality: &'a str,
}

pub struct VoiceKey<'a> {
    pub scope: &'a str,
    pub file: &'a Fingerprint,
    pub revision: u32,
    pub engine: &'a str,
    pub model: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub struct VoiceJob {
    pub id: i64,
    pub reader: String,
    pub state: VoiceState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoiceState {
    Pending,
    Processing,
    Partial,
    Ready,
    Cancelled,
    Error,
}

impl VoiceState {
    fn key(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Processing => "processing",
            Self::Partial => "partial",
            Self::Ready => "ready",
            Self::Cancelled => "cancelled",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct VoiceWindow {
    pub start: u64,
    pub end: u64,
    pub language: Option<String>,
    pub observations: String,
}

impl VoiceStore {
    pub fn open(path: &Path) -> Result<Self> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_millis(250))?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS voice_jobs (
                 id INTEGER PRIMARY KEY,
                 scope TEXT NOT NULL,
                 digest TEXT NOT NULL,
                 file_size INTEGER NOT NULL,
                 revision INTEGER NOT NULL,
                 engine TEXT NOT NULL,
                 model TEXT NOT NULL,
                 reader TEXT NOT NULL,
                 state TEXT NOT NULL,
                 updated_at INTEGER NOT NULL,
                 UNIQUE(scope, digest, file_size, revision, engine, model, reader)
             );
             CREATE TABLE IF NOT EXISTS voice_windows (
                 job INTEGER NOT NULL REFERENCES voice_jobs(id) ON DELETE CASCADE,
                 start_sample INTEGER NOT NULL,
                 end_sample INTEGER NOT NULL CHECK(end_sample > start_sample),
                 language TEXT,
                 observations TEXT NOT NULL,
                 PRIMARY KEY(job, start_sample)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS voice_lrc (
                 scope TEXT NOT NULL,
                 digest TEXT NOT NULL,
                 file_size INTEGER NOT NULL,
                 revision INTEGER NOT NULL,
                 evidence TEXT NOT NULL,
                 updated_at INTEGER NOT NULL,
                 PRIMARY KEY(scope, digest, file_size, revision)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS voice_events (
                 scope TEXT NOT NULL,
                 digest TEXT NOT NULL,
                 file_size INTEGER NOT NULL,
                 source TEXT NOT NULL,
                 evidence_digest TEXT NOT NULL,
                 detector_version INTEGER NOT NULL,
                 quality TEXT NOT NULL,
                 snapshot TEXT NOT NULL,
                 updated_at INTEGER NOT NULL,
                 PRIMARY KEY(scope, digest, file_size, source, detector_version, quality)
             ) WITHOUT ROWID;",
        )?;
        Ok(Self(connection))
    }

    pub fn open_read_only(path: &Path) -> Result<Self> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        connection.busy_timeout(Duration::from_millis(250))?;
        Ok(Self(connection))
    }

    fn has_table(&self, name: &str) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [name],
            |row| row.get(0),
        )?)
    }

    pub fn best(&self, key: &VoiceKey<'_>) -> Result<Option<VoiceJob>> {
        if !self.has_table("voice_jobs")? {
            return Ok(None);
        }
        let job = self.0.query_row(
            "SELECT id, reader, state='ready'
             FROM voice_jobs
             WHERE scope=?1 AND digest=?2 AND file_size=?3 AND revision=?4 AND engine=?5 AND model=?6
                AND (state='ready' OR EXISTS (SELECT 1 FROM voice_windows WHERE job=id))
             ORDER BY state='ready' DESC, (state='ready' AND reader LIKE 'vocal/%') DESC,
                (SELECT max(end_sample) FROM voice_windows WHERE job=id) DESC,
                reader LIKE 'vocal/%' DESC, updated_at DESC, id DESC
             LIMIT 1",
            params![key.scope, key.file.sha256, key.file.bytes, key.revision, key.engine, key.model],
            |row| Ok(VoiceJob {
                id: row.get(0)?,
                reader: row.get(1)?,
                state: if row.get(2)? { VoiceState::Ready } else { VoiceState::Partial },
            }),
        ).optional()?;
        Ok(job)
    }

    pub fn begin(&self, key: &VoiceKey<'_>, reader: &str) -> Result<VoiceJob> {
        self.0.execute(
            "INSERT OR IGNORE INTO voice_jobs
                (scope, digest, file_size, revision, engine, model, reader, state, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, unixepoch())",
            params![
                key.scope,
                key.file.sha256,
                key.file.bytes,
                key.revision,
                key.engine,
                key.model,
                reader,
                VoiceState::Pending.key()
            ],
        )?;
        let (id, ready) = self.0.query_row(
            "SELECT id, state='ready' FROM voice_jobs WHERE scope=?1 AND digest=?2 AND file_size=?3
                AND revision=?4 AND engine=?5 AND model=?6 AND reader=?7",
            params![
                key.scope,
                key.file.sha256,
                key.file.bytes,
                key.revision,
                key.engine,
                key.model,
                reader
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let state = if ready {
            VoiceState::Ready
        } else {
            self.set_state(id, VoiceState::Processing)?;
            VoiceState::Processing
        };
        Ok(VoiceJob {
            id,
            reader: reader.into(),
            state,
        })
    }

    pub fn set_state(&self, id: i64, state: VoiceState) -> Result<()> {
        self.0.execute(
            "UPDATE voice_jobs SET state=?2, updated_at=unixepoch() WHERE id=?1 AND state!='ready'",
            params![id, state.key()],
        )?;
        Ok(())
    }

    pub fn windows(&self, id: i64) -> Result<Vec<VoiceWindow>> {
        let mut statement = self.0.prepare(
            "SELECT start_sample, end_sample, language, observations
             FROM voice_windows WHERE job=?1 ORDER BY start_sample",
        )?;
        let rows = statement.query_map([id], |row| {
            Ok(VoiceWindow {
                start: row.get(0)?,
                end: row.get(1)?,
                language: row.get(2)?,
                observations: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn append(&mut self, id: i64, window: &VoiceWindow, ready: bool) -> Result<()> {
        let transaction = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let state = if ready {
            VoiceState::Ready
        } else {
            VoiceState::Partial
        };
        let count = transaction.execute(
            "INSERT INTO voice_windows(job, start_sample, end_sample, language, observations)
             SELECT ?1, ?2, ?3, ?4, ?5 FROM voice_jobs WHERE id=?1 AND state!='ready'
                AND ?2=coalesce((SELECT max(end_sample) FROM voice_windows WHERE job=?1), 0)",
            params![
                id,
                window.start,
                window.end,
                window.language,
                window.observations
            ],
        )?;
        if count != 1 {
            return Err("La cobertura de Whisper cambió durante el análisis".into());
        }
        transaction.execute(
            "UPDATE voice_jobs SET state=?2, updated_at=unixepoch() WHERE id=?1",
            params![id, state.key()],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn read_lrc(
        &self,
        scope: &str,
        file: &Fingerprint,
        revision: u32,
    ) -> Result<Option<String>> {
        if !self.has_table("voice_lrc")? {
            return Ok(None);
        }
        Ok(self.0.query_row(
            "SELECT evidence FROM voice_lrc WHERE scope=?1 AND digest=?2 AND file_size=?3 AND revision=?4",
            params![scope, file.sha256, file.bytes, revision],
            |row| row.get(0),
        ).optional()?)
    }

    pub fn save_lrc(
        &self,
        scope: &str,
        file: &Fingerprint,
        revision: u32,
        evidence: &str,
    ) -> Result<()> {
        self.0.execute(
            "INSERT INTO voice_lrc (scope, digest, file_size, revision, evidence, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, unixepoch())
             ON CONFLICT (scope, digest, file_size, revision)
                DO UPDATE SET evidence=excluded.evidence, updated_at=excluded.updated_at",
            params![scope, file.sha256, file.bytes, revision, evidence],
        )?;
        Ok(())
    }
    pub fn read_events(&self, key: &EventKey<'_>) -> Result<Option<String>> {
        if !self.has_table("voice_events")? {
            return Ok(None);
        }
        Ok(self
            .0
            .query_row(
                "SELECT snapshot FROM voice_events WHERE scope=?1 AND digest=?2 AND file_size=?3
                AND source=?4 AND evidence_digest=?5 AND detector_version=?6 AND quality=?7",
                params![
                    key.scope,
                    key.file.sha256,
                    key.file.bytes,
                    key.source,
                    key.evidence,
                    key.version,
                    key.quality
                ],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn save_events(&self, key: &EventKey<'_>, snapshot: &str) -> Result<()> {
        self.0.execute(
            "INSERT INTO voice_events
                (scope, digest, file_size, source, evidence_digest, detector_version, quality, snapshot, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, unixepoch())
             ON CONFLICT (scope, digest, file_size, source, detector_version, quality) DO UPDATE
                SET evidence_digest=excluded.evidence_digest, snapshot=excluded.snapshot, updated_at=excluded.updated_at",
            params![key.scope, key.file.sha256, key.file.bytes, key.source, key.evidence,
                    key.version, key.quality, snapshot],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SqliteStore;
    use std::fs;
    use std::time::SystemTime;

    #[test]
    fn voice_coverage_resumes_and_tracks_audio_scope_and_revisions() -> Result<()> {
        let root = std::env::temp_dir().join(format!(
            "subsonic-whisper-cache-{}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)?
                .as_nanos(),
        ));
        fs::create_dir(&root)?;
        let path = root.join("automix.sqlite3");
        let file = Fingerprint::from_reader(&b"audio"[..])?;
        let replaced = Fingerprint::from_reader(&b"other"[..])?;
        let key = VoiceKey {
            scope: "device/a",
            file: &file,
            revision: 1,
            engine: "engine",
            model: "tiny",
        };
        drop(SqliteStore::open(&path)?);
        assert!(VoiceStore::open_read_only(&path)?.best(&key)?.is_none());
        assert!(
            VoiceStore::open_read_only(&path)?
                .read_lrc("device/a", &file, 1)?
                .is_none()
        );
        let mut store = VoiceStore::open(&path)?;
        let job = store.begin(&key, "original/v1")?;
        assert!(store.best(&key)?.is_none());
        let first = VoiceWindow {
            start: 0,
            end: 320_000,
            language: Some("es".into()),
            observations: "[]".into(),
        };
        store.append(job.id, &first, false)?;
        assert!(store.append(job.id, &first, false).is_err());
        store.set_state(job.id, VoiceState::Cancelled)?;
        assert_eq!(
            VoiceStore::open_read_only(&path)?
                .best(&key)?
                .unwrap()
                .state,
            VoiceState::Partial
        );
        assert!(
            store
                .best(&VoiceKey {
                    scope: "device/b",
                    ..key
                })?
                .is_none()
        );
        assert!(store.best(&VoiceKey { revision: 2, ..key })?.is_none());
        assert!(
            store
                .best(&VoiceKey {
                    file: &replaced,
                    ..key
                })?
                .is_none()
        );
        drop(store);
        let mut store = VoiceStore::open(&path)?;
        assert_eq!(store.begin(&key, "original/v1")?.id, job.id);
        let second = VoiceWindow {
            start: first.end,
            end: 500_000,
            language: Some("en".into()),
            observations: "[]".into(),
        };
        store.append(job.id, &second, true)?;
        assert_eq!(store.windows(job.id)?, [first, second]);
        assert_eq!(store.begin(&key, "original/v1")?.state, VoiceState::Ready);
        assert_ne!(store.begin(&key, "vocal/v1")?.id, job.id);
        assert_eq!(store.best(&key)?.unwrap().id, job.id);
        store.save_lrc("device/a", &file, 1, "original LRC")?;
        assert!(store.read_lrc("device/b", &file, 1)?.is_none());
        assert!(store.read_lrc("device/a", &replaced, 1)?.is_none());
        assert!(store.read_lrc("device/a", &file, 2)?.is_none());
        assert_eq!(
            store.read_lrc("device/a", &file, 1)?.as_deref(),
            Some("original LRC")
        );
        let event = EventKey {
            scope: "device/a",
            file: &file,
            source: "lrc",
            evidence: "original LRC",
            version: 1,
            quality: "rapid",
        };
        store.save_events(&event, "first detector")?;
        assert_eq!(
            store.read_events(&event)?.as_deref(),
            Some("first detector")
        );
        assert!(
            store
                .read_events(&EventKey {
                    evidence: "changed LRC",
                    ..event
                })?
                .is_none()
        );
        assert!(
            store
                .read_events(&EventKey {
                    version: 2,
                    ..event
                })?
                .is_none()
        );
        assert!(
            store
                .read_events(&EventKey {
                    quality: "detailed",
                    ..event
                })?
                .is_none()
        );
        assert!(
            store
                .read_events(&EventKey {
                    source: "whisper",
                    ..event
                })?
                .is_none()
        );
        drop(store);
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
