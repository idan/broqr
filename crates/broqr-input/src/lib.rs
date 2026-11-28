//! User-initiated browser image imports. Never shares browser cookies, executes
//! dropped HTML, or prints automatically. URLs are not included in errors.

use std::{io::Read, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use broqr_core::{prepare_bytes, PreparedLabel, MAX_INPUT_BYTES};
use percent_encoding::percent_decode_str;
use reqwest::{blocking::Client, header, redirect::Policy, Url};

const MAX_SOURCE_LENGTH: usize = 48 * 1024 * 1024;
const MAX_HTTP_URL_LENGTH: usize = 16 * 1024;
const MAX_REDIRECTS: usize = 5;
const PASTE_HINT: &str = "Use Copy Image in your browser, then Paste image in BroQR.";

type Result<T> = std::result::Result<T, String>;

fn check_http_url(url: &Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Only HTTP(S) image URLs are supported.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs containing login credentials are not accepted.".into());
    }
    if url.as_str().len() > MAX_HTTP_URL_LENGTH {
        return Err("The image URL is too long.".into());
    }
    Ok(())
}

fn check_redirect(previous: &Url, next: &Url) -> Result<()> {
    check_http_url(next)?;
    if previous.scheme() == "https" && next.scheme() == "http" {
        return Err("An HTTPS image cannot redirect to insecure HTTP.".into());
    }
    Ok(())
}

fn embedded_image(source: &str) -> Result<Vec<u8>> {
    let (metadata, payload) = source
        .split_once(',')
        .ok_or_else(|| "The embedded image is malformed.".to_owned())?;
    let mut parts = metadata[5..].split(';');
    let mime = parts.next().unwrap_or_default().to_ascii_lowercase();
    if !mime.starts_with("image/") {
        return Err("The dropped data is not an image.".into());
    }
    let base64 = parts.any(|part| part.eq_ignore_ascii_case("base64"));
    let bytes = if base64 {
        let encoded: Vec<u8> = percent_decode_str(payload)
            .filter(|byte| !byte.is_ascii_whitespace())
            .collect();
        let max_encoded = MAX_INPUT_BYTES.div_ceil(3) * 4;
        if encoded.len() as u64 > max_encoded {
            return Err("The image is too large. The limit is 32 MiB.".into());
        }
        STANDARD
            .decode(encoded)
            .map_err(|_| "The embedded image has invalid base64 data.".to_owned())?
    } else {
        percent_decode_str(payload)
            .take(MAX_INPUT_BYTES as usize + 1)
            .collect()
    };
    if bytes.len() as u64 > MAX_INPUT_BYTES {
        return Err("The image is too large. The limit is 32 MiB.".into());
    }
    Ok(bytes)
}

/// Fetch only the explicitly dropped image, or decode its embedded data URL.
/// No browser login, Referer, ambient proxy, or cookie state is forwarded.
pub fn prepare_browser_image(source: &str) -> Result<PreparedLabel> {
    let source = source.trim();
    if source.len() > MAX_SOURCE_LENGTH {
        return Err("The dropped image reference is too large.".into());
    }
    let bytes = if source
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
    {
        embedded_image(source)?
    } else {
        let url = Url::parse(source)
            .map_err(|_| format!("The browser did not supply a usable image URL. {PASTE_HINT}"))?;
        if url.scheme() == "blob" {
            return Err(format!(
                "This image uses a private blob URL that only your browser can read. {PASTE_HINT}"
            ));
        }
        check_http_url(&url)?;
        download_image(url)?
    };
    prepare_bytes(&bytes)
        .map_err(|_| format!("The dropped content is not a supported raster image, or exceeds image limits. {PASTE_HINT}"))
}

