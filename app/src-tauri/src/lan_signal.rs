//! LAN signaling: the host app runs the Strata signaling protocol (server/shared/protocol.ts) on its local
//! network address, so sessions work with no internet. One thread per socket; a room holds at most 16.

use std::collections::HashMap;
use std::io;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tungstenite::{Message, accept};

pub const ROOM_LIMIT: usize = 16;
const CODE_TTL: Duration = Duration::from_secs(24 * 3600);
/// Invite codes one connection may hold at once.
const MAX_CODES: usize = 16;
const TICK: Duration = Duration::from_millis(30);

#[derive(Default)]
struct State {
    rooms: HashMap<String, HashMap<String, Sender<String>>>,
    /// code -> (token, owner connection, put at)
    codes: HashMap<String, (String, u64, Instant)>,
}

pub struct LanServer {
    pub port: u16,
    stop: Arc<AtomicBool>,
}

impl LanServer {
    /// Listens on every interface; port 0 picks a free one.
    pub fn start(port: u16) -> io::Result<LanServer> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let state = Arc::new(Mutex::new(State::default()));
        let ids = Arc::new(AtomicU64::new(0));
        let flag = stop.clone();
        std::thread::spawn(move || {
            while !flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let (state, flag, id) = (
                            state.clone(),
                            flag.clone(),
                            ids.fetch_add(1, Ordering::Relaxed),
                        );
                        std::thread::spawn(move || serve(stream, state, flag, id));
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(TICK),
                    Err(_) => std::thread::sleep(TICK),
                }
            }
        });
        Ok(LanServer { port, stop })
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl Drop for LanServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn str_of<'a>(v: &'a Value, k: &str, max: usize) -> Option<&'a str> {
    v.get(k)?
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max)
}

fn serve(stream: TcpStream, state: Arc<Mutex<State>>, stop: Arc<AtomicBool>, id: u64) {
    let _ = stream.set_nonblocking(false);
    let Ok(mut ws) = accept(stream) else { return };
    let _ = ws.get_ref().set_read_timeout(Some(TICK));
    let (tx, rx) = channel::<String>();
    let mut joined: Option<(String, String)> = None;
    'conn: while !stop.load(Ordering::Relaxed) {
        match ws.read() {
            Ok(Message::Text(t)) => {
                let Ok(m) = serde_json::from_str::<Value>(&t) else {
                    continue;
                };
                let mut st = state.lock().unwrap();
                match m.get("t").and_then(Value::as_str) {
                    Some("join") if joined.is_none() => {
                        let (Some(room), Some(peer)) =
                            (str_of(&m, "room", 64), str_of(&m, "peer", 64))
                        else {
                            continue;
                        };
                        let members = st.rooms.entry(room.to_string()).or_default();
                        if members.len() >= ROOM_LIMIT && !members.contains_key(peer) {
                            drop(st);
                            let _ = ws.send(Message::text(json!({"t": "full"}).to_string()));
                            break 'conn;
                        }
                        let ids: Vec<&String> =
                            members.keys().filter(|k| k.as_str() != peer).collect();
                        let _ = tx.send(json!({"t": "peers", "ids": ids}).to_string());
                        let hi = json!({"t": "joined", "id": peer}).to_string();
                        for (k, s) in members.iter() {
                            if k != peer {
                                let _ = s.send(hi.clone());
                            }
                        }
                        members.insert(peer.to_string(), tx.clone());
                        joined = Some((room.to_string(), peer.to_string()));
                    }
                    Some("signal") => {
                        let (Some((room, me)), Some(to)) = (&joined, str_of(&m, "to", 64)) else {
                            continue;
                        };
                        if let Some(s) = st.rooms.get(room).and_then(|r| r.get(to)) {
                            let _ = s.send(
                                json!({"t": "signal", "from": me, "data": m.get("data")})
                                    .to_string(),
                            );
                        }
                    }
                    Some("code-put") if joined.is_some() => {
                        let (Some(code), Some(token)) =
                            (str_of(&m, "code", 16), str_of(&m, "token", 4096))
                        else {
                            continue;
                        };
                        let held = st.codes.get(code).map(|c| (c.1, c.2.elapsed()));
                        if matches!(held, Some((o, age)) if o != id && age <= CODE_TTL) {
                            continue; // another connection's live code
                        }
                        if held.is_none_or(|(o, _)| o != id)
                            && st.codes.values().filter(|c| c.1 == id).count() >= MAX_CODES
                        {
                            continue;
                        }
                        st.codes
                            .insert(code.to_string(), (token.to_string(), id, Instant::now()));
                    }
                    Some("code-get") => {
                        let Some(code) = str_of(&m, "code", 16) else {
                            continue;
                        };
                        let token = st
                            .codes
                            .get(code)
                            .filter(|c| c.2.elapsed() <= CODE_TTL)
                            .map(|c| c.0.clone());
                        let _ =
                            tx.send(json!({"t": "code", "code": code, "token": token}).to_string());
                    }
                    Some("turn") => {
                        let _ = tx.send(json!({"t": "turn", "iceServers": []}).to_string());
                    }
                    _ => {}
                }
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) => {}
            Err(_) => break,
        }
        while let Ok(out) = rx.try_recv() {
            if ws.send(Message::text(out)).is_err() {
                break 'conn;
            }
        }
    }
    let mut st = state.lock().unwrap();
    st.codes.retain(|_, c| c.1 != id);
    if let Some((room, peer)) = joined
        && let Some(members) = st.rooms.get_mut(&room)
    {
        members.remove(&peer);
        let bye = json!({"t": "left", "id": peer}).to_string();
        for s in members.values() {
            let _ = s.send(bye.clone());
        }
        if members.is_empty() {
            st.rooms.remove(&room);
        }
    }
}

