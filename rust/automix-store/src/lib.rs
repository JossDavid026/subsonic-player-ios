//! Local SQLite analysis cache keyed by bytes and analyzer version.

#[cfg(not(target_arch = "wasm32"))]
pub mod voice;

use automix_core::{BasicStatus, DeepStatus, TrackAnalysis, supports_forced_dj};
#[cfg(not(target_arch = "wasm32"))]
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::error::Error;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
#[cfg(not(target_arch = "wasm32"))]
use std::time::Duration;

#[cfg(not(target_arch = "wasm32"))]
type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Debug, PartialEq, Eq)]
pub struct Fingerprint {
    pub sha256: String,
    pub bytes: u64,
}

impl Fingerprint {
    pub fn read(path: &Path) -> io::Result<Self> {
        Self::from_reader(File::open(path)?)
    }

    pub fn from_reader(file: impl Read) -> io::Result<Self> {
        Self::read_progress(file, |_| Ok(()))
    }

    pub fn read_progress(
        mut file: impl Read,
        mut progress: impl FnMut(u64) -> io::Result<()>,
    ) -> io::Result<Self> {
        let mut digest = Sha256::new();
        let mut bytes = 0;
        let mut block = [0; 64 * 1024];
        loop {
            let count = file.read(&mut block)?;
            if count == 0 {
                break;
            }
            digest.update(&block[..count]);
            bytes += count as u64;
            progress(bytes)?;
        }
        Ok(Self {
            sha256: format!("{:x}", digest.finalize()),
            bytes,
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub struct SqliteStore(Connection);

#[cfg(not(target_arch = "wasm32"))]
impl SqliteStore {
    pub fn open(path: &Path) -> Result<Self> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_millis(250))?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS track_analysis (
                 fingerprint TEXT NOT NULL,
                 analyzer_version INTEGER NOT NULL,
                 file_size INTEGER NOT NULL,
                 profile BLOB NOT NULL,
                 PRIMARY KEY (fingerprint, analyzer_version)
             ) WITHOUT ROWID;",
        )?;
        Ok(Self(connection))
    }

    pub fn open_read_only(path: &Path) -> Result<Self> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        connection.busy_timeout(Duration::from_millis(250))?;
        Ok(Self(connection))
    }

    pub fn get(&self, file: &Fingerprint, version: u32) -> Result<Option<TrackAnalysis>> {
        let profile: Option<Vec<u8>> = self.0.query_row(
            "SELECT profile FROM track_analysis WHERE fingerprint=?1 AND analyzer_version=?2 AND file_size=?3",
            params![file.sha256, version, file.bytes],
            |row| row.get(0),
        ).optional()?;
        Ok(profile.and_then(|profile| postcard::from_bytes(&profile).ok()))
    }

    pub fn save(&self, profile: &TrackAnalysis) -> Result<()> {
        let blob = postcard::to_allocvec(profile)?;
        self.0.execute(
            "INSERT INTO track_analysis (fingerprint, analyzer_version, file_size, profile)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (fingerprint, analyzer_version) DO UPDATE SET
                file_size=excluded.file_size, profile=excluded.profile",
            params![
                profile.audio_fingerprint,
                profile.analyzer_version,
                profile.file_size_bytes,
                blob
            ],
        )?;
        Ok(())
    }
}

/// UI/JNI values. Pending deep analysis remains playable and can be retried.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum AnalysisStatus {
    Missing = 0,
    Quick = 1,
    Ready = 2,
    Crossfade = 3,
    ForcedReady = 4,
}

impl AnalysisStatus {
    pub fn from_profile(profile: Option<&TrackAnalysis>) -> Self {
        match profile {
            None => Self::Missing,
            Some(profile) => match (profile.basic_status, profile.deep_status) {
                (BasicStatus::Complete, DeepStatus::Complete) => Self::Ready,
                (_, DeepStatus::Pending) => Self::Quick,
                _ if supports_forced_dj(profile) => Self::ForcedReady,
                _ => Self::Crossfade,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_are_invalidated_by_version_and_file_content() -> Result<()> {
        let root = std::env::temp_dir().join(format!(
            "automix-store-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        std::fs::create_dir(&root)?;
        let audio = root.join("audio.wav");
        let sqlite = root.join("automix.sqlite3");
        std::fs::write(&audio, b"first")?;
        let file = Fingerprint::read(&audio)?;
        let mut profile = TrackAnalysis {
            track_id: "track".into(),
            audio_fingerprint: file.sha256.clone(),
            file_size_bytes: file.bytes,
            duration_secs: 2.0,
            analyzed_at_unix_secs: 1,
            analyzer_version: 1,
            basic_status: BasicStatus::Complete,
            deep_status: DeepStatus::Pending,
            bpm: Some(123.0),
            bpm_confidence: 0.8,
            key: Some("C mayor".into()),
            camelot: Some("8B".into()),
            key_confidence: 0.9,
            beats_secs: vec![0.0, 0.5, 1.0, 1.5],
            downbeats_secs: vec![0.0],
            intro_secs: None,
            outro_secs: None,
            phrase_starts_secs: Vec::new(),
            entry_cues_secs: Vec::new(),
            exit_cues_secs: Vec::new(),
            energy: Vec::new(),
            vocal_activity: Vec::new(),
            bass_activity: Vec::new(),
        };
        {
            let store = SqliteStore::open(&sqlite)?;
            store.save(&profile)?;
            assert_eq!(
                AnalysisStatus::from_profile(store.get(&file, 1)?.as_ref()),
                AnalysisStatus::Quick
            );
            profile.deep_status = DeepStatus::Complete;
            store.save(&profile)?;
        }
        assert!(SqliteStore::open_read_only(&root.join("absent.sqlite3")).is_err());
        assert!(!root.join("absent.sqlite3").exists());
        {
            let reopened = SqliteStore::open_read_only(&sqlite)?;
            assert!(reopened.save(&profile).is_err());
            assert_eq!(reopened.get(&file, 1)?, Some(profile));
            assert!(reopened.get(&file, 2)?.is_none());
            std::fs::write(&audio, b"other")?;
            let replaced = Fingerprint::read(&audio)?;
            assert_eq!(replaced.bytes, file.bytes);
            assert!(reopened.get(&replaced, 1)?.is_none());
        }
        std::fs::remove_dir_all(root)?;
        Ok(())
    }
}
