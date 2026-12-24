//! Convert a WebView canvas PNG into an opaque publication raster.
//! DPI is carried in the PNG pHYs chunk, independent of optional JSON reports.
use std::io::Cursor;
use tiff::{encoder::{colortype, Compression, Rational, TiffEncoder}, tags::ResolutionUnit};

pub fn encode(bytes: Vec<u8>, tiff: bool, gray: bool) -> Result<Vec<u8>, String> {
    if !tiff && !gray { return Ok(bytes); }
    let mut reader = png::Decoder::new(Cursor::new(&bytes))
        .read_info().map_err(|e| format!("PNG 解码失败: {e}"))?;
    let density = reader.info().pixel_dims.filter(|p| p.unit == png::Unit::Meter && p.xppu > 0);
    let mut pixels = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
    let channels = match (info.color_type, info.bit_depth) {
        (png::ColorType::Rgba, png::BitDepth::Eight) => 4,
        (png::ColorType::Rgb, png::BitDepth::Eight) => 3,
        _ => return Err("只支持 RGB/RGBA 8 位画布".into()),
    };
    let mut dest = 0;
    for i in (0..info.buffer_size()).step_by(channels) {
        let a = if channels == 4 { pixels[i+3] as u32 } else { 255 };
        let flatten = |v: u8| (v as u32 * a + 255 * (255 - a) + 127) / 255;
        let (r, g, b) = (flatten(pixels[i]), flatten(pixels[i+1]), flatten(pixels[i+2]));
        if gray {
            pixels[dest] = ((2126*r + 7152*g + 722*b + 5000) / 10000) as u8;
            dest += 1;
        } else {
            pixels[dest..dest+3].copy_from_slice(&[r as u8,g as u8,b as u8]);
            dest += 3;
        }
    }
    pixels.truncate(dest);
    let mut result = Vec::new();
    if tiff {
        let dpi = density.map_or(3000, |p| (p.xppu as f64 * 0.254).round() as u32);
        let mut enc = TiffEncoder::new(Cursor::new(&mut result)).map_err(|e| e.to_string())?
            .with_compression(Compression::Lzw);
        macro_rules! write_image {
            ($kind:ty) => {{
                let mut image = enc.new_image::<$kind>(info.width,info.height).map_err(|e| e.to_string())?;
                image.resolution(ResolutionUnit::Inch, Rational {n:dpi, d:10});
                image.write_data(&pixels).map_err(|e| e.to_string())?;
            }}
        }
        if gray { write_image!(colortype::Gray8); } else { write_image!(colortype::RGB8); }
    } else {
        let mut enc = png::Encoder::new(&mut result,info.width,info.height);
        enc.set_color(png::ColorType::Grayscale);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_pixel_dims(density);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&pixels).map_err(|e| e.to_string())?;
        writer.finish().map_err(|e| e.to_string())?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn true_grayscale_and_white_matte() {
        let mut input = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut input, 3, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&[0,0,0,255,255,0,0,255,0,0,0,0]).unwrap();
        }
        let bytes = encode(input.clone(),false,true).unwrap();
        let mut decoder = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
        assert_eq!(decoder.info().color_type,png::ColorType::Grayscale);
        let mut samples = [0;3];
        decoder.next_frame(&mut samples).unwrap();
        assert_eq!(samples,[0,54,255]);
        let mut image = tiff::decoder::Decoder::new(Cursor::new(encode(input,true,false).unwrap())).unwrap();
        assert_eq!(image.dimensions().unwrap(), (3,1));
        assert_eq!(image.colortype().unwrap(),tiff::ColorType::RGB(8));
    }
}
