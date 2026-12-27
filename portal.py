"""Single-owner pairing service. Run behind a dedicated HTTPS origin."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from http.cookies import SimpleCookie
from jwt.exceptions import PyJWKClientConnectionError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import jwt

ROOT = Path(__file__).resolve().parent
STATE = Path(os.environ.get("PORTAL_STATE", ROOT / "private"))
ORIGIN = os.environ["PORTAL_ORIGIN"]
CLIENT = os.environ["GOOGLE_CLIENT_ID"]
OWNER = os.environ["OWNER_EMAIL"].strip().lower()
HOST = urlparse(ORIGIN).netloc
if not ORIGIN.startswith("https://") or ORIGIN != "https://" + HOST or not OWNER or not CLIENT:
    raise ValueError("Set an HTTPS origin, client ID and owner email.")
KEYS = jwt.PyJWKClient("https://www.googleapis.com/oauth2/v3/certs", timeout=8)
PAIR_TTL = 900


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def login(token, nonce):
    header = jwt.get_unverified_header(token)
    if header["alg"] != "RS256" or not re.fullmatch(r"[\w-]{1,128}", header["kid"]):
        raise ValueError()
    key = KEYS.get_signing_key(header["kid"]).key
    user = jwt.decode(token, key, algorithms=["RS256"], audience=CLIENT,
                      options={"require": ["iat", "exp", "iss", "sub", "nonce", "email"]})
    if (user["iss"] not in ("https://accounts.google.com", "accounts.google.com")
            or user.get("email_verified") is not True or user["email"].lower() != OWNER
            or not nonce or not hmac.compare_digest(user["nonce"], digest(nonce))):
        raise ValueError()
    if not isinstance(user["sub"], str) or not user["sub"]:
        raise ValueError()
    return user["sub"]


def config():
    return json.loads((STATE / "vaults.json").read_text())


def connect():
    db = sqlite3.connect(STATE / "devices.sqlite", isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=5000")
    return db


def init():
    with connect() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS pairings (
          challenge TEXT PRIMARY KEY, label TEXT NOT NULL, expires INTEGER NOT NULL,
          slot TEXT UNIQUE, owner TEXT, claimed INTEGER, revoked INTEGER);
        CREATE TABLE IF NOT EXISTS callbacks (challenge TEXT PRIMARY KEY, proof TEXT);
        CREATE TABLE IF NOT EXISTS nonces (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS identity (subject TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, subject TEXT NOT NULL, expires INTEGER NOT NULL);
        """)


