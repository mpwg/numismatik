// SPDX-License-Identifier: AGPL-3.0-or-later
//! Fingerabdruck der Eingabedatei, Koordinaten im aufrecht gespeicherten AVIF-Bild.

use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Cursor, Seek},
    path::Path,
    process::{Command, Stdio},
};

use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits,
    codecs::png::{CompressionType, FilterType, PngEncoder},
    metadata::Orientation,
};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{Error, Result, check};

pub(crate) const MAX_BYTES: usize = 30 * 1024 * 1024;
const MAX_PIXELS: u64 = 55_000_000;
const MAX_DIMENSION: u32 = 16_384;
pub(crate) const PREVIEW_SIZE: u32 = 1800;
const INVALID: &str = "Bild unlesbar. Bitte JPEG, PNG, WebP, HEIC oder AVIF verwenden.";

pub struct Picture {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub digest: String,
    pub extension: String,
    pub avif: Vec<u8>,
    pub preview: Vec<u8>,
    pub provenance: String,
}

fn dimensions(width: u32, height: u32) -> Result<()> {
    check(
        width.min(height) >= 32
            && width.max(height) <= MAX_DIMENSION
            && u64::from(width) * u64::from(height) <= MAX_PIXELS,
        "Unzulässige Bildmaße.",
    )
}

fn decode(
    input: impl BufRead + Seek,
    format: ImageFormat,
    container_orientation: Option<Orientation>,
) -> Result<DynamicImage> {
    let mut reader = ImageReader::with_format(input, format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| Error::bad(INVALID))?;
    let (width, height) = decoder.dimensions();
    dimensions(width, height)?;
    let orientation = match container_orientation {
        Some(orientation) => orientation,
        None => decoder.orientation().map_err(|_| Error::bad(INVALID))?,
    };
    let rgb = DynamicImage::from_decoder(decoder)
        .map_err(|_| Error::bad(INVALID))?
        .into_rgb8();
    let mut image = DynamicImage::ImageRgb8(rgb);
    image.apply_orientation(orientation);
    Ok(image)
}

fn scratch() -> Result<tempfile::TempDir> {
    let mut temp = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.permissions(fs::Permissions::from_mode(0o700));
    }
    Ok(temp.tempdir()?)
}

#[cfg(target_os = "macos")]
fn tool(dir: &Path, program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.current_dir(dir);
    cmd
}

#[cfg(not(target_os = "macos"))]
fn tool(dir: &Path, program: &str) -> Command {
    // Grenzen gelten auch vor der Dimensionsprüfung in den externen Decodern.
    let mut cmd = Command::new("/usr/bin/timeout");
    let encoding = program == "avifenc";
    cmd.current_dir(dir)
        .env("LC_ALL", "C")
        .args([
            "-s",
            "KILL",
            if encoding { "180s" } else { "90s" },
            "/usr/bin/prlimit",
            if encoding {
                "--as=4294967296"
            } else {
                "--as=1610612736"
            },
            if encoding { "--cpu=300" } else { "--cpu=75" },
            "--fsize=469762048",
            "--",
        ])
        .arg(Path::new("/usr/bin").join(program));
    cmd
}

