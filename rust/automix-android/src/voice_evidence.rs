use automix_store::Fingerprint;
use automix_store::voice::{EventKey, VoiceStore};
use std::error::Error;
use std::fs::{self, File, Metadata};
use std::io::{self, Seek};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

pub(super) type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
const LRC_STORAGE_VERSION: u32 = 1;

pub(super) fn read_lrc(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
) -> Result<Option<String>> {
    if !database.try_exists()? {
        return Ok(None);
    }
    let source = VerifiedAudio::open(audio, fingerprint, || Ok(()))?;
    let database = VoiceStore::open_read_only(database)?;
    let evidence = database.read_lrc(scope, &source.fingerprint, LRC_STORAGE_VERSION)?;
    source.verify()?;
    Ok(evidence)
}

pub(super) fn store_lrc(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
    encoded: &str,
) -> Result<String> {
    let evidence: serde_json::Value = serde_json::from_str(encoded)?;
    if evidence["source"] != "lrc"
        || evidence["state"] != "ready"
        || evidence["fingerprint"] != fingerprint
        || !evidence["observations"].is_array()
        || !evidence["coverage"].is_array()
        || evidence["revision"].is_null()
    {
        return Err("Las notas LRC no corresponden a este audio".into());
    }
    let source = VerifiedAudio::open(audio, fingerprint, || Ok(()))?;
    let database = VoiceStore::open(database)?;
    source.verify()?;
    database.save_lrc(scope, &source.fingerprint, LRC_STORAGE_VERSION, encoded)?;
    Ok(encoded.into())
}

pub(super) fn read_events(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
    source: &str,
    version: u32,
    quality: &str,
) -> Result<Option<String>> {
    if !database.try_exists()? || version == 0 || !valid_quality(quality) {
        return Ok(None);
    }
    let audio = VerifiedAudio::open(audio, fingerprint, || Ok(()))?;
    let database = VoiceStore::open_read_only(database)?;
    let Some(evidence) = evidence_digest(&database, scope, &audio.fingerprint, source)? else {
        return Ok(None);
    };
    let event = database.read_events(&EventKey {
        scope,
        file: &audio.fingerprint,
        source,
        evidence: &evidence,
        version,
        quality,
    })?;
    audio.verify()?;
    Ok(event)
}

pub(super) fn store_events(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
    source: &str,
    encoded: &str,
) -> Result<Option<String>> {
    if !database.try_exists()? {
        return Ok(None);
    }
    let snapshot: serde_json::Value = serde_json::from_str(encoded)?;
    let version = snapshot["eventVersion"]
        .as_u64()
        .and_then(|number| u32::try_from(number).ok())
        .filter(|version| *version > 0);
    let quality = snapshot["quality"]
        .as_str()
        .filter(|quality| valid_quality(quality));
    let (Some(version), Some(quality)) = (version, quality) else {
        return Err("Falta la versión o la calidad de los eventos vocales".into());
    };
    if !snapshot["events"].is_array() {
        return Err("Los eventos vocales no tienen un formato válido".into());
    }
    let audio = VerifiedAudio::open(audio, fingerprint, || Ok(()))?;
    let database = VoiceStore::open(database)?;
    let Some(evidence) = evidence_digest(&database, scope, &audio.fingerprint, source)? else {
        return Ok(None);
    };
    if snapshot["evidenceDigest"] != evidence {
        return Ok(None);
    }
    audio.verify()?;
    database.save_events(
        &EventKey {
            scope,
            file: &audio.fingerprint,
            source,
            evidence: &evidence,
            version,
            quality,
        },
        encoded,
    )?;
    Ok(Some(encoded.into()))
}

fn valid_quality(quality: &str) -> bool {
    matches!(quality, "rapid" | "detailed")
}

fn evidence_digest(
    database: &VoiceStore,
    scope: &str,
    fingerprint: &Fingerprint,
    source: &str,
) -> Result<Option<String>> {
    let (record, field) = match source {
        "lrc" => (
            database.read_lrc(scope, fingerprint, LRC_STORAGE_VERSION)?,
            "revision",
        ),
        #[cfg(all(target_pointer_width = "64", feature = "whisper"))]
        "whisper" => (
            super::whisper::read_cached(database, scope, fingerprint)?,
            "evidenceDigest",
        ),
        _ => return Ok(None),
    };
    let Some(record) = record else {
        return Ok(None);
    };
    let value: serde_json::Value = serde_json::from_str(&record)?;
    Ok(value[field]
        .as_str()
        .filter(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        })
        .map(str::to_owned))
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    device: u64,
    inode: u64,
    bytes: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl From<Metadata> for FileStamp {
    fn from(value: Metadata) -> Self {
        Self {
            device: value.dev(),
            inode: value.ino(),
            bytes: value.len(),
            modified: (value.mtime(), value.mtime_nsec()),
            changed: (value.ctime(), value.ctime_nsec()),
        }
    }
}

pub(super) struct VerifiedAudio<'a> {
    pub(super) path: &'a Path,
    pub(super) file: File,
    stamp: FileStamp,
    pub(super) fingerprint: Fingerprint,
}

impl<'a> VerifiedAudio<'a> {
    pub(super) fn open(
        path: &'a Path,
        expected: &str,
        mut check: impl FnMut() -> io::Result<()>,
    ) -> Result<Self> {
        let mut file = File::open(path)?;
        let stamp = FileStamp::from(file.metadata()?);
        let fingerprint = Fingerprint::read_progress(&mut file, |_| check())?;
        if expected != fingerprint.sha256 || stamp.bytes != fingerprint.bytes {
            return Err("El audio cambió desde que se preparó la pista".into());
        }
        file.rewind()?;
        let source = Self {
            path,
            file,
            stamp,
            fingerprint,
        };
        source.verify()?;
        Ok(source)
    }

    pub(super) fn verify(&self) -> Result<()> {
        if FileStamp::from(self.file.metadata()?) != self.stamp
            || FileStamp::from(fs::metadata(self.path)?) != self.stamp
        {
            return Err("El audio se modificó durante el análisis".into());
        }
        Ok(())
    }
}