def pair(op, data, sub=None):
    now = int(time.time())
    vaults = config()
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM pairings WHERE expires < ? AND claimed IS NULL", (now,))
        db.execute("DELETE FROM callbacks WHERE challenge NOT IN (SELECT challenge FROM pairings WHERE claimed IS NULL)")
        if op == "list":
            devices = db.execute("SELECT label,slot,claimed FROM pairings WHERE owner=? "
                                 "AND claimed IS NOT NULL AND revoked IS NULL", (sub,)).fetchall()
            return {"vaults": list(vaults), "devices": [dict(d) for d in devices]}
        if op == "revoke":
            slot = data["slot"]
            record = db.execute("SELECT challenge FROM pairings WHERE owner=? AND slot=? "
                                "AND revoked IS NULL", (sub, slot)).fetchone()
            if not record:
                return None
            # The privileged helper only accepts pre-provisioned slot names.
            import subprocess
            subprocess.run([str(ROOT / "revoke"), slot], check=True, timeout=10,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            db.execute("UPDATE pairings SET revoked=? WHERE slot=?", (now, slot))
            return {"ok": True}
        if op == "claim" and not isinstance(data.get("secret"),str):
            return None
        if op == "claim":
            if not re.fullmatch(r"[a-f0-9]{64}", data["secret"]):
                return None
            challenge = digest(data["secret"])
        else:
            challenge = data["challenge"]
        if not isinstance(challenge,str) or not re.fullmatch(r"[a-f0-9]{64}", challenge):
            return None
        if op == "start":
            if db.execute("SELECT count(*) FROM pairings WHERE claimed IS NULL").fetchone()[0] >= 80:
                return None
            label = data["label"].strip()
            if not label or len(label) > 48 or not label.isprintable():
                return None
            db.execute("INSERT INTO pairings(challenge,label,expires) VALUES(?,?,?)",
                       (challenge, label, now + PAIR_TTL))
            if data.get("flow") == "return":
                db.execute("INSERT INTO callbacks VALUES(?,NULL)", (challenge,))
            return {"ok": True}
        callback = db.execute("SELECT proof FROM callbacks WHERE challenge=?", (challenge,)).fetchone()
        if (op == "handoff" and not callback) or (op == "approve" and callback):
            return None
        row = db.execute("SELECT * FROM pairings WHERE challenge=? AND claimed IS NULL "
                         "AND revoked IS NULL AND expires>=?", (challenge, now)).fetchone()
        if not row:
            return None
        if op == "claim":
            if not row["slot"]:
                return {"waiting": True}
            if callback:
                grant = data.get("grant","")
                if not isinstance(grant,str) or not callback[0] or not hmac.compare_digest(callback[0], digest(grant)):
                    return None
            for name, vault in vaults.items():
                if row["slot"] in vault["slots"]:
                    db.execute("UPDATE pairings SET claimed=? WHERE challenge=?", (now, challenge))
                    return {"vault": name, "settings": {**vault["settings"], **vault["slots"][row["slot"]]}}
            return None
        if op == "inspect":
            return {"label": row["label"], "code": challenge[:8].upper()}
        if op in ("handoff","approve") and sub and not row["slot"]:
            if op == "handoff" and len(vaults) == 1:
                data = {"vault": next(iter(vaults))}
            vault = vaults[data["vault"]]
            used = {r[0] for r in db.execute("SELECT slot FROM pairings")}
            slot = next((x for x in vault["slots"] if x not in used), None)
            if not slot:
                return {"full": True}
            db.execute("UPDATE pairings SET owner=?,slot=? WHERE challenge=?", (sub, slot, challenge))
            if op == "handoff":
                # The browser can return a grant, but only the initiating plugin knows the verifier.
                grant = secrets.token_hex(32)
                db.execute("UPDATE callbacks SET proof=? WHERE challenge=?", (digest(grant),challenge))
                return {"grant":grant, "vault":data["vault"]}
            return {"ok": True}
        return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, body, mime="application/json", cookie=None, login_cookie=False):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        if code >= 400 and self.path.startswith("/api/"):
            import sys
            op = self.path.split("/")[-1]
            if op in {"login", "session", "list", "inspect", "start", "claim", "handoff", "approve"}:
                print("api", op, code, json.loads(body or b"{}").get("error","denied"), file=sys.stderr)
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Strict-Transport-Security","max-age=2592000")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com; style-src 'self' https://accounts.google.com 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
        if cookie:
            self.send_header("Set-Cookie", ("__Host-vp-nonce=" if login_cookie else "__Host-vp=")+cookie+"; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=1800")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        routes = {"/": ("index.html", "text/html; charset=utf-8"),
                  "/app.js": ("app.js", "text/javascript"),
                  "/style.css": ("style.css", "text/css"),
                  "/starter.zip": ("starter.zip", "application/zip"),
                  "/plugin.zip": ("plugin.zip", "application/zip")}
        if self.headers.get("Host") != HOST or self.path not in routes:
            return self.reply(404, {})
        name, mime = routes[self.path]
        self.reply(200, (ROOT / "web" / name).read_bytes(), mime)

    def do_POST(self):
        try:
            if self.headers.get("Host") != HOST or self.headers.get_content_type() != "application/json":
                return self.reply(403, {})
            if self.headers.get("Transfer-Encoding") or not self.path.startswith("/api/"):
                return self.reply(400, {})
            n = int(self.headers["Content-Length"])
            if not 0 < n <= 16384:
                return self.reply(413, {})
            data = json.loads(self.rfile.read(n))
            if not isinstance(data, dict):
                raise ValueError()
            op = self.path.removeprefix("/api/")
            if op=="claim" and ("grant" in data and not re.fullmatch("[a-f0-9]{64}",data["grant"])):
                return self.reply(400,{})
            if op in ("start", "claim"):
                result = pair(op, data)
                return self.reply(200 if result else 403, result or {})
            if self.headers.get("Origin") != ORIGIN:
                return self.reply(403, {"error":"browser_origin"})
            cookies = SimpleCookie(self.headers.get("Cookie", ""))
            sid = cookies["__Host-vp"].value if "__Host-vp" in cookies else ""
            bearer = self.headers.get("Authorization", "")
            if bearer.startswith("Bearer "):
                sid = bearer[7:]
            now = int(time.time())
            with connect() as db:
                db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
                session = db.execute("SELECT subject FROM sessions WHERE key=?", (digest(sid),)).fetchone()
            if op == "session":
                if session:
                    return self.reply(200, {"signedIn": True})
                nonce = secrets.token_hex(32)
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    db.execute("DELETE FROM nonces WHERE expires<=?", (now,))
                    if db.execute("SELECT count(*) FROM nonces").fetchone()[0] >= 2048:
                        return self.reply(429, {"error":"busy"})
                    db.execute("INSERT INTO nonces VALUES (?,?)", (digest(nonce),now+900))
                return self.reply(200, {"client": CLIENT, "nonce":digest(nonce), "state":nonce},
                                  cookie=nonce, login_cookie=True)
            if op == "login":
                nonce = data.get("state") or (cookies["__Host-vp-nonce"].value if "__Host-vp-nonce" in cookies else "")
                if not re.fullmatch(r"[0-9a-f]{64}", nonce):
                    return self.reply(403, {"error":"restart_login"})
                try:
                    subject = login(data["credential"], nonce)
                except (PyJWKClientConnectionError, TimeoutError):
                    return self.reply(503, {"error":"google_unreachable"})
                except (jwt.ExpiredSignatureError, jwt.ImmatureSignatureError):
                    return self.reply(403, {"error":"restart_login"})
                except (jwt.PyJWTError, ValueError, KeyError, TypeError):
                    return self.reply(403, {"error":"login_denied"})
                token = secrets.token_hex(32)
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    if not db.execute("DELETE FROM nonces WHERE key=? AND expires>?",(digest(nonce),now)).rowcount:
                        return self.reply(403, {"error":"restart_login"})
                    db.execute("INSERT INTO identity SELECT ? WHERE NOT EXISTS(SELECT 1 FROM identity)", (subject,))
                    if db.execute("SELECT subject FROM identity").fetchone()[0] != subject:
                        return self.reply(403, {"error":"login_denied"})
                    db.execute("DELETE FROM sessions WHERE key=?", (digest(sid),))
                    db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token),subject,now+1800))
                return self.reply(200, {"ok": True, "session": token}, cookie=token)
            if not session:
                return self.reply(401, {"error":"session_expired"})
            if op == "logout":
                with connect() as db:
                    db.execute("DELETE FROM sessions WHERE key=?", (digest(sid),))
                return self.reply(200, {}, cookie="")
            if op not in ("list","inspect","approve","revoke","handoff"):
                return self.reply(404, {})
            result = pair(op, data, session[0])
            self.reply(200 if result else 404, result or {"error":"pair_expired"})
        except (ValueError, TypeError, KeyError, AttributeError, jwt.PyJWTError, sqlite3.IntegrityError):
            self.reply(403, {"error":"credentials_invalid"})
        except Exception:
            self.reply(503, {"error":"temporarily_unavailable"})


if __name__ == "__main__":
    os.umask(0o077)
    init()
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT","15986"))), Handler).serve_forever()
