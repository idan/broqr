//! Local DNS-SD printer discovery and address refresh. No subnet scan or
//! Brother/Bonjour driver is required. Connectivity means TCP reachability,
//! not verification of tape, cover, or print completion.

use std::{
    collections::{HashMap, HashSet},
    net::{SocketAddr, SocketAddrV6},
    thread,
    time::{Duration, Instant},
};

use broqr_core::{check_printer, NetworkOptions, PrinterAddress};
use mdns_sd::{
    instance_name_unescaped, HostnameResolutionEvent, ResolvedService, ScopedIp, ServiceDaemon,
    ServiceEvent,
};
use serde::Serialize;

const TYPES: [&str; 3] = [
    "_pdl-datastream._tcp.local.",
    "_printer._tcp.local.",
    "_ipp._tcp.local.",
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPrinter {
    pub id: String,
    pub name: String,
    pub address: String,
    pub hostname: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Connection {
    pub address: String,
}

struct Daemon(ServiceDaemon);
impl Daemon {
    fn new() -> Result<Self, String> {
        log::debug!("Starting mDNS daemon");
        let daemon = ServiceDaemon::new().map_err(|e| {
            log::error!("Could not start mDNS: {e}");
            format!("Could not start printer discovery: {e}")
        })?;
        if let Ok(status) = daemon.status() {
            if let Ok(status) = status.recv_timeout(Duration::from_millis(250)) {
                log::debug!("mDNS setup: {status:?}");
            }
        }
        Ok(Self(daemon))
    }
}
impl Drop for Daemon {
    fn drop(&mut self) {
        if let Ok(done) = self.0.shutdown() {
            let _ = done.recv_timeout(Duration::from_secs(1));
        }
    }
}

pub fn validate_hostname(hostname: &str) -> Result<String, String> {
    let host = format!(
        "{}.",
        hostname.trim().trim_end_matches('.').to_ascii_lowercase()
    );
    if host.len() > 253
        || !host.ends_with(".local.")
        || host == "local."
        || host.split('.').filter(|part| !part.is_empty()).any(|part| {
            part.len() > 63
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
        || host.contains("..")
    {
        return Err("The saved printer hostname is invalid. Enter its IP address again.".into());
    }
    Ok(host)
}

fn endpoint(ip: &ScopedIp, port: u16) -> Option<SocketAddr> {
    let addr = ip.to_ip_addr();
    if port == 0 || addr.is_unspecified() || addr.is_multicast() || addr.is_loopback() {
        return None;
    }
    match ip {
        ScopedIp::V6(v6) if v6.addr().is_unicast_link_local() => {
            let index = v6.scope_id().index;
            (index != 0).then(|| SocketAddr::V6(SocketAddrV6::new(*v6.addr(), port, 0, index)))
        }
        _ => Some(SocketAddr::new(addr, port)),
    }
}

fn endpoints(addresses: &HashSet<ScopedIp>, port: u16) -> Vec<SocketAddr> {
    let mut result: Vec<_> = addresses
        .iter()
        .filter_map(|ip| endpoint(ip, port))
        .collect();
    result.sort_by_key(|addr| (!addr.is_ipv4(), *addr));
    result.dedup();
    result
}

fn display_address(addr: SocketAddr) -> String {
    let unscoped = match addr {
        SocketAddr::V4(_) => true,
        SocketAddr::V6(v6) => v6.scope_id() == 0,
    };
    if addr.port() == 9100 && unscoped {
        addr.ip().to_string()
    } else {
        addr.to_string()
    }
}

fn candidate(service: &ResolvedService) -> Option<(bool, DiscoveredPrinter)> {
    let description = format!(
        "{} {}",
        service.fullname,
        service
            .get_properties()
            .iter()
            .map(|p| p.val_str())
            .collect::<Vec<_>>()
            .join(" ")
    );
    let model: String = description
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    if !model.contains("ql810w") {
        return None;
    }
    let hostname = validate_hostname(service.get_hostname()).ok()?;
    let raw = service.ty_domain.eq_ignore_ascii_case(TYPES[0]);
    // LPR and IPP advertisements identify a printer, but their ports are not
    // Brother raster endpoints. Only a raw-service advertisement supplies its port.
    let port = if raw { service.get_port() } else { 9100 };
    let address = endpoints(service.get_addresses(), port)
        .into_iter()
        .find(|addr| addr.to_string().parse::<PrinterAddress>().is_ok())?;
    Some((
        raw,
        DiscoveredPrinter {
            id: hostname.clone(),
            name: instance_name_unescaped(service.get_fullname()),
            address: display_address(address),
            hostname,
        },
    ))
}

fn remember(found: &mut HashMap<String, (bool, DiscoveredPrinter)>, service: &ResolvedService) {
    if let Some((raw, printer)) = candidate(service) {
        let replace = found
            .get(&printer.id)
            .is_none_or(|(existing_raw, existing)| {
                (raw && !existing_raw)
                    || (raw == *existing_raw && printer.address < existing.address)
            });
        if replace {
            found.insert(printer.id.clone(), (raw, printer));
        }
    }
}

/// Browse only standard printer service types; do not probe every host.
pub fn discover(wait: Duration) -> Result<Vec<DiscoveredPrinter>, String> {
    log::info!("Printer discovery started, timeout {wait:?}");
    match if_addrs::get_if_addrs() {
        Ok(interfaces) => {
            for interface in interfaces {
                log::debug!(
                    "Interface {}: address={}, index={:?}, status={:?}",
                    interface.name,
                    interface.ip(),
                    interface.index,
                    interface.oper_status
                );
            }
        }
        Err(error) => log::warn!("Could not enumerate interfaces: {error}"),
    }
    let daemon = Daemon::new()?;
    let receivers: Vec<_> = TYPES
        .iter()
        .map(|ty| daemon.0.browse(ty))
        .collect::<Result<_, _>>()
        .map_err(|e| format!("Could not search for printers: {e}"))?;
    let deadline = Instant::now() + wait;
    let mut found = HashMap::new();
    while Instant::now() < deadline {
        for receiver in &receivers {
            for event in receiver.try_iter().take(128) {
                match event {
                    ServiceEvent::ServiceFound(ty, name) => {
                        log::debug!("mDNS service found: {ty}, {name}")
                    }
                    ServiceEvent::ServiceResolved(service) => {
                        log::debug!(
                            "mDNS service resolved: {}, host={}, port={}, addresses={:?}",
                            service.fullname,
                            service.host,
                            service.port,
                            service.addresses
                        );
                        remember(&mut found, &service);
                    }
                    _ => {}
                }
            }
        }
        thread::sleep(Duration::from_millis(20));
    }
    for ty in TYPES {
        let _ = daemon.0.stop_browse(ty);
    }
    let mut printers: Vec<_> = found.into_values().map(|(_, printer)| printer).collect();
    printers.sort_by(|a, b| (&a.name, &a.address).cmp(&(&b.name, &b.address)));
    log::info!(
        "Printer discovery finished: {} matching printer(s)",
        printers.len()
    );
    Ok(printers)
}

fn resolve(hostname: &str, port: u16, wait: Duration) -> Result<Vec<SocketAddr>, String> {
    let hostname = validate_hostname(hostname)?;
    log::debug!("Resolving printer hostname {hostname}, timeout {wait:?}");
    let daemon = Daemon::new()?;
    let receiver = daemon
        .0
        .resolve_hostname(&hostname, Some(wait.as_millis() as u64))
        .map_err(|e| format!("Could not resolve the printer: {e}"))?;
    let deadline = Instant::now() + wait;
    while let Ok(event) = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
    {
        if let HostnameResolutionEvent::AddressesFound(_, addresses) = event {
            let result = endpoints(&addresses, port);
            if !result.is_empty() {
                log::debug!("Resolved {hostname}: {result:?}");
                let _ = daemon.0.stop_resolve_hostname(&hostname);
                return Ok(result);
            }
        }
        if Instant::now() >= deadline {
            break;
        }
    }
    let _ = daemon.0.stop_resolve_hostname(&hostname);
    log::warn!("No addresses resolved for {hostname}");
    Ok(Vec::new())
}

/// Refresh a saved .local hostname when available, then check the raw printing
/// endpoint without sending any raster commands. Fall back to its last IP if
/// multicast discovery is temporarily unavailable.
pub fn test_connection(address: &str, hostname: Option<&str>) -> Result<Connection, String> {
    let parsed = address
        .parse::<PrinterAddress>()
        .map_err(|e| e.to_string())?;
    let original = parsed.socket_addr();
    let mut candidates = if let Some(hostname) = hostname.filter(|host| !host.is_empty()) {
        validate_hostname(hostname)?;
        match resolve(hostname, original.port(), Duration::from_millis(1200)) {
            Ok(addresses) => addresses,
            Err(error) => {
                log::warn!("Hostname resolution failed: {error}; falling back to last IP");
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    if !candidates.contains(&original) {
        candidates.push(original);
    }
    let mut last_error = None;
    for candidate in candidates.into_iter().take(4) {
        let Ok(address) = candidate.to_string().parse::<PrinterAddress>() else {
            continue;
        };
        let options = NetworkOptions {
            connect_timeout: Duration::from_secs(2),
            ..NetworkOptions::default()
        };
        match check_printer(address, options) {
            Ok(_) => {
                return Ok(Connection {
                    address: display_address(candidate),
                })
            }
            Err(error) => last_error = Some(error.to_string()),
        }
    }
    Err(last_error.unwrap_or_else(|| "Printer unavailable".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use mdns_sd::ServiceInfo;
    use std::{
        io::Read,
        net::{IpAddr, TcpListener},
    };

    fn service(ty: &str, model: &str, host: &str, port: u16) -> ResolvedService {
        ServiceInfo::new(
            ty,
            "Returns printer",
            host,
            "192.168.1.50",
            port,
            &[("ty", model)][..],
        )
        .unwrap()
        .as_resolved_service()
    }

    #[test]
    fn filters_models_and_converts_lpr_to_raw_port() {
        let printer = candidate(&service(TYPES[1], "Brother QL-810W", "BRW123.local.", 515))
            .unwrap()
            .1;
        assert_eq!(printer.name, "Returns printer");
        assert_eq!(printer.address, "192.168.1.50");
        assert_eq!(printer.hostname, "brw123.local.");
        assert!(candidate(&service(
            TYPES[0],
            "Brother QL-820NWB",
            "brw123.local.",
            9100
        ))
        .is_none());
        assert!(candidate(&service(TYPES[0], "Office LaserJet", "laser.local.", 9100)).is_none());
        assert_eq!(
            candidate(&service(TYPES[0], "QL-810W", "brw123.local.", 9200))
                .unwrap()
                .1
                .address,
            "192.168.1.50:9200"
        );
    }

    #[test]
    fn deduplicates_services_and_prefers_advertised_raw_port() {
        let mut found = HashMap::new();
        remember(
            &mut found,
            &service(TYPES[1], "Brother QL-810W", "BRW123.local.", 515),
        );
        remember(
            &mut found,
            &service(TYPES[0], "Brother QL-810W", "brw123.local.", 9200),
        );
        remember(
            &mut found,
            &service(TYPES[2], "Brother QL-810W", "brw123.local.", 631),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found["brw123.local."].1.address, "192.168.1.50:9200");
    }

    #[test]
    fn checks_local_endpoint_without_sending_commands() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            assert_eq!(stream.read(&mut [0; 1]).unwrap(), 0);
        });
        assert_eq!(test_connection(&address, None).unwrap().address, address);
        server.join().unwrap();
    }

    #[test]
    fn failed_connection_retains_the_socket_error_for_diagnostics() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        drop(listener);
        let error = test_connection(&address, None).unwrap_err();
        assert!(error.contains("Could not connect to"));
        assert!(error.contains(&address));
        assert_ne!(error, "Printer unavailable");
    }

    #[test]
    #[ignore = "requires multicast on the local network; run explicitly for a discovery smoke test"]
    fn multicast_smoke_discovers_and_refreshes_a_mock_printer() {
        let publisher = Daemon::new().unwrap();
        let listener = TcpListener::bind("0.0.0.0:0").unwrap();
        let hostname = format!("broqr-smoke-{}.local.", std::process::id());
        let service = ServiceInfo::new(
            TYPES[0],
            "BroQR mock QL-810W",
            &hostname,
            (),
            listener.local_addr().unwrap().port(),
            &[("ty", "Brother QL-810W")][..],
        )
        .unwrap()
        .enable_addr_auto();
        publisher.0.register(service).unwrap();
        let printers = discover(Duration::from_secs(5)).unwrap();
        let printer = printers
            .iter()
            .find(|printer| printer.hostname == hostname)
            .expect("the mock printer should be discoverable via local multicast");
        // Give the resolver a stale IP; it must find the real address from .local.
        let stale = format!("192.0.2.1:{}", listener.local_addr().unwrap().port());
        let connected = test_connection(&stale, Some(&hostname)).unwrap();
        assert_eq!(connected.address, printer.address);
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        assert_eq!(socket.read(&mut [0; 1]).unwrap(), 0);
    }

    #[test]
    fn validates_hostnames_and_addresses_without_network_access() {
        assert_eq!(
            validate_hostname(" BRW123.local ").unwrap(),
            "brw123.local."
        );
        for bad in [
            "",
            "local.",
            "example.com",
            "https://printer.local",
            "bad..local",
            "bad name.local",
        ] {
            assert!(validate_hostname(bad).is_err(), "{bad}");
        }
        assert!(test_connection("not an address", None).is_err());
    }

    #[test]
    fn prefers_ipv4_and_ignores_unusable_advertised_addresses() {
        let addrs = [
            "2001:db8::1",
            "192.168.1.50",
            "0.0.0.0",
            "127.0.0.1",
            "ff02::1",
        ]
        .into_iter()
        .map(|s| ScopedIp::from(s.parse::<IpAddr>().unwrap()))
        .collect();
        let endpoints = endpoints(&addrs, 9100);
        assert_eq!(endpoints.len(), 2);
        assert!(endpoints[0].is_ipv4());
        assert_eq!(display_address(endpoints[1]), "2001:db8::1");
    }
}