fn download_image(url: Url) -> Result<Vec<u8>> {
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .no_proxy()
        .referer(false)
        .user_agent(concat!("BroQR/", env!("CARGO_PKG_VERSION")))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() > MAX_REDIRECTS {
                return attempt.error("Too many image redirects.");
            }
            if let Some(previous) = attempt.previous().last() {
                if let Err(error) = check_redirect(previous, attempt.url()) {
                    return attempt.error(error);
                }
            }
            attempt.follow()
        }))
        .build()
        .map_err(|_| "Could not initialize the image downloader.".to_owned())?;
    let response = client
        .get(url)
        .header(
            header::ACCEPT,
            "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff,image/*;q=0.5",
        )
        .send()
        .map_err(|error| {
            format!(
                "Could not download the dropped image: {}. {PASTE_HINT}",
                error.without_url()
            )
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "The image server returned HTTP {}. BroQR does not share your browser login. {PASTE_HINT}",
            response.status().as_u16()
        ));
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if matches!(mime.as_str(), "text/html" | "application/xhtml+xml") {
        return Err(format!("The website returned a page instead of an image. It may require your browser login. {PASTE_HINT}"));
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_INPUT_BYTES)
    {
        return Err("The image is too large. The limit is 32 MiB.".into());
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_INPUT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("The image download was interrupted or timed out. {PASTE_HINT}"))?;
    if bytes.len() as u64 > MAX_INPUT_BYTES {
        return Err("The image is too large. The limit is 32 MiB.".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Cursor, Write},
        net::{TcpListener, TcpStream},
        thread,
    };

    fn png() -> Vec<u8> {
        // A prepared all-white image; no need for another image-crate dependency.
        broqr_core::prepare_rgba(2, 2, vec![255; 16])
            .unwrap()
            .preview_png()
            .unwrap()
    }

    fn request(stream: &mut TcpStream) -> String {
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut result = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" {
                break;
            }
            assert!(!line.is_empty());
            result.push_str(&line);
        }
        result
    }

    fn serve(response: Vec<u8>) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://{}/qr?private-token=SECRET",
            listener.local_addr().unwrap()
        );
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let received = request(&mut stream);
            let _ = stream.write_all(&response);
            received
        });
        (url, server)
    }

    fn response(status: &str, headers: &str, body: &[u8]) -> Vec<u8> {
        let mut result =
            format!("HTTP/1.1 {status}\r\nConnection: close\r\n{headers}\r\n").into_bytes();
        result.extend_from_slice(body);
        result
    }

    #[test]
    fn downloads_image_without_browser_credentials_or_referer() {
        let image = png();
        let (url, server) = serve(response(
            "200 OK",
            &format!(
                "Content-Type: image/png\r\nContent-Length: {}\r\n",
                image.len()
            ),
            &image,
        ));
        assert_eq!(
            prepare_browser_image(&url).unwrap().layout().width_dots,
            696
        );
        let request = server.join().unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /qr?private-token=secret "));
        for forbidden in ["\nauthorization:", "\ncookie:", "\nreferer:"] {
            assert!(!request.contains(forbidden));
        }
    }

    #[test]
    fn embedded_base64_and_percent_encoded_images_match_file_bytes() {
        let image = png();
        let encoded = format!("data:image/png;base64,{}", STANDARD.encode(&image));
        assert_eq!(
            prepare_browser_image(&encoded).unwrap().pixels(),
            prepare_bytes(&image).unwrap().pixels()
        );
        let percent = image
            .iter()
            .map(|byte| format!("%{byte:02X}"))
            .collect::<String>();
        assert_eq!(
            prepare_browser_image(&format!("data:image/png,{percent}"))
                .unwrap()
                .pixels(),
            prepare_bytes(&image).unwrap().pixels()
        );
    }

    #[test]
    fn rejects_private_blob_file_script_and_credential_urls() {
        for source in [
            "blob:https://example.test/private",
            "file:///secret.png",
            "javascript:alert(1)",
            "https://user:password@example.test/qr",
            "data:text/html,<script>bad</script>",
            "data:image/png;base64,!!!",
        ] {
            assert!(prepare_browser_image(source).is_err(), "{source}");
        }
        assert!(prepare_browser_image("blob:https://example.test/private")
            .unwrap_err()
            .contains("Paste image"));
    }

    #[test]
    fn rejects_https_downgrades_and_unsafe_redirect_schemes() {
        let from = Url::parse("https://example.test/qr").unwrap();
        for next in [
            "http://example.test/qr",
            "file:///secret",
            "https://user:pass@example.test/qr",
        ] {
            assert!(check_redirect(&from, &Url::parse(next).unwrap()).is_err());
        }
        assert!(check_redirect(&from, &Url::parse("https://cdn.example.test/qr").unwrap()).is_ok());
    }

    #[test]
    fn rejects_login_pages_and_http_errors_without_leaking_signed_url() {
        for reply in [
            response("403 Forbidden", "Content-Length: 0\r\n", &[]),
            response(
                "200 OK",
                "Content-Type: text/html; charset=utf-8\r\n",
                b"<html>login</html>",
            ),
            response(
                "302 Found",
                "Location: file:///secret.png\r\nContent-Length: 0\r\n",
                &[],
            ),
        ] {
            let (url, server) = serve(reply);
            let error = prepare_browser_image(&url).unwrap_err();
            assert!(!error.contains("SECRET"));
            assert!(error.contains("Paste image"));
            server.join().unwrap();
        }
    }

    #[test]
    fn caps_downloads_with_and_without_content_length() {
        let (url, server) = serve(response(
            "200 OK",
            &format!("Content-Length: {}\r\n", MAX_INPUT_BYTES + 1),
            &[],
        ));
        assert!(prepare_browser_image(&url).unwrap_err().contains("32 MiB"));
        server.join().unwrap();

        let body = vec![0; MAX_INPUT_BYTES as usize + 1];
        let (url, server) = serve(response("200 OK", "", &body));
        assert!(prepare_browser_image(&url).unwrap_err().contains("32 MiB"));
        server.join().unwrap();
    }

    #[test]
    fn follows_relative_redirects_but_stops_redirect_loops() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/first", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            for index in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = request(&mut stream);
                let bytes = if index == 0 {
                    response(
                        "302 Found",
                        "Location: /image\r\nContent-Length: 0\r\n",
                        &[],
                    )
                } else {
                    response("200 OK", "Content-Type: image/png\r\n", &png())
                };
                stream.write_all(&bytes).unwrap();
            }
        });
        prepare_browser_image(&url).unwrap();
        server.join().unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/loop", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            for _ in 0..=MAX_REDIRECTS {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = request(&mut stream);
                stream
                    .write_all(&response(
                        "302 Found",
                        "Location: /loop\r\nContent-Length: 0\r\n",
                        &[],
                    ))
                    .unwrap();
            }
        });
        assert!(prepare_browser_image(&url).is_err());
        server.join().unwrap();
    }

    #[test]
    fn bytes_decoder_preserves_limits() {
        assert!(prepare_bytes(&vec![0; MAX_INPUT_BYTES as usize + 1]).is_err());
        assert!(prepare_bytes(b"not an image").is_err());
        let mut bytes = Cursor::new(Vec::new());
        bytes.write_all(&png()).unwrap();
        prepare_bytes(bytes.get_ref()).unwrap();
    }
}
