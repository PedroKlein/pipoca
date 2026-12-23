// The links and files the app hands to the person's own programs.

use std::process::Command;

use tauri::{AppHandle, Manager, Url};

use crate::{Desktop, Place};

pub fn open(target: impl AsRef<std::ffi::OsStr>) -> std::io::Result<()> {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };

    Command::new(opener).arg(target).spawn().map(|_| ())
}

// Another page of a server the window is signed in to needs its cookie, which
// the person's browser doesn't have.
pub fn is_own_page(app: &AppHandle, url: &Url) -> bool {
    let desktop = app.state::<Desktop>();
    let local = desktop.running.lock().unwrap();
    let connections = desktop.connections.lock().unwrap();

    let remote = connections.iter().filter_map(|c| match &c.place {
        Place::Server { url } => Some(url),
        _ => None,
    });

    if url.scheme() == "blob" {
        return true;
    }

    local
        .values()
        .filter_map(|running| running.origin.as_ref())
        .chain(remote)
        .any(|server| serves(server, url))
}

// Previews are on subdomains of the server's host, and of localhost when it
// is this machine.
fn serves(server: &Url, url: &Url) -> bool {
    let (Some(host), Some(asked)) = (server.host_str(), url.host_str()) else {
        return false;
    };

    let host = if host == "127.0.0.1" {
        "localhost"
    } else {
        host
    };
    let asked = if asked == "127.0.0.1" {
        "localhost"
    } else {
        asked
    };

    server.port_or_known_default() == url.port_or_known_default()
        && (asked == host || asked.ends_with(&format!(".{host}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_servers_own_pages() {
        let server = Url::parse("http://127.0.0.1:7420/").unwrap();
        let own = |url: &str| serves(&server, &Url::parse(url).unwrap());

        assert!(own("http://127.0.0.1:7420/api/ext/files/raw"));
        assert!(own("http://p-1.localhost:7420/"));
        assert!(!own("http://127.0.0.1:3000/"));
        assert!(!own("https://github.com/"));
        assert!(!own("http://notlocalhost:7420/"));
    }
}
