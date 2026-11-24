use std::{env, fs, path::PathBuf};

fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-changed=hrtf");
    for profile in ["kemar", "ku100", "cipic"] {
        let path = PathBuf::from(format!("hrtf/{profile}.f32le"));
        let bank = if path.exists() {
            let bytes = fs::read(path)?;
            if bytes.len() != 5 * 2 * 256 * 4 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("Banco HRTF inválido: {profile}"),
                ));
            }
            bytes
        } else {
            Vec::new()
        };
        fs::write(
            PathBuf::from(env::var_os("OUT_DIR").unwrap()).join(profile),
            bank,
        )?;
    }
    Ok(())
}