/// This device's address on its local network (the interface of the default route), or loopback.
pub fn lan_ip() -> std::net::IpAddr {
    let probe = || -> io::Result<std::net::IpAddr> {
        let s = std::net::UdpSocket::bind("0.0.0.0:0")?;
        s.connect("192.0.2.1:9")?; // TEST-NET address: picks a route, sends nothing
        Ok(s.local_addr()?.ip())
    };
    probe().unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST))
}

/// The running LAN server, if a hosted session started one.
#[derive(Default)]
pub struct LanState(pub Mutex<Option<LanServer>>);

/// Starts LAN signaling (port 8787, or any free port) and returns its `ws://<lan ip>:<port>/ws` address.
#[tauri::command]
pub fn lan_signal_start(state: tauri::State<'_, LanState>) -> Result<String, String> {
    let mut s = state.0.lock().unwrap();
    if s.is_none() {
        *s = Some(
            LanServer::start(8787)
                .or_else(|_| LanServer::start(0))
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(format!("ws://{}:{}/ws", lan_ip(), s.as_ref().unwrap().port))
}

#[tauri::command]
pub fn lan_signal_stop(state: tauri::State<'_, LanState>) {
    state.0.lock().unwrap().take();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::net::TcpStream;
    use std::time::Duration;
    use tungstenite::{Message, WebSocket, connect};

    type Ws = WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

    fn client(port: u16) -> Ws {
        let (ws, _) = connect(format!("ws://127.0.0.1:{port}/ws?room=r")).unwrap();
        if let tungstenite::stream::MaybeTlsStream::Plain(s) = ws.get_ref() {
            s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        }
        ws
    }

    fn send(ws: &mut Ws, v: Value) {
        ws.send(Message::text(v.to_string())).unwrap();
    }

    fn recv(ws: &mut Ws) -> Value {
        loop {
            if let Message::Text(t) = ws.read().unwrap() {
                return serde_json::from_str(&t).unwrap();
            }
        }
    }

    #[test]
    fn relays_a_signal_between_two_clients() {
        let s = LanServer::start(0).unwrap();
        let mut a = client(s.port);
        let mut b = client(s.port);
        send(&mut a, json!({"t": "join", "room": "r", "peer": "a"}));
        assert_eq!(recv(&mut a), json!({"t": "peers", "ids": []}));
        send(&mut b, json!({"t": "join", "room": "r", "peer": "b"}));
        assert_eq!(recv(&mut b), json!({"t": "peers", "ids": ["a"]}));
        assert_eq!(recv(&mut a), json!({"t": "joined", "id": "b"}));
        send(
            &mut b,
            json!({"t": "signal", "to": "a", "data": {"sdp": 1}}),
        );
        assert_eq!(
            recv(&mut a),
            json!({"t": "signal", "from": "b", "data": {"sdp": 1}})
        );
        drop(b);
        assert_eq!(recv(&mut a), json!({"t": "left", "id": "b"}));
        s.stop();
    }

    #[test]
    fn the_17th_socket_gets_full() {
        let s = LanServer::start(0).unwrap();
        let mut keep = vec![];
        for i in 0..ROOM_LIMIT {
            let mut c = client(s.port);
            send(
                &mut c,
                json!({"t": "join", "room": "r", "peer": format!("p{i}")}),
            );
            recv(&mut c);
            keep.push(c);
        }
        let mut late = client(s.port);
        send(&mut late, json!({"t": "join", "room": "r", "peer": "late"}));
        assert_eq!(recv(&mut late), json!({"t": "full"}));
        s.stop();
    }

    #[test]
    fn codes_and_turn() {
        let s = LanServer::start(0).unwrap();
        let mut o = client(s.port);
        send(&mut o, json!({"t": "join", "room": "r", "peer": "o"}));
        recv(&mut o);
        send(
            &mut o,
            json!({"t": "code-put", "code": "ABCD2345", "token": "tok"}),
        );
        let mut g = client(s.port);
        std::thread::sleep(Duration::from_millis(100));
        send(&mut g, json!({"t": "code-get", "code": "ABCD2345"}));
        assert_eq!(
            recv(&mut g),
            json!({"t": "code", "code": "ABCD2345", "token": "tok"})
        );
        // another connection cannot take over a live code
        send(&mut g, json!({"t": "join", "room": "r2", "peer": "g"}));
        recv(&mut g);
        send(
            &mut g,
            json!({"t": "code-put", "code": "ABCD2345", "token": "evil"}),
        );
        send(&mut g, json!({"t": "code-get", "code": "ABCD2345"}));
        assert_eq!(
            recv(&mut g),
            json!({"t": "code", "code": "ABCD2345", "token": "tok"})
        );
        send(&mut g, json!({"t": "turn"}));
        assert_eq!(recv(&mut g), json!({"t": "turn", "iceServers": []}));
        s.stop();
    }
}
