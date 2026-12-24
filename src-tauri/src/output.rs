//! Stage on the destination volume. No destination is changed until every
//! item has been rendered. Rename is atomic per file, not across a whole set.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tempfile::{NamedTempFile, TempPath};

pub struct Pending {
    target: PathBuf,
    temp: TempPath,
}

fn parent(path: &Path) -> &Path {
    path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."))
}

fn temporary(path: &Path) -> Result<NamedTempFile, String> {
    let dir = parent(path);
    fs::create_dir_all(dir).map_err(|e| format!("无法创建目录 {}: {e}", dir.display()))?;
    if path.is_dir() || path.is_symlink() {
        return Err(format!("输出不能是目录或符号链接: {}", path.display()));
    }
    tempfile::Builder::new()
        .prefix(".drawlogic-")
        .suffix(&format!(".{}", path.extension().unwrap_or_default().to_string_lossy()))
        .tempfile_in(dir)
        .map_err(|e| format!("无法暂存 {}: {e}", path.display()))
}

impl Pending {
    pub fn new(target: &Path) -> Result<Self, String> {
        Ok(Self { temp: temporary(target)?.into_temp_path(), target: target.to_owned() })
    }

    pub fn path(&self) -> &Path {
        self.temp.as_ref()
    }

    pub fn bytes(target: &Path, bytes: &[u8]) -> Result<Self, String> {
        let mut tmp = temporary(target)?;
        tmp.write_all(bytes).and_then(|_| tmp.as_file().sync_all())
            .map_err(|e| format!("写入 {} 失败: {e}", target.display()))?;
        Ok(Self { temp: tmp.into_temp_path(), target: target.to_owned() })
    }

    fn backup(&self) -> Result<Option<TempPath>, String> {
        if !self.target.try_exists().map_err(|e| e.to_string())? {
            return Ok(None);
        }
        let mut dst = temporary(&self.target)?;
        let mut src = File::open(&self.target).map_err(|e| e.to_string())?;
        io::copy(&mut src, &mut dst).and_then(|_| dst.as_file().sync_all())
            .map_err(|e| format!("无法备份 {}: {e}", self.target.display()))?;
        Ok(Some(dst.into_temp_path()))
    }
}

pub fn commit(items: Vec<Pending>) -> Result<(), String> {
    let mut snapshots = Vec::new();
    if items.len() > 1 {
        for item in &items {
            snapshots.push((item.target.clone(), item.backup()?));
        }
    }
    for (i, item) in items.into_iter().enumerate() {
        if let Err(e) = item.temp.persist(&item.target) {
            let mut message = format!("无法替换 {}: {e}", item.target.display());
            for (path, snapshot) in snapshots.into_iter().take(i).rev() {
                if let Some(old) = snapshot {
                    if let Err(e) = old.persist(&path) {
                        let recovery = e.path.keep();
                        message.push_str(&format!("；恢复 {} 失败，备份位置 {recovery:?}", path.display()));
                    }
                } else if let Err(e) = fs::remove_file(&path) {
                    message.push_str(&format!("；无法撤回新文件 {}: {e}", path.display()));
                }
            }
            return Err(message);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn second_failure_restores_the_first_file() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("project.json");
        fs::write(&first, b"original").unwrap();
        let a = Pending::bytes(&first, b"changed").unwrap();
        let b = Pending::bytes(&dir.path().join("next.png"), b"data").unwrap();
        fs::remove_file(b.path()).unwrap();
        assert!(commit(vec![a,b]).is_err());
        assert_eq!(fs::read(first).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