fn encode(image: &DynamicImage, quality: u8) -> Result<Vec<u8>> {
    let dir = scratch()?;
    // Nur die ausgerichteten Pixel übergeben, ohne Metadaten oder weitere verlustbehaftete Zwischenschritte.
    let png = File::create(dir.path().join("pixels.png"))?;
    image
        .write_with_encoder(PngEncoder::new_with_quality(
            png,
            CompressionType::Uncompressed,
            FilterType::NoFilter,
        ))
        .map_err(|_| Error::new(500, "Bild konnte nicht vorbereitet werden."))?;
    let status = tool(dir.path(), "avifenc")
        .args([
            "-q",
            &quality.to_string(),
            "-s",
            "6",
            "-j",
            "2",
            "-y",
            "420",
            "--ignore-exif",
            "--ignore-xmp",
            "pixels.png",
            "photo.avif",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| Error::new(503, "AVIF-Encoder nicht verfügbar."))?;
    if !status.success() {
        return Err(Error::new(
            500,
            "Bild konnte nicht als AVIF gespeichert werden.",
        ));
    }
    Ok(fs::read(dir.path().join("photo.avif"))?)
}

fn thumbnail(image: &DynamicImage) -> Result<Vec<u8>> {
    if image.width().max(image.height()) <= PREVIEW_SIZE {
        encode(image, 62)
    } else {
        encode(&image.thumbnail(PREVIEW_SIZE, PREVIEW_SIZE), 62)
    }
}

fn is_heif(raw: &[u8]) -> bool {
    raw.get(4..8) == Some(b"ftyp")
        && matches!(
            raw.get(8..12),
            Some(
                b"avif"
                    | b"heic"
                    | b"heix"
                    | b"hevc"
                    | b"hevx"
                    | b"heim"
                    | b"heis"
                    | b"mif1"
                    | b"msf1"
            )
        )
}

fn run(cmd: &mut Command, output: Stdio) -> Result<()> {
    run_decoder(cmd, output, Stdio::null())
}

fn run_decoder(cmd: &mut Command, output: Stdio, warnings: Stdio) -> Result<()> {
    let status = cmd
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(warnings)
        .status()
        .map_err(|_| Error::new(503, "Bilddecoder nicht verfügbar."))?;
    check(status.success(), INVALID)
}

#[cfg(target_os = "macos")]
fn convert(dir: &Path) -> Result<()> {
    let info = dir.join("info");
    run(
        Command::new("/usr/bin/sips").current_dir(dir).args([
            "-g",
            "pixelWidth",
            "-g",
            "pixelHeight",
            "input.heic",
        ]),
        File::create(&info)?.into(),
    )?;
    let fields = fs::read_to_string(info)?;
    let measure = |key| {
        fields
            .lines()
            .find_map(|line| line.trim().strip_prefix(key)?.trim().parse::<u32>().ok())
            .ok_or_else(|| Error::bad(INVALID))
    };
    dimensions(measure("pixelWidth:")?, measure("pixelHeight:")?)?;
    run(
        Command::new("/usr/bin/sips").current_dir(dir).args([
            "-s",
            "format",
            "png",
            "input.heic",
            "--out",
            "decoded.png",
        ]),
        Stdio::null(),
    )
}

#[cfg(not(target_os = "macos"))]
fn convert(dir: &Path) -> Result<()> {
    let info = dir.join("info");
    run(
        tool(dir, "heif-info").arg("input.heic"),
        File::create(&info)?.into(),
    )?;
    check(info.metadata()?.len() <= 1024 * 1024, INVALID)?;
    let fields = fs::read_to_string(info)?;
    // heif-dec schreibt bei Bildfolgen mehrere Dateien. Nur Einzelbilder zulassen.
    let mut images = fields
        .lines()
        .filter_map(|line| line.strip_prefix("image: "));
    let (w, h) = images
        .next()
        .and_then(|line| line.split_whitespace().next())
        .and_then(|size| size.split_once('x'))
        .ok_or_else(|| Error::bad(INVALID))?;
    check(
        images.next().is_none(),
        "Bitte ein einzelnes HEIC-Foto wählen.",
    )?;
    dimensions(w.parse().unwrap_or_default(), h.parse().unwrap_or_default())?;
    run(
        tool(dir, "heif-dec").args([
            "--quiet",
            "--png-compression-level",
            "1",
            "input.heic",
            "decoded.png",
        ]),
        Stdio::null(),
    )
}

// libavif 1.2 in Debian 13 meldet die ignorierte Drehung. Neuere Versionen
// drehen die Pixel bereits. Das historische EXIF im PNG darf das nicht wiederholen.
fn remaining_orientation(warnings: &str) -> Orientation {
    warnings
        .lines()
        .find_map(|line| {
            let value = line
                .strip_prefix("Warning: Orientation ")?
                .split_once(" was ignored")?
                .0;
            Orientation::from_exif(value.parse().ok()?)
        })
        .unwrap_or(Orientation::NoTransforms)
}

pub(crate) fn decode_container(raw: &[u8]) -> Result<DynamicImage> {
    let dir = scratch()?;
    let orientation = if raw.get(8..12) == Some(b"avif") {
        fs::write(dir.path().join("input.avif"), raw)?;
        let warnings = dir.path().join("warnings");
        run_decoder(
            tool(dir.path(), "avifdec").args([
                "-j",
                "2",
                "-d",
                "8",
                "--size-limit",
                &MAX_PIXELS.to_string(),
                "--dimension-limit",
                &MAX_DIMENSION.to_string(),
                "--png-compress",
                "0",
                "input.avif",
                "decoded.png",
            ]),
            Stdio::null(),
            File::create(&warnings)?.into(),
        )?;
        check(warnings.metadata()?.len() <= 1024 * 1024, INVALID)?;
        Some(remaining_orientation(&fs::read_to_string(warnings)?))
    } else {
        fs::write(dir.path().join("input.heic"), raw)?;
        convert(dir.path())?;
        None
    };
    let file = File::open(dir.path().join("decoded.png")).map_err(|_| Error::bad(INVALID))?;
    decode(BufReader::new(file), ImageFormat::Png, orientation)
}

pub(crate) fn decode_original(raw: &[u8]) -> Result<DynamicImage> {
    if raw.is_empty() || raw.len() > MAX_BYTES {
        return Err(Error::new(413, "Bild fehlt oder überschreitet 30 MiB."));
    }
    if is_heif(raw) {
        return decode_container(raw);
    }
    let format = image::guess_format(raw).map_err(|_| Error::bad(INVALID))?;
    match format {
        // Bei MPO ist die erste JPEG-Ansicht maßgeblich.
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP => {
            decode(Cursor::new(raw), format, None)
        }
        _ => Err(Error::bad(INVALID)),
    }
}

pub fn picture(raw: Vec<u8>, filename: &str) -> Result<Picture> {
    let image = decode_original(&raw)?;
    let digest = hex::encode(Sha256::digest(&raw));
    drop(raw);
    Ok(Picture {
        id: Uuid::new_v4().simple().to_string(),
        width: image.width(),
        height: image.height(),
        digest,
        extension: "avif".to_owned(),
        avif: encode(&image, 82)?,
        preview: thumbnail(&image)?,
        provenance: filename
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .chars()
            .take(255)
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, codecs::jpeg::JpegEncoder};

    fn sample(w: u32, h: u32, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(w, h)
            .write_to(&mut out, format)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn original_digest_and_avif_output() {
        for format in [ImageFormat::Png, ImageFormat::WebP, ImageFormat::Jpeg] {
            let raw = sample(96, 64, format);
            let pic = picture(raw.clone(), r"ordner/unterordner\bild.bin").unwrap();
            assert_eq!(pic.extension, "avif");
            assert_eq!(pic.provenance, "bild.bin");
            assert_eq!(pic.digest, hex::encode(Sha256::digest(raw)));
            assert_eq!(pic.id.len(), 32);
            assert_eq!((pic.width, pic.height), (96, 64));
            for bytes in [pic.avif, pic.preview] {
                assert_eq!(bytes.get(4..12), Some(b"ftypavif".as_slice()));
                assert_eq!(decode_container(&bytes).unwrap().width(), 96);
            }
        }
    }

    #[test]
    fn avif_container_rotation() {
        assert_eq!(
            remaining_orientation(
                "Warning: Orientation 8 was ignored, the output image was NOT rotated or mirrored"
            ),
            Orientation::Rotate270
        );
        let dir = scratch().unwrap();
        fs::write(
            dir.path().join("source.png"),
            sample(96, 64, ImageFormat::Png),
        )
        .unwrap();
        run(
            tool(dir.path(), "avifenc").args([
                "-j",
                "2",
                "--irot",
                "1",
                "source.png",
                "input.avif",
            ]),
            Stdio::null(),
        )
        .unwrap();
        let raw = fs::read(dir.path().join("input.avif")).unwrap();
        let pic = picture(raw, "input.avif").unwrap();
        assert_eq!((pic.width, pic.height), (64, 96));
    }

    #[test]
    fn primary_jpeg_is_oriented_once() {
        let mut raw = Vec::new();
        let mut encoder = JpegEncoder::new(&mut raw);
        // Little-endian TIFF, IFD0 enthält nur Orientierung 6 (90° nach rechts).
        encoder
            .set_exif_metadata(vec![
                73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
            ])
            .unwrap();
        encoder
            .encode_image(&DynamicImage::new_rgb8(80, 48))
            .unwrap();
        raw.extend(sample(32, 32, ImageFormat::Jpeg));
        let pic = picture(raw, "bild.jpg").unwrap();
        assert_eq!((pic.width, pic.height), (48, 80));
        let decoded = decode_container(&pic.avif).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (48, 80));
    }

    #[test]
    fn limits_and_scaled_preview() {
        assert!(picture(vec![], "").is_err());
        assert!(picture(vec![0; MAX_BYTES + 1], "").is_err());
        assert!(picture(b"invalid".to_vec(), "photo.jpg").is_err());
        assert!(picture(sample(31, 32, ImageFormat::Png), "").is_err());
        assert!(dimensions(10_000, 5_500).is_ok());
        assert!(dimensions(10_000, 5_501).is_err());
        assert!(dimensions(u32::MAX, u32::MAX).is_err());
        assert!(dimensions(16_384, 32).is_ok());
        assert!(dimensions(32, 16_385).is_err());
        let pic = picture(sample(3600, 100, ImageFormat::WebP), "bild.webp").unwrap();
        let small = decode_container(&pic.preview).unwrap();
        assert_eq!((small.width(), small.height()), (1800, 50));
    }
}
