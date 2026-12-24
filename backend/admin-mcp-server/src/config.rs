//! Start-up settings.
//!
//! [`Config::from_env`] is the only place that reads the process environment. Tests build a
//! [`Config`] in code (see [`Config::local`]) so they never depend on what the shell has set.

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr},
    time::Duration,
};

use axum::http::{Uri, uri::Authority};

/// Port the server listens on when `ADMIN_MCP_PORT` is not set.
pub const DEFAULT_PORT: u16 = 3005;
/// Where the staff API listens when `ADMIN_MCP_STAFF_API_URL` is not set.
pub const DEFAULT_STAFF_API_URL: &str = "http://127.0.0.1:3014";
/// Requests one staff key may make per minute when `ADMIN_MCP_CALLS_PER_MINUTE` is not set.
pub const DEFAULT_CALLS_PER_MINUTE: u32 = 60;
/// Upper bound for `ADMIN_MCP_CALLS_PER_MINUTE`. The limiter remembers one time stamp per call,
/// so this also bounds its memory.
pub const MAX_CALLS_PER_MINUTE: u32 = 6_000;
/// How long one request to `/mcp` may run before the server answers 504.
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

const HOST: &str = "ADMIN_MCP_HOST";
const PORT: &str = "ADMIN_MCP_PORT";
const STAFF_API_URL: &str = "ADMIN_MCP_STAFF_API_URL";
const ALLOWED_HOSTS: &str = "ADMIN_MCP_ALLOWED_HOSTS";
const ALLOWED_ORIGINS: &str = "ADMIN_MCP_ALLOWED_ORIGINS";
const CALLS_PER_MINUTE: &str = "ADMIN_MCP_CALLS_PER_MINUTE";
const ALLOW_NON_LOOPBACK: &str = "ADMIN_MCP_ALLOW_NON_LOOPBACK";

/// Every variable [`Config::from_env`] reads.
const VARIABLES: [&str; 7] = [
    HOST,
    PORT,
    STAFF_API_URL,
    ALLOWED_HOSTS,
    ALLOWED_ORIGINS,
    CALLS_PER_MINUTE,
    ALLOW_NON_LOOPBACK,
];

/// Everything the server needs to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Address to bind. Loopback unless `ADMIN_MCP_ALLOW_NON_LOOPBACK=1`.
    pub host: IpAddr,
    /// Port to bind.
    pub port: u16,
    /// Base URL of the staff API: `http://` plus a loopback IP literal, no path.
    pub staff_api_url: String,
    /// `Host` header values the MCP endpoint accepts (`host` or `host:port`). An empty list
    /// means the default list for [`Config::port`], never "accept any host".
    pub allowed_hosts: Vec<String>,
    /// `Origin` header values the MCP endpoint accepts (`scheme://host:port`). Empty means every
    /// request that carries an `Origin` header is refused; requests without one always pass.
    pub allowed_origins: Vec<String>,
    /// Requests one staff key may make per minute.
    pub calls_per_minute: u32,
    /// How long one request to `/mcp` may run before the server answers 504.
    pub request_timeout: Duration,
}

/// A setting that cannot be used, named by its environment variable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError {
    /// The environment variable at fault.
    pub variable: &'static str,
    /// What is wrong with it, in plain words.
    pub problem: String,
}

