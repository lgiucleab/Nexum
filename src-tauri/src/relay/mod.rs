//! Phone control: the desktop side of the encrypted relay between Nexum and a
//! paired phone. `crypto` seals and opens the frames both ends exchange;
//! `protocol` answers phone messages; `client` keeps the link to the relay;
//! `commands` serves the settings dialog.

pub mod client;
pub mod commands;
pub mod crypto;
pub mod protocol;
