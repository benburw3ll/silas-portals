// The hub's address: what the owner typed, made into one origin, and the one rule for what the
// app may reach. HTTPS with certificate checks everywhere, except a loopback hub (a dev core on
// this machine, and the tests), which may be plain HTTP.
use url::Url;

#[derive(Clone, Debug, PartialEq)]
pub struct Hub {
    origin: Url,
}

impl Hub {
    /// Reads an address such as `hub.example.test`, `https://hub.example.test/hub.html` or
    /// `http://127.0.0.1:4321`. With no scheme, a loopback host gets `http://` and any other
    /// `https://`. Paths, queries and credentials are dropped; plain HTTP to anything but a
    /// loopback host is refused.
    pub fn parse(input: &str) -> Result<Hub, String> {
        let text = input.trim();
        if text.is_empty() {
            return Err("Type the hub's address.".into());
        }
        let with_scheme = if text.contains("://") {
            text.to_string()
        } else {
            let probe = Url::parse(&format!("http://{text}"))
                .map_err(|_| format!("\"{text}\" is not a hub address."))?;
            let scheme = if is_loopback(&probe) { "http" } else { "https" };
            format!("{scheme}://{text}")
        };
        let url =
            Url::parse(&with_scheme).map_err(|_| format!("\"{text}\" is not a hub address."))?;
        if url.host_str().is_none_or(str::is_empty) {
            return Err(format!("\"{text}\" has no host name."));
        }
        match url.scheme() {
            "https" => {}
            "http" if is_loopback(&url) => {}
            "http" => {
                return Err(
                    "The hub must be reached over HTTPS (plain HTTP only for this machine).".into(),
                );
            }
            other => return Err(format!("A hub address can't start with {other}://.")),
        }
        let origin = Url::parse(&url.origin().ascii_serialization())
            .map_err(|_| format!("\"{text}\" is not a hub address."))?;
        Ok(Hub { origin })
    }

    /// `https://hub.example.test`, with no trailing slash: the page's `coreUrl`.
    pub fn origin(&self) -> String {
        self.origin.origin().ascii_serialization()
    }

    /// The hub's URL for a path that starts with `/`.
    pub fn at(&self, path: &str) -> String {
        format!("{}{path}", self.origin())
    }

    /// The hub window may go only to the hub's own origin: same scheme, host and port.
    pub fn allows(&self, url: &Url) -> bool {
        url.origin() == self.origin.origin()
    }

    pub fn is_loopback(&self) -> bool {
        is_loopback(&self.origin)
    }
}

fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_made_into_one_origin() {
        let cases = [
            ("hub.example.test", "https://hub.example.test"),
            (
                "  https://hub.example.test/hub.html?x=1#y ",
                "https://hub.example.test",
            ),
            (
                "https://zorbulon@hub.example.test:8443/",
                "https://hub.example.test:8443",
            ),
            ("HTTPS://Hub.Example.Test", "https://hub.example.test"),
            ("127.0.0.1:4321", "http://127.0.0.1:4321"),
            ("http://localhost:4321/v1", "http://localhost:4321"),
            ("http://[::1]:4321", "http://[::1]:4321"),
        ];
        for (input, origin) in cases {
            assert_eq!(Hub::parse(input).unwrap().origin(), origin, "{input}");
        }
    }

    #[test]
    fn plain_http_is_refused_off_this_machine() {
        assert!(
            Hub::parse("http://hub.example.test")
                .unwrap_err()
                .contains("HTTPS")
        );
        assert!(Hub::parse("http://10.0.0.7:4321").is_err());
        assert!(Hub::parse("ftp://hub.example.test").is_err());
        assert!(Hub::parse("").is_err());
        assert!(Hub::parse("https://").is_err());
    }

    #[test]
    fn only_the_hubs_origin_may_be_visited() {
        let hub = Hub::parse("https://hub.example.test").unwrap();
        let ok = |s: &str| hub.allows(&Url::parse(s).unwrap());
        assert!(ok("https://hub.example.test/hub.html#/settings"));
        assert!(ok("https://hub.example.test:443/v1/health"));
        assert!(!ok("http://hub.example.test/hub.html"));
        assert!(!ok("https://hub.example.test:8443/hub.html"));
        assert!(!ok("https://evil.example.test/hub.html"));
        assert!(!ok("https://hub.example.test.evil.example.test/"));
        assert!(!ok("about:blank"));
        assert!(!ok("file:///etc/hosts"));
    }
}