impl ConfigError {
    fn new(variable: &'static str, problem: impl Into<String>) -> Self {
        Self {
            variable,
            problem: problem.into(),
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.variable, self.problem)
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    /// The defaults for a server on `127.0.0.1:<port>`.
    pub fn local(port: u16) -> Self {
        Self {
            host: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port,
            staff_api_url: DEFAULT_STAFF_API_URL.to_owned(),
            allowed_hosts: default_allowed_hosts(port),
            allowed_origins: Vec::new(),
            calls_per_minute: DEFAULT_CALLS_PER_MINUTE,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
        }
    }

    /// Reads the `ADMIN_MCP_*` variables of this process.
    pub fn from_env() -> Result<Self, ConfigError> {
        let mut values = Vec::with_capacity(VARIABLES.len());
        for name in VARIABLES {
            match std::env::var(name) {
                Ok(value) => values.push((name, value)),
                Err(std::env::VarError::NotPresent) => {}
                Err(std::env::VarError::NotUnicode(_)) => {
                    return Err(ConfigError::new(name, "is not valid UTF-8"));
                }
            }
        }
        Self::from_lookup(|wanted| {
            values
                .iter()
                .find(|(name, _)| *name == wanted)
                .map(|(_, value)| value.clone())
        })
    }

    /// Builds the settings from any source of `ADMIN_MCP_*` values. A value that is missing or
    /// blank means "use the default".
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let setting = |name: &str| {
            lookup(name)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };

        let host = match setting(HOST) {
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
            Some(value) => value.parse::<IpAddr>().map_err(|_| {
                ConfigError::new(
                    HOST,
                    "must be an IP address such as 127.0.0.1, not a host name",
                )
            })?,
        };
        if !host.is_loopback() && setting(ALLOW_NON_LOOPBACK).as_deref() != Some("1") {
            return Err(ConfigError::new(
                HOST,
                format!(
                    "is {host}, which other machines can reach. This server is meant for \
                     127.0.0.1; set {ALLOW_NON_LOOPBACK}=1 only if that is really intended"
                ),
            ));
        }

        let port = match setting(PORT) {
            None => DEFAULT_PORT,
            Some(value) => match value.parse::<u16>() {
                Ok(port) if port != 0 => port,
                _ => {
                    return Err(ConfigError::new(
                        PORT,
                        "must be a port number from 1 to 65535",
                    ));
                }
            },
        };

        let staff_api_url = check_staff_api_url(
            setting(STAFF_API_URL)
                .as_deref()
                .unwrap_or(DEFAULT_STAFF_API_URL),
        )
        .map_err(|problem| ConfigError::new(STAFF_API_URL, problem))?;

        let allowed_hosts = match setting(ALLOWED_HOSTS) {
            None => default_allowed_hosts(port),
            Some(value) => {
                let entries = split_list(&value);
                for entry in &entries {
                    check_allowed_host(entry)
                        .map_err(|problem| ConfigError::new(ALLOWED_HOSTS, problem))?;
                }
                if entries.is_empty() {
                    default_allowed_hosts(port)
                } else {
                    entries
                }
            }
        };

        let allowed_origins = setting(ALLOWED_ORIGINS)
            .map(|value| split_list(&value))
            .unwrap_or_default();
        for entry in &allowed_origins {
            check_allowed_origin(entry)
                .map_err(|problem| ConfigError::new(ALLOWED_ORIGINS, problem))?;
        }

        let calls_per_minute = match setting(CALLS_PER_MINUTE) {
            None => DEFAULT_CALLS_PER_MINUTE,
            Some(value) => match value.parse::<u32>() {
                Ok(calls) if (1..=MAX_CALLS_PER_MINUTE).contains(&calls) => calls,
                _ => {
                    return Err(ConfigError::new(
                        CALLS_PER_MINUTE,
                        format!("must be a whole number from 1 to {MAX_CALLS_PER_MINUTE}"),
                    ));
                }
            },
        };

        Ok(Self {
            host,
            port,
            staff_api_url,
            allowed_hosts,
            allowed_origins,
            calls_per_minute,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
        })
    }

    /// The `Host` allow-list handed to the MCP transport. Never empty: the transport reads an
    /// empty list as "accept any host", which would switch off its DNS-rebinding check.
    pub fn host_allow_list(&self) -> Vec<String> {
        let entries: Vec<String> = self
            .allowed_hosts
            .iter()
            .map(|entry| entry.trim().to_owned())
            .filter(|entry| !entry.is_empty())
            .collect();
        if entries.is_empty() {
            default_allowed_hosts(self.port)
        } else {
            entries
        }
    }
}

/// The names a local client can reach this server under, with its port.
pub fn default_allowed_hosts(port: u16) -> Vec<String> {
    vec![
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        format!("[::1]:{port}"),
    ]
}

