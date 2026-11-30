use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::PathBuf,
};

use regex::RegexSet;

/// Bytes from the top of the log used to tell a new log file from the old one.
/// PoE starts each log with a timestamped "LOG FILE OPENING" line.
const FINGERPRINT_LEN: usize = 256;

pub struct Reader {
    path: PathBuf,
    patterns: RegexSet,
    byte_offset: u64,
    /// Start of the file being read. File times can't be trusted for this on
    /// Windows (NTFS keeps the old creation time for a quickly recreated file).
    fingerprint: Vec<u8>,
}

impl Reader {
    /// Where the next read starts (bytes into the file).
    pub fn offset(&self) -> u64 {
        self.byte_offset
    }

    /// The file's id, as the engine view keeps it with a position (see [`file_id`]).
    pub fn file_id(&self) -> String {
        file_id(&self.fingerprint)
    }

    /// Step 1 prototype (plans/web-app.md section 7, "No lost lines"): the next read starts
    /// at `position` (the end of a line read before) when `id` names this file, the
    /// position is in it, and it's at most `max_gap` bytes behind the end. Returns how far
    /// back that is, or why not.
    pub fn resume(&mut self, position: u64, id: &str, max_gap: u64) -> Result<u64, String> {
        let mut file = File::open(&self.path).map_err(|err| format!("log not opened ({err})"))?;
        let len = file.metadata().map_err(|err| err.to_string())?.len();
        let head = fingerprint(&mut file).map_err(|err| err.to_string())?;
        if !same_file(&head, id) {
            return Err("a different log".into());
        }
        if position > len {
            return Err(format!("position {position} past the end ({len})"));
        }
        if len - position > max_gap {
            return Err(format!("{} MB behind", (len - position) / (1024 * 1024)));
        }
        let back = self.byte_offset.saturating_sub(position);
        self.byte_offset = position;
        self.fingerprint = head;
        Ok(back)
    }

    /// Whether `id` names the file as last read (its start unchanged).
    pub fn is_file(&self, id: &str) -> bool {
        same_file(&self.fingerprint, id)
    }

    /// The next read starts at `position` (0: the whole file).
    pub fn start_at(&mut self, position: u64) {
        self.byte_offset = position;
    }

    /// Reads lines added since the last call and passes the matching ones to `f`, each
    /// with the position just past it (where a resume would start after it).
    pub fn read_latest(&mut self, mut f: impl FnMut(&str, u64)) -> Result<(), std::io::Error> {
        let mut file = File::open(&self.path)?;
        let len = file.metadata()?.len();
        let head = fingerprint(&mut file)?;

        // Shrunk, or the top of the file changed: it's a new log, read it all.
        let same_start = head.len() >= self.fingerprint.len()
            && head[..self.fingerprint.len()] == self.fingerprint[..];
        if len < self.byte_offset || !same_start {
            self.byte_offset = 0;
        }
        self.fingerprint = head;

        let mut reader = BufReader::new(file);
        reader.seek(SeekFrom::Start(self.byte_offset))?;

        // Only take complete lines; a line still being written is read next time.
        let mut buf = Vec::new();
        let mut offset = self.byte_offset;
        loop {
            buf.clear();
            let read = reader.read_until(b'\n', &mut buf)?;
            if read == 0 || buf.last() != Some(&b'\n') {
                break;
            }
            offset += read as u64;
            let line = String::from_utf8_lossy(&buf);
            let line = line.trim_end_matches(['\r', '\n']);
            if self.patterns.matches(line).matched_any() {
                f(line, offset)
            }
        }

        self.byte_offset = offset;
        Ok(())
    }
}

fn fingerprint(file: &mut File) -> Result<Vec<u8>, std::io::Error> {
    let mut head = Vec::with_capacity(FINGERPRINT_LEN);
    file.by_ref().take(FINGERPRINT_LEN as u64).read_to_end(&mut head)?;
    file.seek(SeekFrom::Start(0))?;
    Ok(head)
}

/// "<n>-<hash>": FNV-1a over the file's first n bytes (n up to [`FINGERPRINT_LEN`]; less
/// while a new log is shorter). A position kept with it is only used on the same file.
pub fn file_id(head: &[u8]) -> String {
    format!("{}-{:016x}", head.len(), fnv(head))
}

fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &b| (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// Whether `id` was made from this file's start (`head`, the first [`FINGERPRINT_LEN`] bytes).
fn same_file(head: &[u8], id: &str) -> bool {
    let Some((len, hash)) = id.split_once('-') else { return false };
    let Ok(len) = len.parse::<usize>() else { return false };
    len > 0 && len <= head.len() && format!("{:016x}", fnv(&head[..len])) == hash
}

/// Opens the log and skips to its end, so only new lines are reported.
pub fn build(path: impl Into<PathBuf>, patterns: RegexSet) -> Result<Reader, std::io::Error> {
    let path = path.into();
    let mut file = File::open(&path)?;
    let len = file.metadata()?.len();
    let fingerprint = fingerprint(&mut file)?;
    Ok(Reader {
        path,
        patterns,
        byte_offset: len,
        fingerprint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_only_new_complete_matching_lines() {
        let dir = std::env::temp_dir().join(format!("exile-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Client.txt");
        std::fs::write(&path, "old line\r\n2026 Generating level 1 area \"1_1_1\"\r\n").unwrap();

        let patterns = RegexSet::new([r"Generating level \d+ area"]).unwrap();
        let mut reader = build(&path, patterns).unwrap();

        let mut seen = Vec::new();
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert!(seen.is_empty(), "existing lines are skipped");

        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "noise\r\n2026 Generating level 2 area \"1_1_2\" with seed 1\r\n2026 Generating level 3 area \"1_1_3\"").unwrap();
        drop(f);
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert_eq!(seen, vec!["2026 Generating level 2 area \"1_1_2\" with seed 1"]);

        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, " with seed 2\r\n").unwrap();
        drop(f);
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[1].contains("\"1_1_3\" with seed 2"));

        // Truncated or replaced: everything in it is new, so it's read from the start.
        std::fs::write(&path, "2026 Generating level 1 area \"1_1_town\" with seed 3\r\n").unwrap();
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert_eq!(seen.len(), 3, "shrunk file read from the start");
        assert!(seen[2].contains("1_1_town"));

        // Replaced by a longer file with a different start (a quick game restart).
        let long = format!(
            "2026/11/05 ***** LOG FILE OPENING *****\r\n{}2026 Generating level 2 area \"1_1_2\" with seed 4\r\n",
            "filler line\r\n".repeat(20)
        );
        std::fs::write(&path, long).unwrap();
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert_eq!(seen.len(), 4, "replaced file read from the start");
        assert!(seen[3].contains("1_1_2"));

        // Growing normally after that only reports new lines.
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "2026 Generating level 3 area \"1_1_3\" with seed 5\r\n").unwrap();
        drop(f);
        reader.read_latest(|l, _| seen.push(l.to_string())).unwrap();
        assert_eq!(seen.len(), 5);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resumes_from_a_kept_position_on_the_same_file_only() {
        let dir = std::env::temp_dir().join(format!("exile-resume-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Client.txt");
        let first = "2026/11/05 ***** LOG FILE OPENING *****\r\n";
        let area = |n: u32| format!("2026 Generating level {n} area \"1_1_{n}\" with seed {n}\r\n");
        std::fs::write(&path, first).unwrap();
        let patterns = RegexSet::new([r"Generating level \d+ area"]).unwrap();
        let mut reader = build(&path, patterns).unwrap();
        // The id while the log is still short names the same file once it's longer.
        let early_id = reader.file_id();

        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "{}{}{}", area(1), "noise\r\n".repeat(40), area(2)).unwrap();
        drop(f);
        let mut seen = Vec::new();
        reader.read_latest(|l, end| seen.push((l.to_string(), end))).unwrap();
        assert_eq!(seen.len(), 2);
        let len = std::fs::metadata(&path).unwrap().len();
        assert_eq!(seen[1].1, len, "a line's position is just past it");
        let after_first = seen[0].1;

        // Back to just after the first area line: the second is read again.
        assert_eq!(reader.resume(after_first, &early_id, 1 << 20), Ok(len - after_first));
        let mut again = Vec::new();
        reader.read_latest(|l, _| again.push(l.to_string())).unwrap();
        assert_eq!(again, vec![seen[1].0.clone()]);

        // Refused: another file, past the end, too far back.
        assert!(reader.resume(after_first, "40-0000000000000000", 1 << 20).is_err());
        assert!(reader.resume(len + 1, &reader.file_id(), 1 << 20).is_err());
        assert!(reader.resume(0, &reader.file_id(), 10).is_err());
        assert!(reader.resume(0, "garbage", 1 << 20).is_err());
        assert_eq!(reader.offset(), len, "a refused resume changes nothing");

        // A fresh log (a game restart) has another id.
        std::fs::write(&path, format!("2026/11/06 ***** LOG FILE OPENING *****\r\n{}", area(3))).unwrap();
        assert!(reader.resume(0, &early_id, 1 << 20).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }
}
