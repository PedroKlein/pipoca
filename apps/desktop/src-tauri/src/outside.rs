// What the app hands to the rest of the machine: links and files to the
// person's own programs, and a clean environment to what it starts.

use std::{path::Path, process::Command};

use tauri::{AppHandle, Manager, Url};

use crate::{Desktop, Place};

pub fn open(target: impl AsRef<std::ffi::OsStr>) -> std::io::Result<()> {
    let mut command = Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });

    clean(&mut command);
    command.arg(target).spawn().map(|_| ())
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

// An AppImage points variables such as PYTHONHOME and LD_LIBRARY_PATH into
// itself, for the app alone. A Session's own programs break on them.
pub fn clean(command: &mut Command) {
    let Some(app_dir) = std::env::var("APPDIR").ok().filter(|dir| !dir.is_empty()) else {
        return;
    };

    for (name, value) in std::env::vars_os() {
        let Some(value) = value.to_str() else {
            continue;
        };

        match without(value, &app_dir) {
            Some(kept) if kept.is_empty() => {
                command.env_remove(name);
            }
            Some(kept) => {
                command.env(name, kept);
            }
            None => {}
        }
    }
}

// The entries of a variable that point outside the folder, or None when all
// of them do.
fn without(value: &str, folder: &str) -> Option<String> {
    value
        .split(':')
        .any(|e| Path::new(e).starts_with(folder))
        .then(|| {
            value
                .split(':')
                .filter(|entry| !entry.is_empty() && !Path::new(entry).starts_with(folder))
                .collect::<Vec<_>>()
                .join(":")
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_what_points_into_the_app() {
        let app = "/tmp/.mount_Pipoca";

        assert_eq!(without("/tmp/.mount_Pipoca/usr/", app), Some(String::new()));
        assert_eq!(
            without("/tmp/.mount_Pipoca/usr/lib:/opt/lib:", app),
            Some("/opt/lib".to_owned())
        );
        assert_eq!(without("/usr/bin:/bin", app), None);
        assert_eq!(without("/tmp/.mount_Pipoca2/usr", app), None);
    }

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