/// Accepts only `http://` plus a loopback IP literal (with an optional port) and returns it
/// without a trailing slash. The staff key travels over this hop in clear text, so it must never
/// leave the machine, and an IP literal needs no name lookup.
pub fn check_staff_api_url(value: &str) -> Result<String, String> {
    let uri: Uri = value
        .parse()
        .map_err(|_| "is not a URL; expected something like http://127.0.0.1:3014".to_owned())?;
    if uri.scheme_str() != Some("http") {
        return Err(
            "must start with http:// (the staff API is a loopback listener without TLS)".to_owned(),
        );
    }
    let Some(authority) = uri.authority() else {
        return Err("has no address; expected something like http://127.0.0.1:3014".to_owned());
    };
    if authority.as_str().contains('@') {
        return Err("must not contain a user name or password".to_owned());
    }
    let host = authority.host();
    let literal = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    let ip: IpAddr = literal.parse().map_err(|_| {
        "must use an IP address such as 127.0.0.1, not a host name such as localhost".to_owned()
    })?;
    if !ip.is_loopback() {
        return Err(format!(
            "points at {ip}, which is not this machine; only 127.0.0.1 or [::1] are accepted"
        ));
    }
    if !matches!(uri.path(), "" | "/") || uri.query().is_some() {
        return Err(
            "must not have a path or a query; the server adds the staff API paths itself"
                .to_owned(),
        );
    }
    Ok(format!("http://{authority}"))
}

fn split_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect()
}

fn check_allowed_host(entry: &str) -> Result<(), String> {
    let well_formed = !entry.contains('@') && Authority::try_from(entry).is_ok();
    if well_formed {
        Ok(())
    } else {
        Err(format!(
            "entry '{entry}' is not a host or host:port (for example 127.0.0.1:3005; IPv6 \
             addresses go in brackets)"
        ))
    }
}

/// An origin entry must be `http://` or `https://`, a host, and an explicit port or `:*`. The
/// transport would let an entry without a port match every port, which is easy to get wrong.
fn check_allowed_origin(entry: &str) -> Result<(), String> {
    let problem = |why: &str| format!("entry '{entry}' {why}");
    let Some((scheme, rest)) = entry.split_once("://") else {
        return Err(problem("needs a scheme, for example http://localhost:6274"));
    };
    if scheme != "http" && scheme != "https" {
        return Err(problem("must start with http:// or https://"));
    }
    if rest.contains(['/', '?', '#', '@']) {
        return Err(problem(
            "must be scheme://host:port with nothing after the port",
        ));
    }
    let port_problem =
        "needs a host and an explicit port or :* (for example http://localhost:6274)";
    let Some((host, port)) = split_host_and_port(rest) else {
        return Err(problem(port_problem));
    };
    let port_is_a_number = !port.is_empty()
        && port.bytes().all(|byte| byte.is_ascii_digit())
        && port.parse::<u16>().is_ok();
    if port != "*" && !port_is_a_number {
        return Err(problem(port_problem));
    }
    // The transport reads entries with this same URI parser and silently skips what it cannot
    // read, so an unreadable entry would simply never match.
    match format!("{scheme}://{host}").parse::<Uri>() {
        Ok(uri) if uri.authority().is_some() => Ok(()),
        _ => Err(problem("is not a valid origin")),
    }
}

