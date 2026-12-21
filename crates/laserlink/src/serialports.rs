//! USB serial ports, whatever chip and driver they come through: WCH's CH340/CH341/CH343/CH9102, Silicon Labs'
//! CP210x, FTDI, or a board's own USB (CDC ACM). PiLight only opens the port, so the chip doesn't matter; what
//! differs is how the port is named and whether it says it's USB:
//! - macOS names the same CH340 `cu.usbserial-<location>` with Apple's driver and `cu.wchusbserial<location>` with
//!   WCH's, so a saved port stops matching when a driver is installed or removed (`same_socket`).
//! - A driver that doesn't report the USB details would hide the port from PiLight's "USB ports only" pick; ports
//!   whose names only USB serial drivers use count as USB anyway (`usb_by_name`).
//! - Ubuntu's brltty (braille displays) takes CH340s for itself, so no `ttyUSB` appears (`linux_hint`).
//! What's verified: the names below come from the drivers' documentation and makers' reports, not from every chip
//! here; community reports settle the rest.

use serde::Serialize;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct PortInfo {
    pub name: String,
    /// USB maker / product, when the port says ("USB serial" when only its name says it's USB)
    pub desc: String,
    /// USB vendor and product ids, when the driver reports them
    pub vid: Option<u16>,
    pub pid: Option<u16>,
}

/// A port that is never a laser: Bluetooth, macOS's debug console, the call-in `tty.` twins of `cu.` ports.
fn never_a_laser(name: &str) -> bool {
    name.contains("Bluetooth") || name.starts_with("/dev/tty.") || name.contains("debug-console")
}

/// Names only USB serial drivers give their ports (macOS, Linux).
pub fn usb_by_name(name: &str) -> bool {
    let base = name.rsplit('/').next().unwrap_or(name).trim_start_matches("cu.").trim_start_matches("tty.");
    ["usbserial", "wchusbserial", "usbmodem", "SLAB_USBtoUART", "ttyUSB", "ttyACM"]
        .iter()
        .any(|p| base.starts_with(p))
}

/// Every serial port that could be a laser, USB ones first.
pub fn list() -> Vec<PortInfo> {
    let mut out: Vec<PortInfo> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter(|p| !never_a_laser(&p.port_name))
        .map(|p| match p.port_type {
            serialport::SerialPortType::UsbPort(u) => {
                let desc = format!("{} {}", u.manufacturer.unwrap_or_default(), u.product.unwrap_or_default()).trim().to_string();
                PortInfo { desc: if desc.is_empty() { "USB serial".into() } else { desc }, name: p.port_name, vid: Some(u.vid), pid: Some(u.pid) }
            }
            _ => PortInfo { desc: if usb_by_name(&p.port_name) { "USB serial".into() } else { String::new() }, name: p.port_name, vid: None, pid: None },
        })
        .collect();
    out.sort_by_key(|p| p.desc.is_empty());
    out
}

/// The part of a port's name that stays put when its driver changes: macOS's USB location
/// (`cu.usbserial-1410`, `cu.wchusbserial1410` → "1410"). None when the name has no such part.
pub fn socket(name: &str) -> Option<String> {
    let base = name.rsplit('/').next().unwrap_or(name).trim_start_matches("cu.").trim_start_matches("tty.");
    let rest = ["wchusbserial", "usbserial", "usbmodem"].iter().find_map(|p| base.strip_prefix(p))?;
    let rest = rest.trim_start_matches('-');
    // FTDI's adapters name themselves by their serial number (`usbserial-A50285BI`), which also stays put
    (!rest.is_empty()).then(|| rest.to_string())
}

/// Whether two port names are the same USB socket under different drivers.
pub fn same_socket(a: &str, b: &str) -> bool {
    matches!((socket(a), socket(b)), (Some(x), Some(y)) if x == y)
}

/// Linux only: why no USB serial port shows up (or can be opened) for a laser that's plugged in, when PiLight can tell.
/// A CH340/CH341 (WCH, vendor 1a86) on USB with brltty running means brltty took it.
pub fn linux_hint() -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let usb: Vec<u16> = nusb::list_devices().ok()?.map(|d| d.vendor_id()).collect();
    let ch34x = usb.contains(&0x1a86);
    // the other usual USB serial chips: FTDI (Ruida controllers) and Silicon Labs
    let serial = ch34x || usb.contains(&0x0403) || usb.contains(&0x10c4);
    let brltty = std::fs::read_dir("/proc").ok()?.flatten().any(|e| {
        std::fs::read_to_string(e.path().join("comm")).map(|c| c.trim() == "brltty").unwrap_or(false)
    });
    let in_dialout = std::fs::read_to_string("/etc/group")
        .ok()
        .zip(std::env::var("USER").ok())
        .map(|(g, u)| g.lines().any(|l| l.starts_with("dialout:") && l.rsplit(':').next().unwrap_or("").split(',').any(|m| m == u)))
        .unwrap_or(true);
    if ch34x && brltty {
        Some("brltty".into())
    } else if serial && !in_dialout {
        Some("dialout".into())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usb_names() {
        for n in ["/dev/cu.usbserial-1410", "/dev/cu.wchusbserial1410", "/dev/cu.usbmodem14101", "/dev/cu.SLAB_USBtoUART", "/dev/ttyUSB0", "/dev/ttyACM0",
            // FTDI, with Apple's driver or FTDI's own: named by the adapter's serial number
            "/dev/cu.usbserial-A50285BI", "/dev/cu.usbserial-FT4XYZ12"] {
            assert!(usb_by_name(n), "{n}");
        }
        for n in ["/dev/ttyS0", "COM1", "/dev/cu.Bluetooth-Incoming-Port", "/dev/cu.debug-console"] {
            assert!(!usb_by_name(n), "{n}");
        }
    }

    #[test]
    fn a_driver_change_keeps_the_socket() {
        assert!(same_socket("/dev/cu.usbserial-1410", "/dev/cu.wchusbserial1410"));
        assert!(same_socket("/dev/cu.wchusbserial-1410", "/dev/cu.usbserial-1410"));
        assert!(!same_socket("/dev/cu.usbserial-1410", "/dev/cu.usbserial-1420"));
        assert!(!same_socket("COM3", "COM4"));
        assert!(!same_socket("/dev/ttyUSB0", "/dev/ttyUSB0"), "Linux numbers aren't sockets");
        assert_eq!(socket("/dev/cu.usbserial-A50285BI").as_deref(), Some("A50285BI"));
    }

    #[test]
    fn never_lasers() {
        assert!(never_a_laser("/dev/cu.Bluetooth-Incoming-Port") && never_a_laser("/dev/tty.usbserial-10") && never_a_laser("/dev/cu.debug-console"));
        assert!(!never_a_laser("/dev/cu.usbserial-10"));
    }
}