/// Splits `host:port` at the port, keeping the brackets around an IPv6 host.
fn split_host_and_port(rest: &str) -> Option<(String, &str)> {
    if rest.starts_with('[') {
        let (open, tail) = rest.split_once(']')?;
        let port = tail.strip_prefix(':')?;
        (open.len() > 1).then(|| (format!("{open}]"), port))
    } else {
        let (host, port) = rest.split_once(':')?;
        (!host.is_empty()).then(|| (host.to_owned(), port))
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )]

    use super::*;

    fn from(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        Config::from_lookup(|wanted| {
            pairs
                .iter()
                .find(|(name, _)| name == wanted)
                .map(|(_, value)| value.clone())
        })
    }

    #[test]
    fn nothing_set_gives_the_documented_defaults() {
        let config = from(&[]).unwrap();
        assert_eq!(config, Config::local(3005));
        assert_eq!(config.host.to_string(), "127.0.0.1");
        assert_eq!(config.staff_api_url, "http://127.0.0.1:3014");
        assert_eq!(
            config.allowed_hosts,
            ["127.0.0.1:3005", "localhost:3005", "[::1]:3005"]
        );
        assert!(config.allowed_origins.is_empty());
        assert_eq!(config.calls_per_minute, 60);
        assert_eq!(config.request_timeout, Duration::from_secs(30));
    }

    #[test]
    fn blank_values_mean_the_default_and_never_switch_a_check_off() {
        let config = from(&[
            (HOST, " "),
            (PORT, ""),
            (STAFF_API_URL, "  "),
            (ALLOWED_HOSTS, "   "),
            (ALLOWED_ORIGINS, ""),
            (CALLS_PER_MINUTE, " "),
        ])
        .unwrap();
        assert_eq!(config, Config::local(3005));

        let only_commas = from(&[(PORT, "3905"), (ALLOWED_HOSTS, " , ,")]).unwrap();
        assert_eq!(only_commas.allowed_hosts, default_allowed_hosts(3905));
    }

    #[test]
    fn the_default_allowed_hosts_follow_the_port() {
        let config = from(&[(PORT, "3905")]).unwrap();
        assert_eq!(
            config.allowed_hosts,
            ["127.0.0.1:3905", "localhost:3905", "[::1]:3905"]
        );
    }

    #[test]
    fn lists_are_split_on_commas_and_trimmed() {
        let config = from(&[
            (
                ALLOWED_HOSTS,
                " admin.example.com , 127.0.0.1:3005,[::1]:3005 ",
            ),
            (
                ALLOWED_ORIGINS,
                "http://localhost:6274, https://tools.example.com:*",
            ),
        ])
        .unwrap();
        assert_eq!(
            config.allowed_hosts,
            ["admin.example.com", "127.0.0.1:3005", "[::1]:3005"]
        );
        assert_eq!(
            config.allowed_origins,
            ["http://localhost:6274", "https://tools.example.com:*"]
        );
    }

    #[test]
    fn an_empty_host_list_built_in_code_still_gives_the_default_allow_list() {
        let mut config = Config::local(4100);
        config.allowed_hosts = vec![String::new(), "  ".to_owned()];
        assert_eq!(config.host_allow_list(), default_allowed_hosts(4100));
        config.allowed_hosts.clear();
        assert_eq!(config.host_allow_list(), default_allowed_hosts(4100));
        config.allowed_hosts = vec![" admin.example.com ".to_owned()];
        assert_eq!(config.host_allow_list(), ["admin.example.com"]);
    }

    #[test]
    fn a_non_loopback_host_needs_the_explicit_override() {
        let refused = from(&[(HOST, "0.0.0.0")]).unwrap_err();
        assert_eq!(refused.variable, HOST);
        assert!(refused.problem.contains(ALLOW_NON_LOOPBACK), "{refused}");

        assert_eq!(from(&[(HOST, "192.168.1.20")]).unwrap_err().variable, HOST);
        assert_eq!(
            from(&[(HOST, "0.0.0.0"), (ALLOW_NON_LOOPBACK, "true")])
                .unwrap_err()
                .variable,
            HOST
        );

        let allowed = from(&[(HOST, "0.0.0.0"), (ALLOW_NON_LOOPBACK, "1")]).unwrap();
        assert_eq!(allowed.host.to_string(), "0.0.0.0");
        // Still only the loopback names: a public name has to be listed on purpose.
        assert_eq!(allowed.allowed_hosts, default_allowed_hosts(3005));

        assert_eq!(from(&[(HOST, "::1")]).unwrap().host.to_string(), "::1");
        assert_eq!(
            from(&[(HOST, "127.0.0.2")]).unwrap().host.to_string(),
            "127.0.0.2"
        );
        assert_eq!(from(&[(HOST, "localhost")]).unwrap_err().variable, HOST);
    }

    #[test]
    fn the_port_must_be_a_real_port() {
        assert_eq!(from(&[(PORT, "3905")]).unwrap().port, 3905);
        for bad in ["0", "65536", "-1", "http", "30 05"] {
            assert_eq!(from(&[(PORT, bad)]).unwrap_err().variable, PORT, "{bad}");
        }
    }

    #[test]
    fn the_staff_api_url_must_be_plain_http_on_a_loopback_ip() {
        for good in [
            ("http://127.0.0.1:3014", "http://127.0.0.1:3014"),
            ("http://127.0.0.1:3014/", "http://127.0.0.1:3014"),
            ("http://127.0.0.1", "http://127.0.0.1"),
            ("http://[::1]:3014", "http://[::1]:3014"),
            ("http://127.0.0.9:43001", "http://127.0.0.9:43001"),
        ] {
            assert_eq!(
                check_staff_api_url(good.0).as_deref(),
                Ok(good.1),
                "{}",
                good.0
            );
        }
        for bad in [
            "https://127.0.0.1:3014",
            "http://localhost:3014",
            "http://staff.example.com",
            "http://10.0.0.5:3014",
            "http://0.0.0.0:3014",
            "http://[::ffff:10.0.0.5]:3014",
            "http://user:secret@127.0.0.1:3014",
            "http://127.0.0.1:3014/staff/v1",
            "http://127.0.0.1:3014/?debug=1",
            "127.0.0.1:3014",
            "ftp://127.0.0.1",
            "http://",
            "not a url",
        ] {
            assert!(check_staff_api_url(bad).is_err(), "{bad} should be refused");
            assert_eq!(
                from(&[(STAFF_API_URL, bad)]).unwrap_err().variable,
                STAFF_API_URL,
                "{bad}"
            );
        }
    }

    #[test]
    fn allowed_host_entries_must_be_authorities() {
        for bad in [
            "http://localhost:3005",
            "localhost/mcp",
            "user@localhost",
            "::1",
        ] {
            assert_eq!(
                from(&[(ALLOWED_HOSTS, bad)]).unwrap_err().variable,
                ALLOWED_HOSTS,
                "{bad}"
            );
        }
    }

    #[test]
    fn allowed_origin_entries_need_a_scheme_and_a_port() {
        for good in [
            "http://localhost:6274",
            "http://127.0.0.1:6274",
            "http://[::1]:6274",
            "https://tools.example.com:443",
            "http://localhost:*",
            "http://[::1]:*",
        ] {
            assert_eq!(check_allowed_origin(good), Ok(()), "{good}");
        }
        for bad in [
            "localhost:6274",
            "http://localhost",
            "http://[::1]",
            "https://tools.example.com",
            "http://localhost:6274/",
            "http://localhost:6274/path",
            "http://user@localhost:6274",
            "http://:6274",
            "http://[]:6274",
            "http://localhost:",
            "http://localhost:port",
            "http://localhost:+80",
            "http://localhost:99999",
            "http://localhost:6274:*",
            "ws://localhost:6274",
            "null",
            "*",
        ] {
            assert!(
                check_allowed_origin(bad).is_err(),
                "{bad} should be refused"
            );
            assert_eq!(
                from(&[(ALLOWED_ORIGINS, bad)]).unwrap_err().variable,
                ALLOWED_ORIGINS,
                "{bad}"
            );
        }
    }

    #[test]
    fn calls_per_minute_has_sane_bounds() {
        assert_eq!(
            from(&[(CALLS_PER_MINUTE, "120")]).unwrap().calls_per_minute,
            120
        );
        assert_eq!(
            from(&[(CALLS_PER_MINUTE, "6000")])
                .unwrap()
                .calls_per_minute,
            6000
        );
        for bad in ["0", "6001", "-5", "many", "1.5"] {
            assert_eq!(
                from(&[(CALLS_PER_MINUTE, bad)]).unwrap_err().variable,
                CALLS_PER_MINUTE,
                "{bad}"
            );
        }
    }

    #[test]
    fn an_error_names_the_variable_and_the_problem() {
        let error = from(&[(PORT, "seventy")]).unwrap_err();
        assert_eq!(
            error.to_string(),
            "ADMIN_MCP_PORT must be a port number from 1 to 65535"
        );
    }
}
